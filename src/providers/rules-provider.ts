import type { Category, Classification, ExceptionReport, Severity } from '../domain/schemas';
import type { ClassificationProvider } from './classification-provider';

const DAMAGE =
  /\b(damaged?|broken|crushed|dented|torn|ripped|cracked|punctured|smashed|soaked|scuff(?:ed|s)?|leak(?:s|ed|ing)?|spill(?:s|ed)?|contaminated)\b/g;
const HAZARD = /\b(leak(?:s|ed|ing)?|spill(?:s|ed)?|contaminat\w*|hazard\w*|smoke|fumes)\b/g;
const LATE = /\b(late|delayed|delay|overdue|behind schedule|missed (?:the )?(?:delivery |booking )?slot)\b/g;
const PRODUCTION_IMPACT =
  /\b(line (?:stop(?:ped|page)?|down)|production (?:stop(?:ped)?|halt(?:ed)?|impact(?:ed)?)|stopped production)\b/g;
const MINOR = /\b(minor|cosmetic|slight(?:ly)?|scuff(?:ed|s)?)\b/g;

const CLAUSE_BREAK = /[.,;:!?]|\bbut\b/;
const NEGATORS = new Set(['no', 'not', 'without', 'never', 'nil', 'zero', "isn't", "wasn't", "weren't"]);
const SEVERITY_RANK: Record<Severity, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

interface Finding {
  category: Category;
  severity: Severity;
  action: string;
}

/**
 * Deterministic keyword-and-ratio classifier. It is the default provider, so the service runs with no API key.
 * The most severe finding wins, so category, severity and action always describe the same problem.
 * Ties go DAMAGE > SHORTAGE > LATE.
 */
export class RulesClassificationProvider implements ClassificationProvider {
  readonly name = 'mock-rules';
  readonly model = null;

  classify(report: ExceptionReport): Promise<Classification> {
    // Tablet keyboards insert ’ by default; normalise it so "wasn’t" negates.
    const note = report.conditionNote.toLowerCase().replace(/’/g, "'");
    const findings = [damage(report, note), shortage(report), late(report, note)].filter(
      (f): f is Finding => f !== null,
    );

    // findings is in tie-break order, so a strict > keeps the earlier one on equal severity.
    const primary = findings.reduce<Finding | null>(
      (best, f) => (!best || SEVERITY_RANK[f.severity] > SEVERITY_RANK[best.severity] ? f : best),
      null,
    ) ?? other(report);

    return Promise.resolve({ category: primary.category, severity: primary.severity, action: primary.action });
  }
}

function damage(r: ExceptionReport, note: string): Finding | null {
  if (!mentions(note, DAMAGE)) return null;
  if (mentions(note, HAZARD)) {
    return {
      category: 'DAMAGE',
      severity: 'HIGH',
      action: `Isolate ${r.sku} from ${r.shipmentRef} as a possible hazard and contact the supplier before further handling.`,
    };
  }
  return {
    category: 'DAMAGE',
    severity: onlyMinor(note, DAMAGE) ? 'LOW' : 'MEDIUM',
    action: `Quarantine the damaged ${r.sku} units from ${r.shipmentRef} and photograph them for a supplier claim.`,
  };
}

function shortage(r: ExceptionReport): Finding | null {
  const missing = r.expectedQty - r.receivedQty;
  if (missing <= 0) return null;

  const ratio = missing / r.expectedQty;
  const severity: Severity = r.receivedQty === 0 || ratio >= 0.5 ? 'HIGH' : ratio >= 0.1 ? 'MEDIUM' : 'LOW';
  const action =
    severity === 'HIGH'
      ? `Escalate the ${missing}-unit shortfall of ${r.sku} on ${r.shipmentRef} to procurement and check stock cover.`
      : `Raise a shortage claim for ${missing} missing units of ${r.sku} on ${r.shipmentRef}.`;
  return { category: 'SHORTAGE', severity, action };
}

function late(r: ExceptionReport, note: string): Finding | null {
  if (!mentions(note, LATE)) return null;
  const severity: Severity = mentions(note, PRODUCTION_IMPACT) ? 'HIGH' : onlyMinor(note, LATE) ? 'LOW' : 'MEDIUM';
  return {
    category: 'LATE',
    severity,
    action: `Log the late arrival of ${r.shipmentRef} against the supplier and confirm ${r.sku} stock cover.`,
  };
}

function other(r: ExceptionReport): Finding {
  const extra = r.receivedQty - r.expectedQty;
  return {
    category: 'OTHER',
    severity: 'LOW',
    action:
      extra > 0
        ? `Hold the ${extra} extra units of ${r.sku} from ${r.shipmentRef} until the supplier confirms the over-delivery.`
        : `Review the note on ${r.shipmentRef} and reclassify the report if it describes a real exception.`,
  };
}

/**
 * True only if every clause that mentions the issue also calls it minor. Escalators (hazard, line stop) stay
 * note-wide on purpose: over-escalating is cheaper than missing a real problem.
 */
function onlyMinor(note: string, issue: RegExp): boolean {
  const clauses = note.split(CLAUSE_BREAK).filter((c) => mentions(c, issue));
  return clauses.length > 0 && clauses.every((c) => mentions(c, MINOR));
}

/** True if the pattern matches somewhere not negated by "no", "not", etc. within four words before it in the same clause. */
function mentions(note: string, pattern: RegExp): boolean {
  for (const match of note.matchAll(pattern)) {
    const clause = note.slice(0, match.index).split(CLAUSE_BREAK).pop() ?? '';
    const lastWords = clause.split(/[^a-z']+/).filter(Boolean).slice(-4);
    if (!lastWords.some((w) => NEGATORS.has(w))) return true;
  }
  return false;
}
