import request from 'supertest';
import { createApp } from '../src/app';
import type { DeliveryExceptionRepository } from '../src/persistence/repository';
import { openSequelizeRepository } from '../src/persistence/sequelize-repository';
import { createDeliveryExceptionService } from '../src/services/delivery-exception-service';
import { spyProvider, validInput } from './fixtures';

// Everything runs through HTTP, the real service, in-memory SQLite and the rules provider behind a spy.
function buildApp(repository: DeliveryExceptionRepository, provider = spyProvider()) {
  const service = createDeliveryExceptionService({ provider, repository, timeoutMs: 1000 });
  return createApp({ service, providerName: provider.name, pingDb: () => repository.ping() });
}

describe('Delivery exceptions API', () => {
  let repository: DeliveryExceptionRepository;
  let provider: ReturnType<typeof spyProvider>;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    repository = await openSequelizeRepository(':memory:');
    provider = spyProvider();
    app = buildApp(repository, provider);
  });

  afterEach(async () => {
    await repository.close();
  });

  const post = (body: unknown) => request(app).post('/delivery-exceptions').send(body as object);

  describe('the brief’s required cases', () => {
    it('happy path: classifies, stores and returns the record', async () => {
      const res = await post(validInput());

      expect(res.status).toBe(201);
      expect(res.headers.location).toBe(`/delivery-exceptions/${res.body.id}`);
      expect(res.body).toMatchObject({
        ...validInput(),
        id: expect.any(String),
        classification: {
          category: 'SHORTAGE',
          severity: 'MEDIUM',
          action: expect.stringContaining('SKU-0001'),
          provider: 'spy-rules',
          model: null,
        },
        createdAt: expect.any(String),
      });
      expect(await repository.findById(res.body.id)).toEqual(res.body);
    });

    it('duplicate key: returns the original record and does not call the provider again', async () => {
      const first = await post(validInput());

      const second = await post(validInput());

      expect(second.status).toBe(200);
      expect(second.body).toEqual(first.body);
      expect(provider.classify).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['missing sku', (({ sku: _sku, ...rest }) => rest)(validInput())],
      ['negative quantity', validInput({ receivedQty: -5 })],
    ])('invalid input (%s): 400, nothing classified', async (_name, body) => {
      const res = await post(body);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(provider.classify).not.toHaveBeenCalled();
    });

    it('health: answers with no credentials', async () => {
      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok', provider: 'spy-rules', db: 'ok' });
    });
  });

  describe('POST validation', () => {
    const { sku: _omitSku, ...withoutSku } = validInput();

    it.each<[string, unknown, string]>([
      ['blank sku', validInput({ sku: '   ' }), 'sku'],
      ['zero expectedQty', validInput({ expectedQty: 0 }), 'expectedQty'],
      ['fractional quantity', validInput({ receivedQty: 2.5 }), 'receivedQty'],
      ['quantity over 1,000,000', validInput({ expectedQty: 1_000_001 }), 'expectedQty'],
      ['quantity sent as a string', { ...validInput(), expectedQty: '100' }, 'expectedQty'],
      ['conditionNote over 1000 chars', validInput({ conditionNote: 'x'.repeat(1001) }), 'conditionNote'],
      ['unknown field', { ...validInput(), recievedQty: 80 }, 'recievedQty'],
      ['newline inside sku', validInput({ sku: 'SKU\n0001' }), 'sku'],
      ['tab inside idempotencyKey', validInput({ idempotencyKey: 'key\t1' }), 'idempotencyKey'],
    ])('rejects %s with 400 and classifies nothing', async (_name, body, field) => {
      const res = await post(body);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details).toContainEqual(expect.objectContaining({ field }));
      expect(provider.classify).not.toHaveBeenCalled();
    });

    it('reports every invalid field at once', async () => {
      const res = await post({ ...withoutSku, receivedQty: -1 });

      expect(res.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['receivedQty', 'sku']);
    });

    it('stores trimmed values, and treats padded strings as the same request', async () => {
      const first = await post(validInput({ sku: '  SKU-0001  ' }));
      const second = await post(validInput());

      expect(first.body.sku).toBe('SKU-0001');
      expect(second.status).toBe(200);
      expect(provider.classify).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['an empty conditionNote', ''],
      ['line breaks inside conditionNote', 'Short.\nSee photos.'],
    ])('accepts %s', async (_name, conditionNote) => {
      expect((await post(validInput({ conditionNote }))).status).toBe(201);
    });

    it.each<[string, () => request.Test, number, string]>([
      ['a non-JSON body', () => request(app).post('/delivery-exceptions').type('text/plain').send('sku=SKU-0001'), 400, 'VALIDATION_FAILED'],
      ['a JSON array body', () => request(app).post('/delivery-exceptions').send([validInput()]), 400, 'VALIDATION_FAILED'],
      ['malformed JSON', () => request(app).post('/delivery-exceptions').set('Content-Type', 'application/json').send('{"sku":'), 400, 'INVALID_JSON'],
      ['an unsupported charset', () => request(app).post('/delivery-exceptions').set('Content-Type', 'application/json; charset=latin2').send('{}'), 415, 'UNSUPPORTED_BODY'],
      ['a body over 16kb', () => request(app).post('/delivery-exceptions').send({ ...validInput(), conditionNote: 'x'.repeat(17_000) }), 413, 'PAYLOAD_TOO_LARGE'],
    ])('rejects %s', async (_name, send, status, code) => {
      const res = await send();

      expect(res.status).toBe(status);
      expect(res.body.error.code).toBe(code);
      expect(provider.classify).not.toHaveBeenCalled();
    });
  });

  describe('POST idempotency and failures', () => {
    it('same key with a different body: 409, original untouched', async () => {
      const first = await post(validInput());

      const res = await post(validInput({ receivedQty: 1 }));

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await repository.findById(first.body.id)).toEqual(first.body);
      expect(provider.classify).toHaveBeenCalledTimes(1);
    });

    it('provider failure: 502, and the same key works on retry', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      provider.classify.mockRejectedValueOnce(new Error('model unavailable'));

      const failed = await post(validInput());
      const retried = await post(validInput());

      expect(failed.status).toBe(502);
      expect(failed.body.error.code).toBe('CLASSIFICATION_FAILED');
      expect(retried.status).toBe(201);
    });
  });

  describe('GET /delivery-exceptions/:id', () => {
    it('returns exactly what POST returned, at the Location URL', async () => {
      const created = await post(validInput());

      const res = await request(app).get(created.headers.location ?? 'missing-location-header');

      expect(res.status).toBe(200);
      expect(res.body).toEqual(created.body);
    });

    it('accepts the id in upper case', async () => {
      const created = await post(validInput());

      const res = await request(app).get(`/delivery-exceptions/${String(created.body.id).toUpperCase()}`);

      expect(res.body.id).toBe(created.body.id);
    });

    it.each([
      ['an unknown id', '00000000-0000-4000-8000-000000000000'],
      ['an id that is not a UUID', 'not-a-uuid'],
    ])('is 404 for %s', async (_name, id) => {
      const res = await request(app).get(`/delivery-exceptions/${id}`);

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Delivery exception not found' } });
    });
  });

  it('unknown routes get the shared error shape', async () => {
    const res = await request(app).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
});

describe('Delivery exceptions API with the database gone', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const repository = await openSequelizeRepository(':memory:');
    app = buildApp(repository);
    await repository.close();
  });

  it('health answers 503', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable', provider: 'spy-rules', db: 'unavailable' });
  });

  it('POST answers 500 with the shared error shape', async () => {
    const res = await request(app).post('/delivery-exceptions').send(validInput());

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'Unexpected error' } });
  });
});
