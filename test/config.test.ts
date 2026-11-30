import { loadConfig } from '../src/config';

describe('loadConfig', () => {
  it('uses defaults when nothing is set', () => {
    expect(loadConfig({})).toEqual({ port: 3000, databasePath: 'delivery-exceptions.sqlite', classifyTimeoutMs: 10_000 });
  });

  it('reads valid values', () => {
    expect(loadConfig({ PORT: '8080', DATABASE_PATH: '/data/x.sqlite', CLASSIFY_TIMEOUT_MS: '2500' })).toEqual({
      port: 8080,
      databasePath: '/data/x.sqlite',
      classifyTimeoutMs: 2500,
    });
  });

  it.each([
    ['CLASSIFY_TIMEOUT_MS', '10s'],
    ['CLASSIFY_TIMEOUT_MS', '0'],
    ['CLASSIFY_TIMEOUT_MS', '1.5'],
    ['PORT', 'abc'],
    ['PORT', '70000'],
  ])('rejects %s=%s at startup', (name, value) => {
    expect(() => loadConfig({ [name]: value })).toThrow(name);
  });
});
