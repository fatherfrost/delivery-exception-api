import { createHash } from 'node:crypto';
import type { DeliveryExceptionRecord } from '../domain/record';
import { classificationSchema, type Classification, type DeliveryExceptionInput, type ExceptionReport } from '../domain/schemas';
import { AppError } from '../errors';
import type { DeliveryExceptionRepository } from '../persistence/repository';
import type { ClassificationProvider } from '../providers/classification-provider';

export interface CreateResult {
  /** 'replayed' means the idempotency key was already completed and the provider was not called. */
  outcome: 'created' | 'replayed';
  record: DeliveryExceptionRecord;
}

interface Deps {
  provider: ClassificationProvider;
  repository: DeliveryExceptionRepository;
  timeoutMs: number;
}

export type DeliveryExceptionService = ReturnType<typeof createDeliveryExceptionService>;

export function createDeliveryExceptionService({ provider, repository, timeoutMs }: Deps) {
  // A failed release must not mask the original error; the claim then stays PENDING (see DECISIONS.md).
  async function releaseQuietly(id: string): Promise<void> {
    try {
      await repository.release(id);
    } catch (err) {
      console.error(`could not release claim ${id}: ${(err as Error).message}`);
    }
  }

  return {
    async create(input: DeliveryExceptionInput): Promise<CreateResult> {
      const hash = requestHash(input);
      const claim = await repository.claim(input, hash);

      if (claim.kind !== 'claimed') {
        if (claim.requestHash !== hash) {
          throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'idempotencyKey was already used for a different report');
        }
        if (claim.kind === 'pending') {
          throw new AppError(409, 'IDEMPOTENCY_IN_PROGRESS', 'A request with this idempotencyKey is still being processed', 1);
        }
        return { outcome: 'replayed', record: claim.record };
      }

      let classification: Classification;
      try {
        classification = await classifyWithTimeout(provider, toReport(input), timeoutMs);
      } catch (err) {
        await releaseQuietly(claim.id);
        console.warn(`classification failed (provider=${provider.name}): ${(err as Error).message}`);
        throw new AppError(502, 'CLASSIFICATION_FAILED', 'The classifier did not return a usable result; retry with the same idempotencyKey');
      }

      try {
        const record = await repository.complete(claim.id, { ...classification, provider: provider.name, model: provider.model });
        return { outcome: 'created', record };
      } catch (err) {
        await releaseQuietly(claim.id);
        throw err;
      }
    },

    /** Completed records only; null for an unknown id or a claim still being classified. */
    findById(id: string): Promise<DeliveryExceptionRecord | null> {
      return repository.findById(id);
    },
  };
}

/** Fingerprint of the validated (trimmed) report, used to tell a true retry from a reused key. */
function requestHash({ warehouseId, shipmentRef, sku, expectedQty, receivedQty, conditionNote }: DeliveryExceptionInput): string {
  // An array, not an object, so field order can never change the hash.
  const canonical = JSON.stringify([warehouseId, shipmentRef, sku, expectedQty, receivedQty, conditionNote]);
  return createHash('sha256').update(canonical).digest('hex');
}

async function classifyWithTimeout(
  provider: ClassificationProvider,
  report: ExceptionReport,
  timeoutMs: number,
): Promise<Classification> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
  // Racing the abort also covers a provider that ignores its signal.
  const aborted = new Promise<never>((_, reject) =>
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }),
  );

  try {
    const raw = await Promise.race([provider.classify(report, { signal: controller.signal }), aborted]);
    // Extra keys a model adds (e.g. confidence) are dropped, not fatal. Only field names are logged, never values.
    const { value, error } = classificationSchema.validate(raw, { stripUnknown: true, abortEarly: false });
    if (error) throw new Error(`invalid provider output in: ${error.details.map((d) => d.path.join('.')).join(', ')}`);
    return value;
  } finally {
    clearTimeout(timer);
  }
}

function toReport({ idempotencyKey: _key, ...report }: DeliveryExceptionInput): ExceptionReport {
  return report;
}
