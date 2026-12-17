import { resolve } from 'node:path';
import { z } from 'zod';
const flag = (fallback) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');
const integer = (value, min = 1, max = 1_000_000) => z.coerce.number().int().min(min).max(max).default(value);
const size = (value) =>
  z
    .string()
    .regex(/^\d+(?:\.\d+)?\s*(?:KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/i)
    .default(value);
const path = (value) =>
  z
    .string()
    .min(1)
    .default(value)
    .transform((value) => resolve(value));
const optionalSecret = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);
const schema = z
  .object({
    APP_NAME: z.string().min(1).default('DuckDB Studio'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: integer(8080, 1, 65535),
    ASSET_CDN_ORIGIN: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .url()
        .refine((value) => {
          const url = URL.parse(value);
          return url?.protocol === 'https:' && url.href === `${url.origin}/`;
        }, 'Use an HTTPS origin without a path')
        .transform((value) => new URL(value).origin)
        .optional(),
    ),
    AUTH_USERNAME: z.string().min(1).default('admin'),
    AUTH_PASSWORD: optionalSecret,
    AUTH_PASSWORD_HASH: optionalSecret,
    SESSION_SECRET: z.string().min(32),
    SESSION_MAX_AGE_HOURS: integer(12, 1, 168),
    SESSION_SECURE_COOKIE: flag(true),
    LOGIN_MAX_ATTEMPTS: integer(5),
    LOGIN_LOCKOUT_MINUTES: integer(15),
    DUCKDB_PATH: path('./data/database.duckdb'),
    DUCKDB_MEMORY_LIMIT: size('2GB'),
    DUCKDB_THREADS: integer(4, 1, 256),
    DUCKDB_TEMP_DIRECTORY: path('./data/tmp'),
    DUCKDB_MAX_TEMP_DIRECTORY_SIZE: size('20GB'),
    DUCKDB_READ_ONLY: flag(false),
    DUCKDB_CREATE_IF_MISSING: flag(false),
    DUCKDB_DEFAULT_SCHEMA: z.string().min(1).default('main'),
    DUCKDB_ENABLE_EXTERNAL_ACCESS: flag(false),
    DUCKDB_ALLOW_EXTENSION_INSTALLATION: flag(false),
    DUCKDB_ALLOW_UNSIGNED_EXTENSIONS: flag(false),
    AUTO_CHECKPOINT_ENABLED: flag(true),
    CHECKPOINT_INTERVAL_SECONDS: integer(60),
    CHECKPOINT_AFTER_WRITE: flag(true),
    CHECKPOINT_WRITE_THRESHOLD: integer(100),
    CHECKPOINT_DEBOUNCE_SECONDS: integer(5),
    CHECKPOINT_ON_SHUTDOWN: flag(true),
    CHECKPOINT_MAX_RETRIES: integer(3, 0, 10),
    CHECKPOINT_RETRY_DELAY_SECONDS: integer(5, 1, 3600),
    SHUTDOWN_TIMEOUT_SECONDS: integer(30, 1, 3600),
    QUERY_TIMEOUT_SECONDS: integer(120, 1, 86400),
    MAX_CONCURRENT_QUERIES: integer(4, 1, 64),
    MAX_QUEUED_QUERIES: integer(50, 0, 10_000),
    MAX_QUERY_SESSIONS: integer(12, 1, 128),
    MAX_QUERY_RESULT_ROWS: integer(10000),
    MAX_QUERY_RESULT_SIZE_MB: integer(25, 1, 1024),
    MAX_SESSION_RESULT_CACHE_MB: integer(100, 1, 4096),
    MAX_TOTAL_RESULT_CACHE_MB: integer(256, 1, 4096),
    QUERY_RESULT_RETENTION_MINUTES: integer(30, 1, 1440),
    DEFAULT_PAGE_SIZE: integer(100, 1, 1000),
    MAX_PAGE_SIZE: integer(1000, 1, 1000),
    QUERY_HISTORY_ENABLED: flag(true),
    QUERY_HISTORY_LIMIT: integer(500),
    QUERY_HISTORY_RETENTION_DAYS: integer(30),
    IMPORT_DIRECTORY: path('./data/imports'),
    EXPORT_DIRECTORY: path('./data/exports'),
    MAX_UPLOAD_SIZE_MB: integer(2048),
    TEMP_FILE_RETENTION_HOURS: integer(24),
    AUTO_BACKUP_ENABLED: flag(false),
    BACKUP_DIRECTORY: path('./backups'),
    BACKUP_INTERVAL_HOURS: integer(24),
    BACKUP_RETENTION_DAYS: integer(7),
    BACKUP_VERIFY_ENABLED: flag(true),
    APP_METADATA_DIRECTORY: path('./storage'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    LOG_DIRECTORY: path('./logs'),
    LOG_RETENTION_DAYS: integer(14),
    LOG_SQL_STATEMENTS: flag(false),
  })
  .superRefine((config, ctx) => {
    if (!config.AUTH_PASSWORD_HASH && !config.AUTH_PASSWORD) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_PASSWORD_HASH'],
        message: 'Configure a password hash or explicit password',
      });
    }
    if (config.DEFAULT_PAGE_SIZE > config.MAX_PAGE_SIZE) {
      ctx.addIssue({ code: 'custom', path: ['DEFAULT_PAGE_SIZE'], message: 'Must be at most MAX_PAGE_SIZE' });
    }
  });
export function readConfig(env = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid environment configuration:\n${issues.join('\n')}`);
  }
  return Object.freeze(result.data);
}
