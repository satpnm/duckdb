import { z } from 'zod';
import { Catalog } from '../services/catalog.js';
import { TableBrowser } from '../services/table-browser.js';
import { ok } from './respond.js';

export const identifier = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !value.includes('\0'));
const objectKind = z.enum(['table', 'view', 'index', 'sequence', 'macro', 'type']);
const expression = z.string().trim().max(10000).default('');
const page = z.object({
  where: expression,
  order: expression,
  limit: z.number().int().min(1).max(1000),
  offset: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER - 1000)
    .default(0),
  filter: z.unknown().optional(),
});

export function registerCatalogRoutes(api, database, events) {
  const catalog = new Catalog(database);
  const browser = new TableBrowser(database);
  api.get('/database/info', async (req, res) => ok(req, res, await catalog.info()));
  api.get('/schemas', async (req, res) => ok(req, res, await catalog.schemas()));
  api.post('/schemas', async (req, res) => {
    const { name, ifNotExists } = z
      .object({ name: identifier, ifNotExists: z.boolean().default(false) })
      .parse(req.body);
    await catalog.createSchema(name, ifNotExists);
    events.broadcast('catalog.changed', { schema: name });
    ok(req, res, { name }, 201);
  });
  api.delete('/schemas/:schema', async (req, res) => {
    const name = identifier.parse(req.params.schema);
    const body = z.object({ cascade: z.boolean().default(false), confirmation: identifier }).parse(req.body);
    if (body.confirmation !== name) throw new CatalogError(400, 'Type the schema name to confirm removal');
    await catalog.dropSchema(name, body.cascade);
    events.broadcast('catalog.changed', { schema: name });
    ok(req, res, {});
  });
  api.get('/schemas/:schema/objects', async (req, res) =>
    ok(req, res, await catalog.objects(identifier.parse(req.params.schema))),
  );
  api.get('/schemas/:schema/suggestions', async (req, res) =>
    ok(req, res, await catalog.suggestions(identifier.parse(req.params.schema))),
  );
  api.get('/schemas/:schema/objects/:kind/:object', async (req, res) =>
    ok(
      req,
      res,
      await browser.metadata(
        identifier.parse(req.params.schema),
        identifier.parse(req.params.object),
        objectKind.parse(req.params.kind),
      ),
    ),
  );
  api.get('/schemas/:schema/tables', async (req, res) =>
    ok(
      req,
      res,
      (await catalog.objects(identifier.parse(req.params.schema))).filter(({ kind }) => kind === 'table'),
    ),
  );
  for (const detail of ['', '/structure', '/ddl', '/statistics']) {
    api.get(`/schemas/:schema/tables/:table${detail}`, async (req, res) => {
      const metadata = await browser.metadata(
        identifier.parse(req.params.schema),
        identifier.parse(req.params.table),
      );
      ok(
        req,
        res,
        detail === '/ddl'
          ? { sql: metadata.sql }
          : detail === '/statistics'
            ? { estimatedRows: metadata.estimate }
            : metadata,
      );
    });
  }
  api.post('/schemas/:schema/tables/:table/data', async (req, res) =>
    ok(
      req,
      res,
      await browser.page(
        identifier.parse(req.params.schema),
        identifier.parse(req.params.table),
        page.parse(req.body),
        AbortSignal.timeout(database.config.QUERY_TIMEOUT_SECONDS * 1000),
      ),
    ),
  );
  api.post('/schemas/:schema/tables/:table/count', async (req, res) =>
    ok(
      req,
      res,
      await browser.count(
        identifier.parse(req.params.schema),
        identifier.parse(req.params.table),
        expression.parse(req.body?.where),
        AbortSignal.timeout(database.config.QUERY_TIMEOUT_SECONDS * 1000),
        req.body?.filter,
      ),
    ),
  );
}

export class CatalogError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
