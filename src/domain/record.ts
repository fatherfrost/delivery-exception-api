import type { Classification, DeliveryExceptionInput } from './schemas';

export interface StoredClassification extends Classification {
  provider: string;
  model: string | null;
}

export interface DeliveryExceptionRecord extends DeliveryExceptionInput {
  id: string;
  classification: StoredClassification;
  createdAt: string;
}
