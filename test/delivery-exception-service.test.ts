import { AppError } from '../src/errors';
import type { Classification } from '../src/domain/schemas';
import type { DeliveryExceptionRepository } from '../src/persistence/repository';
import { openSequelizeRepository } from '../src/persistence/sequelize-repository';
import { createDeliveryExceptionService } from '../src/services/delivery-exception-service';
import { spyProvider, validInput } from './fixtures';

describe('DeliveryExceptionService', () => {
  let repository: DeliveryExceptionRepository;

  beforeEach(async () => {
    repository = await openSequelizeRepository(':memory:');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    await repository.close();
  });

  function setup(provider = spyProvider(), timeoutMs = 1000, repo: DeliveryExceptionRepository = repository) {
    return { provider, service: createDeliveryExceptionService({ provider, repository: repo, timeoutMs }) };
  }

  /** The real repository, with one method failing once. */
  function failingOnce(method: 'complete' | 'release'): DeliveryExceptionRepository {
    let failed = false;
    const real = repository;
    const call = <A extends unknown[], R>(fn: (...a: A) => Promise<R>, name: string) =>
      (...args: A) => {
        if (name === method && !failed) {
          failed = true;
          return Promise.reject(new Error('SQLITE_BUSY: database is locked'));
        }
        return fn(...args);
      };
    return {
      claim: call((i, h) => real.claim(i, h), 'claim'),
      complete: call((id, c) => real.complete(id, c), 'complete'),
      release: call((id) => real.release(id), 'release'),
      findById: (id) => real.findById(id),
      ping: () => real.ping(),
      close: () => real.close(),
    };
  }

  it('frees the key when storing the classification fails, so a retry succeeds', async () => {
    const { provider, service } = setup(spyProvider(), 1000, failingOnce('complete'));

    await expect(service.create(validInput())).rejects.toThrow('SQLITE_BUSY');

    expect((await service.create(validInput())).outcome).toBe('created');
    expect(provider.classify).toHaveBeenCalledTimes(2);
  });

  it('still answers 502 when freeing the key also fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const provider = spyProvider();
    provider.classify.mockRejectedValueOnce(new Error('model unavailable'));
    const { service } = setup(provider, 1000, failingOnce('release'));

    await expect(service.create(validInput())).rejects.toMatchObject({ status: 502, code: 'CLASSIFICATION_FAILED' });
  });

  it('drops extra keys a provider adds instead of failing', async () => {
    const provider = spyProvider(() =>
      Promise.resolve({ category: 'LATE', severity: 'LOW', action: 'Log it.', confidence: 0.9 } as Classification),
    );
    const { service } = setup(provider);

    const { record } = await service.create(validInput());

    expect(record.classification).toEqual({ category: 'LATE', severity: 'LOW', action: 'Log it.', provider: 'spy-rules', model: null });
  });

  it('logs only the failing field names of invalid provider output, never values', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const provider = spyProvider(() =>
      Promise.resolve({ category: 'OTHER', severity: 'LOW', action: 'secret note text\nsecond line' }),
    );
    const { service } = setup(provider);

    await expect(service.create(validInput())).rejects.toBeInstanceOf(AppError);

    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('action');
    expect(logged).not.toContain('secret note text');
  });

  it('classifies once, stores the result with the provider name, and returns it', async () => {
    const { provider, service } = setup();

    const { outcome, record } = await service.create(validInput());

    expect(outcome).toBe('created');
    expect(provider.classify).toHaveBeenCalledTimes(1);
    expect(record.classification).toMatchObject({ category: 'SHORTAGE', provider: 'spy-rules', model: null });
    expect(await repository.findById(record.id)).toEqual(record);
  });

  it('does not pass the idempotency key to the provider', async () => {
    const { provider, service } = setup();

    await service.create(validInput());

    expect(provider.classify.mock.calls[0]?.[0]).not.toHaveProperty('idempotencyKey');
  });

  it('replays the original record for a repeated key without calling the provider again', async () => {
    const { provider, service } = setup();
    const first = await service.create(validInput());

    const second = await service.create(validInput());

    expect(second).toEqual({ outcome: 'replayed', record: first.record });
    expect(provider.classify).toHaveBeenCalledTimes(1);
  });

  it('rejects a repeated key with a different body as 409, without calling the provider', async () => {
    const { provider, service } = setup();
    await service.create(validInput());

    const reuse = service.create(validInput({ receivedQty: 10 }));

    await expect(reuse).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(provider.classify).toHaveBeenCalledTimes(1);
  });

  it('calls the provider once when identical requests race', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const provider = spyProvider(async () => {
      await gate;
      return { category: 'SHORTAGE', severity: 'MEDIUM', action: 'Raise a shortage claim.' };
    });
    const { service } = setup(provider);

    const racing = [1, 2, 3].map(() => service.create(validInput()));
    await new Promise((r) => setTimeout(r, 20));
    finish();
    const results = await Promise.allSettled(racing);

    expect(provider.classify).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected.map((r) => (r.reason as AppError).code)).toEqual([
      'IDEMPOTENCY_IN_PROGRESS',
      'IDEMPOTENCY_IN_PROGRESS',
    ]);
  });

  it.each<[string, () => Promise<Classification>]>([
    ['throws', () => Promise.reject(new Error('model unavailable'))],
    ['returns an invalid category', () => Promise.resolve({ category: 'LOST', severity: 'LOW', action: 'x' } as never)],
    ['returns a two-line action', () => Promise.resolve({ category: 'OTHER', severity: 'LOW', action: 'a\nb' })],
  ])('returns 502 and frees the key when the provider %s', async (_name, failure) => {
    const provider = spyProvider();
    provider.classify.mockImplementationOnce(failure);
    const { service } = setup(provider);

    await expect(service.create(validInput())).rejects.toMatchObject({ status: 502, code: 'CLASSIFICATION_FAILED' });

    const retry = await service.create(validInput());
    expect(retry.outcome).toBe('created');
    expect(provider.classify).toHaveBeenCalledTimes(2);
  });

  it('times out a provider that never answers and frees the key', async () => {
    const provider = spyProvider();
    provider.classify.mockImplementationOnce(() => new Promise(() => {}));
    const { service } = setup(provider, 30);

    await expect(service.create(validInput())).rejects.toMatchObject({ status: 502, code: 'CLASSIFICATION_FAILED' });
    expect((await service.create(validInput())).outcome).toBe('created');
  });

  it('aborts the signal it gave the provider when the timeout fires', async () => {
    let seen: AbortSignal | undefined;
    const provider = spyProvider((_report, { signal }) => {
      seen = signal;
      return new Promise(() => {});
    });
    const { service } = setup(provider, 30);

    await expect(service.create(validInput())).rejects.toBeInstanceOf(AppError);
    expect(seen?.aborted).toBe(true);
  });
});
