import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoredClassification } from '../src/domain/record';
import type { DeliveryExceptionRepository } from '../src/persistence/repository';
import { openSequelizeRepository } from '../src/persistence/sequelize-repository';
import { validInput } from './fixtures';

const classification: StoredClassification = {
  category: 'SHORTAGE',
  severity: 'MEDIUM',
  action: 'Raise a shortage claim for 20 missing units of SKU-0001 on SHP-TEST-0001.',
  provider: 'mock-rules',
  model: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('SequelizeDeliveryExceptionRepository', () => {
  let repo: DeliveryExceptionRepository;

  beforeEach(async () => {
    repo = await openSequelizeRepository(':memory:');
  });

  afterEach(async () => {
    await repo.close();
  });

  async function claimNew(key = 'key-1') {
    const result = await repo.claim(validInput({ idempotencyKey: key }), `hash-${key}`);
    if (result.kind !== 'claimed') throw new Error(`expected a fresh claim, got ${result.kind}`);
    return result.id;
  }

  it('claims a new key with a generated UUID', async () => {
    const id = await claimNew();

    expect(id).toMatch(UUID);
  });

  it('does not expose a pending claim through findById', async () => {
    const id = await claimNew();

    expect(await repo.findById(id)).toBeNull();
  });

  it('completes a claim into the full stored record', async () => {
    const id = await claimNew();

    const record = await repo.complete(id, classification);

    expect(record).toEqual({
      ...validInput({ idempotencyKey: 'key-1' }),
      id,
      classification,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });
    expect(await repo.findById(id)).toEqual(record);
  });

  it('returns null for an unknown id', async () => {
    expect(await repo.findById('00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('reports a completed key with its stored hash and record', async () => {
    const id = await claimNew();
    const record = await repo.complete(id, classification);

    const again = await repo.claim(validInput({ idempotencyKey: 'key-1', sku: 'SKU-OTHER' }), 'some-other-hash');

    expect(again).toEqual({ kind: 'completed', requestHash: 'hash-key-1', record });
  });

  it('reports a key that is still pending', async () => {
    await claimNew();

    const again = await repo.claim(validInput({ idempotencyKey: 'key-1' }), 'hash-key-1');

    expect(again).toEqual({ kind: 'pending', requestHash: 'hash-key-1' });
  });

  it('lets exactly one of several concurrent claims win', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() => repo.claim(validInput({ idempotencyKey: 'race' }), 'hash-race')),
    );

    expect(results.filter((r) => r.kind === 'claimed')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'pending')).toHaveLength(4);
  });

  it('frees the key on release so it can be claimed again', async () => {
    const first = await claimNew();

    await repo.release(first);
    const second = await claimNew();

    expect(second).not.toBe(first);
  });

  it('never releases a completed record', async () => {
    const id = await claimNew();
    const record = await repo.complete(id, classification);

    await repo.release(id);

    expect(await repo.findById(id)).toEqual(record);
  });

  it('refuses to complete a claim that was released', async () => {
    const id = await claimNew();
    await repo.release(id);

    await expect(repo.complete(id, classification)).rejects.toThrow(/no pending claim/i);
  });

  it('refuses to complete the same claim twice', async () => {
    const id = await claimNew();
    await repo.complete(id, classification);

    await expect(repo.complete(id, { ...classification, severity: 'HIGH' })).rejects.toThrow(/no pending claim/i);
  });

  it('answers ping', async () => {
    await expect(repo.ping()).resolves.toBeUndefined();
  });
});

describe('SequelizeDeliveryExceptionRepository on a file', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'delivery-exceptions-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps records across a restart', async () => {
    const storage = join(dir, 'test.sqlite');
    const first = await openSequelizeRepository(storage);
    const claim = await first.claim(validInput(), 'hash');
    if (claim.kind !== 'claimed') throw new Error('expected a fresh claim');
    const record = await first.complete(claim.id, classification);
    await first.close();

    const second = await openSequelizeRepository(storage);
    try {
      expect(await second.findById(record.id)).toEqual(record);
      expect(await second.claim(validInput(), 'hash')).toEqual({ kind: 'completed', requestHash: 'hash', record });
    } finally {
      await second.close();
    }
  });
});
