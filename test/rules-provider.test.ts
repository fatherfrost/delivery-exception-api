import { classificationSchema, type Category, type ExceptionReport, type Severity } from '../src/domain/schemas';
import type { ClassificationProvider } from '../src/providers/classification-provider';
import { RulesClassificationProvider } from '../src/providers/rules-provider';

// Typed as the interface: these tests exercise it the way the service will.
const provider: ClassificationProvider = new RulesClassificationProvider();
const signal = new AbortController().signal;

function report(overrides: Partial<ExceptionReport> = {}): ExceptionReport {
  return {
    warehouseId: 'WH-TEST-01',
    shipmentRef: 'SHP-TEST-0001',
    sku: 'SKU-0001',
    expectedQty: 100,
    receivedQty: 100,
    conditionNote: '',
    ...overrides,
  };
}

describe('RulesClassificationProvider', () => {
  it.each<[string, Partial<ExceptionReport>, Category, Severity]>([
    // Shortage severity follows the shortfall ratio.
    ['5% short', { receivedQty: 95 }, 'SHORTAGE', 'LOW'],
    ['20% short', { receivedQty: 80 }, 'SHORTAGE', 'MEDIUM'],
    ['50% short', { receivedQty: 50 }, 'SHORTAGE', 'HIGH'],
    ['nothing received', { receivedQty: 0 }, 'SHORTAGE', 'HIGH'],

    // Damage is read from the note.
    ['crushed cartons', { conditionNote: 'Two cartons crushed on arrival' }, 'DAMAGE', 'MEDIUM'],
    ['upper-case note', { conditionNote: 'OUTER BOX DAMAGED' }, 'DAMAGE', 'MEDIUM'],
    ['cosmetic damage', { conditionNote: 'Minor scuffs on outer packaging' }, 'DAMAGE', 'LOW'],
    ['leaking drum', { conditionNote: 'One drum leaking onto the pallet' }, 'DAMAGE', 'HIGH'],

    // Lateness is read from the note: the input has no dates.
    ['late truck', { conditionNote: 'Truck arrived 6 hours late' }, 'LATE', 'MEDIUM'],
    ['late with line impact', { conditionNote: 'Delivery delayed, line stopped waiting for parts' }, 'LATE', 'HIGH'],
    ['slightly late', { conditionNote: 'Slightly late, within the hour' }, 'LATE', 'LOW'],

    // Negation inside a clause cancels a keyword.
    ['no visible damage', { conditionNote: 'Checked, no visible damage' }, 'OTHER', 'LOW'],
    ['not delayed', { conditionNote: 'Carrier was not delayed' }, 'OTHER', 'LOW'],
    ['negator four words back', { conditionNote: 'There was no sign of any damage' }, 'OTHER', 'LOW'],
    ['negation does not cross a clause', { conditionNote: 'No delay, but two boxes crushed' }, 'DAMAGE', 'MEDIUM'],
    ['words that contain keywords', { conditionNote: 'Chocolate on the latest plate order, undamaged' }, 'OTHER', 'LOW'],

    // The most severe finding wins; ties go DAMAGE > SHORTAGE > LATE.
    ['short and damaged', { receivedQty: 80, conditionNote: 'One carton crushed' }, 'DAMAGE', 'MEDIUM'],
    ['badly short, minor damage: the shortage drives it', { receivedQty: 10, conditionNote: 'Minor scuffs' }, 'SHORTAGE', 'HIGH'],
    ['short and late', { receivedQty: 80, conditionNote: 'Arrived late' }, 'SHORTAGE', 'MEDIUM'],
    ['short, note says short, no damage', { receivedQty: 80, conditionNote: 'Pallet arrived short, no visible damage' }, 'SHORTAGE', 'MEDIUM'],

    // "Minor" only lowers severity in the clause it describes.
    ['minor delay, real damage', { conditionNote: 'Minor delay, three cartons smashed' }, 'DAMAGE', 'MEDIUM'],
    ['crushed plus minor scuffs elsewhere', { conditionNote: 'Two cartons crushed, minor scuffs on the rest' }, 'DAMAGE', 'MEDIUM'],
    ['every damage clause minor', { conditionNote: 'Minor scuffs; one lid slightly dented' }, 'DAMAGE', 'LOW'],
    ['weather is not damage', { conditionNote: 'Wet weather, truck delayed 4 hours' }, 'LATE', 'MEDIUM'],
    ['typographic apostrophe negates', { conditionNote: 'Carrier wasn’t delayed' }, 'OTHER', 'LOW'],

    // Nothing to flag.
    ['exact quantity, empty note', {}, 'OTHER', 'LOW'],
    ['over-delivery', { receivedQty: 120 }, 'OTHER', 'LOW'],
  ])('%s → %s / %s', async (_name, overrides, category, severity) => {
    const result = await provider.classify(report(overrides), { signal });

    expect(result).toMatchObject({ category, severity });
  });

  it('names the SKU and shipment in the action', async () => {
    const result = await provider.classify(report({ receivedQty: 80 }), { signal });

    expect(result.action).toContain('SKU-0001');
    expect(result.action).toContain('SHP-TEST-0001');
    expect(result.action).toContain('20');
  });

  it.each<[string, Partial<ExceptionReport>]>([
    ['shortage', { receivedQty: 0 }],
    ['damage', { conditionNote: 'crushed' }],
    ['hazard', { conditionNote: 'leaking' }],
    ['late', { conditionNote: 'late' }],
    ['over-delivery', { receivedQty: 1_000_000, expectedQty: 1 }],
    ['nothing found', {}],
  ])('%s output passes the provider schema with maximum-length IDs', async (_name, overrides) => {
    const longest = report({ sku: 'S'.repeat(64), shipmentRef: 'R'.repeat(64), warehouseId: 'W'.repeat(64), ...overrides });

    const result = await provider.classify(longest, { signal });

    expect(classificationSchema.validate(result).error).toBeUndefined();
  });

  it('is deterministic', async () => {
    const input = report({ receivedQty: 37, conditionNote: 'Late and one case dented' });

    const results = await Promise.all([1, 2, 3].map(() => provider.classify(input, { signal })));

    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
  });
});
