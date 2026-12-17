import { z } from 'zod';
import { identifier } from './catalog-routes.js';
import { ok } from './respond.js';
import { OperationError } from '../services/transfers.js';

const expressions = z.string().trim().max(10000).default('');
const readOptions = z.object({
  header: z.boolean().optional(),
  delimiter: z.string().max(4).optional(),
  quote: z.string().max(1).optional(),
  escape: z.string().max(1).optional(),
  nullText: z.string().max(100).optional(),
  dateFormat: z.string().max(80).optional(),
  timestampFormat: z.string().max(80).optional(),
});
const importOptions = readOptions.extend({
  schema: identifier,
  table: identifier,
  mode: z.enum(['create', 'append', 'replace']),
  skipInvalid: z.boolean().default(false),
  duplicates: z.enum(['reject', 'ignore', 'update']).default('reject'),
  confirmation: identifier.optional(),
  mapping: z
    .array(
      z.object({
        source: identifier,
        destination: identifier,
        type: z.string().trim().min(1).max(8000).optional(),
      }),
    )
    .max(256)
    .optional(),
});
const exportOptions = z.object({
  schema: identifier,
  table: identifier,
  columns: z.array(identifier).max(256).optional(),
  format: z.enum(['csv', 'tsv', 'json', 'ndjson', 'parquet']),
  where: expressions,
  order: expressions,
  filter: z.unknown().optional(),
  selected: z.array(z.record(z.string(), z.unknown())).max(1000).optional(),
  header: z.boolean().default(true),
  delimiter: z.string().min(1).max(4).default(','),
  spreadsheetSafe: z.boolean().default(false),
});

export function registerOperations(api, transfers, backups) {
  api.post('/import/upload', async (req, res) => {
    if (!req.is('application/octet-stream'))
      throw new OperationError(415, 'Upload the file as application/octet-stream');
    const filename = z.string().min(1).max(180).parse(req.query.filename);
    if (/[\u0000-\u001f/\\]/.test(filename)) throw new OperationError(400, 'Invalid file name');
    ok(req, res, await transfers.upload(req.session.id, req, filename), 201);
  });
  api.post('/import/:id/preview', async (req, res) =>
    ok(
      req,
      res,
      await transfers.preview(req.session.id, z.uuid().parse(req.params.id), readOptions.parse(req.body)),
    ),
  );
  api.post('/import/:id/execute', (req, res) =>
    ok(
      req,
      res,
      transfers.import(req.session.id, z.uuid().parse(req.params.id), importOptions.parse(req.body)),
      202,
    ),
  );
  api.get('/import/:id/rejected-records', (req, res, next) => {
    const job = transfers.get(req.session.id, z.uuid().parse(req.params.id), 'import');
    if (!job.report || job.status !== 'completed')
      throw new OperationError(404, 'No rejected-record report is available');
    res.download(job.report, 'rejected-records.csv', (error) => {
      if (error) next(error);
    });
  });
  api.post('/export', (req, res) =>
    ok(req, res, transfers.export(req.session.id, exportOptions.parse(req.body)), 202),
  );
  api.get('/export/:id/download', (req, res, next) => {
    const job = transfers.get(req.session.id, z.uuid().parse(req.params.id), 'export');
    if (job.status !== 'completed') throw new OperationError(409, 'Wait for the export to complete');
    res.download(job.path, job.filename, (error) => {
      if (error) next(error);
    });
  });
  for (const kind of ['import', 'export']) {
    api.get(`/${kind}/:id/status`, (req, res) =>
      ok(req, res, transfers.publicJob(transfers.get(req.session.id, z.uuid().parse(req.params.id), kind))),
    );
    api.post(`/${kind}/:id/cancel`, (req, res) =>
      ok(req, res, { cancelled: transfers.cancel(req.session.id, z.uuid().parse(req.params.id), kind) }),
    );
    api.delete(`/${kind}/:id`, async (req, res) => {
      await transfers.discard(req.session.id, z.uuid().parse(req.params.id), kind);
      ok(req, res, {});
    });
  }

  api.get('/backups', async (req, res) => ok(req, res, await backups.list()));
  api.post('/backups', async (req, res) => ok(req, res, await backups.create(req.session.id), 201));
  api.get('/backups/:id', async (req, res) => ok(req, res, await backups.read(req.params.id)));
  api.get('/backups/:id/download', async (req, res, next) => {
    const backup = await backups.read(req.params.id);
    res.download(backups.file(backup.id), backup.filename, (error) => {
      if (error) next(error);
    });
  });
  api.post('/backups/:id/verify', async (req, res) => ok(req, res, await backups.verify(req.params.id)));
  api.post('/backups/:id/restore', async (req, res) =>
    ok(req, res, await backups.stageRestore(req.params.id, req.body?.confirmation), 201),
  );
  api.delete('/backups/:id', async (req, res) => {
    if (req.body?.confirmation !== req.params.id)
      throw new OperationError(400, 'Confirm the backup ID before deleting');
    await backups.remove(req.params.id);
    ok(req, res, {});
  });
}
