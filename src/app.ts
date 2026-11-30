import express, { type ErrorRequestHandler } from 'express';
import { AppError } from './errors';
import { deliveryExceptionsRouter } from './http/delivery-exceptions-router';
import type { DeliveryExceptionService } from './services/delivery-exception-service';

export interface AppDeps {
  service: DeliveryExceptionService;
  providerName: string;
  pingDb: () => Promise<void>;
}

export function createApp({ service, providerName, pingDb }: AppDeps) {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  app.get('/health', async (_req, res) => {
    try {
      await pingDb();
      res.json({ status: 'ok', provider: providerName, db: 'ok' });
    } catch (err) {
      console.error('health check: database ping failed', err);
      res.status(503).json({ status: 'unavailable', provider: providerName, db: 'unavailable' });
    }
  });

  app.use('/delivery-exceptions', deliveryExceptionsRouter(service));

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof AppError) {
      if (err.retryAfterSeconds !== undefined) res.set('Retry-After', String(err.retryAfterSeconds));
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Body is not valid JSON' } });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Body exceeds 16kb' } });
      return;
    }
    // Other body-parser rejections (unsupported charset or encoding) are client errors it marks as exposable.
    if (err?.expose === true && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
      res.status(err.status).json({ error: { code: 'UNSUPPORTED_BODY', message: String(err.message) } });
      return;
    }
    // Stack only: Sequelize errors carry the bound SQL parameters, which include conditionNote.
    console.error(err instanceof Error ? err.stack : String(err));
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected error' } });
  };
  app.use(errorHandler);

  return app;
}
