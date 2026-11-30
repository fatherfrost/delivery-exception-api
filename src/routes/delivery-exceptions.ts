import { Router } from 'express';
import { deliveryExceptionInputSchema, type DeliveryExceptionInput } from '../domain/schemas';
import type { DeliveryExceptionService } from '../services/delivery-exception-service';
import { validateBody } from '../middleware/validate-body';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function deliveryExceptionsRouter(service: DeliveryExceptionService): Router {
  const router = Router();

  router.post('/', validateBody(deliveryExceptionInputSchema), async (req, res) => {
    const { outcome, record } = await service.create(req.body as DeliveryExceptionInput);

    if (outcome === 'created') {
      res.status(201).location(`/delivery-exceptions/${record.id}`).json(record);
    } else {
      res.status(200).json(record);
    }
  });

  router.get('/:id', async (req, res) => {
    // A malformed id can never exist, so it is a 404 like any other unknown id.
    const id = req.params.id.toLowerCase();
    const record = UUID.test(id) ? await service.findById(id) : null;
    if (!record) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Delivery exception not found' } });
      return;
    }
    res.json(record);
  });

  return router;
}
