import Joi from 'joi';

export const CATEGORIES = ['SHORTAGE', 'DAMAGE', 'LATE', 'OTHER'] as const;
export const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH'] as const;

export type Category = (typeof CATEGORIES)[number];
export type Severity = (typeof SEVERITIES)[number];

export interface DeliveryExceptionInput {
  warehouseId: string;
  shipmentRef: string;
  sku: string;
  expectedQty: number;
  receivedQty: number;
  conditionNote: string;
  idempotencyKey: string;
}

/** What a provider sees: the report without the transport-level idempotency key. */
export type ExceptionReport = Omit<DeliveryExceptionInput, 'idempotencyKey'>;

export interface Classification {
  category: Category;
  severity: Severity;
  action: string;
}

// Identifiers are copied into the single-line action, so control characters (newlines, tabs) are refused here.
const NO_CONTROL_CHARS = /^[^\u0000-\u001f\u007f]*$/;
const idField = Joi.string().trim().min(1).max(64).pattern(NO_CONTROL_CHARS, 'no control characters').required();
// strict() stops Joi's default coercion of "5" into 5. The upper bound is a sanity limit for one delivery line.
const quantity = Joi.number().integer().max(1_000_000).strict().required();

// Joi.object<T, true> makes the compiler reject a schema whose keys drift from the interface.
export const deliveryExceptionInputSchema = Joi.object<DeliveryExceptionInput, true>({
  warehouseId: idField,
  shipmentRef: idField,
  sku: idField,
  expectedQty: quantity.min(1),
  receivedQty: quantity.min(0),
  conditionNote: Joi.string().trim().max(1000).allow('').required(),
  idempotencyKey: Joi.string().trim().min(1).max(128).pattern(NO_CONTROL_CHARS, 'no control characters').required(),
});

// Applied to every provider's output, mock included: a real model's output is untrusted.
export const classificationSchema = Joi.object<Classification, true>({
  category: Joi.string().valid(...CATEGORIES).required(),
  severity: Joi.string().valid(...SEVERITIES).required(),
  action: Joi.string()
    .trim()
    .min(1)
    // The rules provider's longest action is 213 chars with 64-char IDs; see the rules-provider tests.
    .max(240)
    .pattern(/^[^\r\n]+$/, 'single line')
    .required(),
});
