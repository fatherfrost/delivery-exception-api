import type { DeliveryExceptionRecord, StoredClassification } from '../domain/record';
import type { DeliveryExceptionInput } from '../domain/schemas';

export type ClaimResult =
  | { kind: 'claimed'; id: string }
  | { kind: 'completed'; requestHash: string; record: DeliveryExceptionRecord }
  | { kind: 'pending'; requestHash: string };

export interface DeliveryExceptionRepository {
  /** Atomically stores the report as PENDING under its idempotency key, or reports who already holds the key. */
  claim(input: DeliveryExceptionInput, requestHash: string): Promise<ClaimResult>;
  /** Attaches the classification to a PENDING claim. Throws if the claim no longer exists. */
  complete(id: string, classification: StoredClassification): Promise<DeliveryExceptionRecord>;
  /** Drops a PENDING claim after a provider failure, so the same key can be retried. Completed records are kept. */
  release(id: string): Promise<void>;
  /** Completed records only: a PENDING claim is not yet a record. */
  findById(id: string): Promise<DeliveryExceptionRecord | null>;
  ping(): Promise<void>;
  close(): Promise<void>;
}
