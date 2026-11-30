export interface Config {
  port: number;
  databasePath: string;
  classifyTimeoutMs: number;
}

/** Reads optional settings; a malformed value fails at startup instead of on every request. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    port: positiveInt(env, 'PORT', 3000, 65_535),
    databasePath: env.DATABASE_PATH?.trim() || 'delivery-exceptions.sqlite',
    classifyTimeoutMs: positiveInt(env, 'CLASSIFY_TIMEOUT_MS', 10_000, 120_000),
  };
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer from 1 to ${max}, got "${raw}"`);
  }
  return value;
}
