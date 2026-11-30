import type { Classification, ExceptionReport } from '../domain/schemas';

/**
 * The replaceable classifier. The mock and any real model implement this same interface.
 * The service still validates every result against classificationSchema: a model may not honour this type.
 */
export interface ClassificationProvider {
  readonly name: string;
  readonly model: string | null;
  classify(report: ExceptionReport, options: { signal: AbortSignal }): Promise<Classification>;
}
