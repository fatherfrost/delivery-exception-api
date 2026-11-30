import { randomUUID } from 'node:crypto';
import {
  DataTypes,
  Sequelize,
  UniqueConstraintError,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Model,
  type ModelStatic,
} from 'sequelize';
import type { DeliveryExceptionRecord, StoredClassification } from '../domain/record';
import { CATEGORIES, SEVERITIES, type Category, type DeliveryExceptionInput, type Severity } from '../domain/schemas';
import type { ClaimResult, DeliveryExceptionRepository } from './repository';

interface Row extends Model<InferAttributes<Row>, InferCreationAttributes<Row>> {
  id: string;
  idempotencyKey: string;
  requestHash: string;
  status: 'PENDING' | 'COMPLETED';
  warehouseId: string;
  shipmentRef: string;
  sku: string;
  expectedQty: number;
  receivedQty: number;
  conditionNote: string;
  // Null while PENDING, set together by complete().
  category: CreationOptional<Category | null>;
  severity: CreationOptional<Severity | null>;
  action: CreationOptional<string | null>;
  provider: CreationOptional<string | null>;
  model: CreationOptional<string | null>;
  createdAt: CreationOptional<Date>;
}

function defineRows(sequelize: Sequelize): ModelStatic<Row> {
  const text = (length: number, allowNull = false) => ({ type: DataTypes.STRING(length), allowNull });
  return sequelize.define<Row>(
    'DeliveryException',
    {
      id: { type: DataTypes.UUID, primaryKey: true },
      idempotencyKey: { ...text(128), unique: true },
      requestHash: text(64),
      status: { type: DataTypes.ENUM('PENDING', 'COMPLETED'), allowNull: false },
      warehouseId: text(64),
      shipmentRef: text(64),
      sku: text(64),
      expectedQty: { type: DataTypes.INTEGER, allowNull: false },
      receivedQty: { type: DataTypes.INTEGER, allowNull: false },
      conditionNote: text(1000),
      category: { type: DataTypes.ENUM(...CATEGORIES), allowNull: true },
      severity: { type: DataTypes.ENUM(...SEVERITIES), allowNull: true },
      action: text(240, true),
      provider: text(64, true),
      model: text(128, true),
      createdAt: { type: DataTypes.DATE, allowNull: false },
    },
    { tableName: 'delivery_exceptions', underscored: true, updatedAt: false },
  );
}

export async function openSequelizeRepository(storage: string): Promise<DeliveryExceptionRepository> {
  const sequelize = new Sequelize({ dialect: 'sqlite', storage, logging: false });
  const rows = defineRows(sequelize);
  // v1 uses sync() instead of migrations; see DECISIONS.md.
  await sequelize.sync();
  return new SequelizeDeliveryExceptionRepository(sequelize, rows);
}

class SequelizeDeliveryExceptionRepository implements DeliveryExceptionRepository {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly rows: ModelStatic<Row>,
  ) {}

  async claim(input: DeliveryExceptionInput, requestHash: string): Promise<ClaimResult> {
    // A retry covers a holder releasing its claim between our failed insert and our read.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const row = await this.rows.create({ ...input, id: randomUUID(), requestHash, status: 'PENDING' });
        return { kind: 'claimed', id: row.id };
      } catch (err) {
        if (!(err instanceof UniqueConstraintError)) throw err;
      }

      const holder = await this.rows.findOne({ where: { idempotencyKey: input.idempotencyKey } });
      if (!holder) continue;
      return holder.status === 'COMPLETED'
        ? { kind: 'completed', requestHash: holder.requestHash, record: toRecord(holder) }
        : { kind: 'pending', requestHash: holder.requestHash };
    }
    throw new Error(`Could not claim idempotency key after repeated conflicts`);
  }

  async complete(id: string, classification: StoredClassification): Promise<DeliveryExceptionRecord> {
    const [updated] = await this.rows.update(
      { ...classification, status: 'COMPLETED' },
      { where: { id, status: 'PENDING' } },
    );
    if (updated !== 1) throw new Error(`No pending claim ${id} to complete`);

    const row = await this.rows.findByPk(id);
    if (!row) throw new Error(`Record ${id} vanished after completion`);
    return toRecord(row);
  }

  async release(id: string): Promise<void> {
    await this.rows.destroy({ where: { id, status: 'PENDING' } });
  }

  async findById(id: string): Promise<DeliveryExceptionRecord | null> {
    const row = await this.rows.findOne({ where: { id, status: 'COMPLETED' } });
    return row ? toRecord(row) : null;
  }

  async ping(): Promise<void> {
    await this.sequelize.query('SELECT 1');
  }

  async close(): Promise<void> {
    await this.sequelize.close();
  }
}

function toRecord(row: Row): DeliveryExceptionRecord {
  const { category, severity, action, provider } = row;
  if (category == null || severity == null || action == null || provider == null) {
    throw new Error(`Record ${row.id} is missing its classification`);
  }
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    warehouseId: row.warehouseId,
    shipmentRef: row.shipmentRef,
    sku: row.sku,
    expectedQty: row.expectedQty,
    receivedQty: row.receivedQty,
    conditionNote: row.conditionNote,
    classification: { category, severity, action, provider, model: row.model ?? null },
    createdAt: row.createdAt.toISOString(),
  };
}
