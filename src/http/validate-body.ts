import type { RequestHandler } from 'express';
import type { ObjectSchema } from 'joi';

export function validateBody(schema: ObjectSchema): RequestHandler {
  return (req, res, next) => {
    // Express 5 leaves req.body undefined when no JSON parser matched (wrong or missing Content-Type).
    if (req.body === undefined) {
      res.status(400).json({
        error: { code: 'VALIDATION_FAILED', message: 'Body must be JSON sent with Content-Type: application/json' },
      });
      return;
    }

    const { value, error } = schema.validate(req.body, { abortEarly: false, errors: { wrap: { label: false } } });
    if (error) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Request body is invalid',
          details: error.details.map((d) => ({ field: d.path.join('.'), message: d.message })),
        },
      });
      return;
    }

    req.body = value;
    next();
  };
}
