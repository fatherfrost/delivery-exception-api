import type { DeliveryExceptionInput } from '../src/domain/schemas';
import type { ClassificationProvider } from '../src/providers/classification-provider';
import { MockClassificationProvider } from '../src/providers/mock-provider';

export function validInput(overrides: Partial<DeliveryExceptionInput> = {}): DeliveryExceptionInput {
  return {
    warehouseId: 'WH-TEST-01',
    shipmentRef: 'SHP-TEST-0001',
    sku: 'SKU-0001',
    expectedQty: 100,
    receivedQty: 80,
    conditionNote: 'Pallet arrived short, no visible damage',
    idempotencyKey: 'test-key-0001',
    ...overrides,
  };
}

type Classify = ClassificationProvider['classify'];

/** The real mock provider behind a jest spy, so tests can count calls or swap in a failure. */
export function spyProvider(impl?: Classify) {
  const mock: ClassificationProvider = new MockClassificationProvider();
  const classify = jest.fn<ReturnType<Classify>, Parameters<Classify>>(impl ?? ((r, o) => mock.classify(r, o)));
  return { name: 'spy-rules', model: null, classify } satisfies ClassificationProvider;
}
