import { z } from 'zod';
import { qualifiedName } from '../database/identifiers.js';
import { extensionCatalogSql } from '../database/database-manager.js';
import { identifier } from './catalog-routes.js';
import { OperationError } from '../services/transfers.js';
import { logs, logPath, logTail } from '../services/logger.js';
import { ok } from './respond.js';

const extensionName = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/i);
const runtimeSetting = z.discriminatedUnion('name', [
  z.object({ name: z.literal('threads'), value: z.number().int().min(1).max(256) }),
  z.object({
    name: z.enum(['memory_limit', 'max_temp_directory_size']),
    value: z
      .string()
      .trim()
      .regex(/^\d+(?:\.\d+)?\s*(?:KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/i),
  }),
]);

export function registerAdmin(api, database) {
  const config = database.config;
  const lookup = async (sql, values) =>
    database.withConnection(
      async (connection) => {
        const result = await connection.run(sql, values);
        try {
          return await result.getRowObjectsJson();
        } finally {
          result.closeSync();
        }
      },
      AbortSignal.timeout(config.QUERY_TIMEOUT_SECONDS * 1000),
    );

  api.get('/database/settings', async (req, res) =>
    ok(
      req,
      res,
      await lookup(`
    SELECT name, value, description, input_type AS type, scope FROM duckdb_settings()
    WHERE name IN ('memory_limit', 'threads', 'max_temp_directory_size', 'enable_external_access',
      'lock_configuration', 'autoinstall_known_extensions', 'autoload_known_extensions', 'allow_unsigned_extensions',
      'allow_community_extensions', 'checkpoint_threshold', 'wal_autocheckpoint_entries') ORDER BY name`),
    ),
  );
  api.patch('/database/settings', async (req, res) => {
    const { name, value } = runtimeSetting.parse(req.body);
    const setting = typeof value === 'number' ? String(value) : `'${value}'`;
    try {
      await lookup(`SET GLOBAL ${name} = ${setting}`);
    } catch (error) {
      throw new OperationError(400, error.message);
    }
    ok(req, res, { name, value });
  });
  api.get('/database/storage', async (req, res) =>
    ok(
      req,
      res,
      await lookup(`
    SELECT database_name, database_size, block_size, total_blocks, used_blocks, free_blocks,
      wal_size, memory_usage, memory_limit FROM pragma_database_size()
    WHERE database_name = current_database()`),
    ),
  );
  api.get('/schemas/:schema/tables/:name/storage', async (req, res) => {
    const table = qualifiedName(identifier.parse(req.params.schema), identifier.parse(req.params.name));
    ok(req, res, await lookup('SELECT * FROM pragma_storage_info($1) LIMIT 1000', [table]));
  });
  api.get('/extensions', async (req, res) =>
    ok(
      req,
      res,
      config.DUCKDB_ENABLE_EXTERNAL_ACCESS ? await lookup(extensionCatalogSql) : database.startupExtensions,
    ),
  );
  for (const action of ['install', 'load']) {
    api.post(`/extensions/${action}`, async (req, res) => {
      const name = extensionName.parse(req.body?.name);
      if (!config.DUCKDB_ALLOW_EXTENSION_INSTALLATION || !config.DUCKDB_ENABLE_EXTERNAL_ACCESS) {
        throw new OperationError(
          403,
          'Enable extension administration and external access in server configuration to use this operation',
        );
      }
      try {
        await lookup(`${action.toUpperCase()} ${name}`);
      } catch (error) {
        throw new OperationError(400, String(error.message).slice(0, 900));
      }
      ok(req, res, { name, action });
    });
  }
  api.get('/logs', async (req, res) => ok(req, res, await logs(config)));
  api.get('/logs/:name', async (req, res) => {
    const path = logPath(config, req.params.name);
    if (!path) throw new OperationError(404, 'Log not found');
    try {
      ok(req, res, { text: await logTail(path) });
    } catch (error) {
      if (error.code === 'ENOENT') throw new OperationError(404, 'Log not found');
      throw error;
    }
  });
  api.get('/logs/:name/download', (req, res, next) => {
    const path = logPath(config, req.params.name);
    if (!path) throw new OperationError(404, 'Log not found');
    res.download(path, req.params.name, (error) => {
      if (error) next(error);
    });
  });
}
