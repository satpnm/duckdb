import { z } from 'zod';
import { fail, ok } from './respond.js';

const text = z.string().trim().max(200).default('');
const saved = z.object({
  name: z.string().trim().min(1).max(200),
  folder: text,
  description: z.string().trim().max(2000).default(''),
  tags: z.array(z.string().trim().max(80)).max(24).default([]),
  sql: z.string().trim().min(1).max(200000),
});

export function registerQueryLibrary(api, library) {
  if (!library) return;
  api.get('/query/history', (req, res) =>
    ok(
      req,
      res,
      library.history(
        req.session.username,
        text.parse(req.query.search),
        z.enum(['', 'completed', 'failed', 'cancelled']).default('').parse(req.query.status),
      ),
    ),
  );
  api.delete('/query/history', (req, res) => {
    library.clearHistory(req.session.username);
    ok(req, res, {});
  });
  api.delete('/query/history/:id', (req, res) => {
    library.clearHistory(req.session.username, z.uuid().parse(req.params.id));
    ok(req, res, {});
  });
  api.get('/saved-queries', (req, res) =>
    ok(req, res, library.list(req.session.username, text.parse(req.query.search))),
  );
  api.post('/saved-queries', (req, res) =>
    ok(req, res, { id: library.save(req.session.username, saved.parse(req.body)) }, 201),
  );
  api.post('/saved-queries/import', (req, res) => {
    const entries = z.array(saved).min(1).max(100).parse(req.body);
    return ok(req, res, { ids: library.import(req.session.username, entries) }, 201);
  });
  api.patch('/saved-queries/:id', (req, res) => {
    const id = library.save(req.session.username, saved.parse(req.body), z.uuid().parse(req.params.id));
    return id ? ok(req, res, { id }) : fail(res, 404, 'NOT_FOUND', 'Saved query not found');
  });
  api.delete('/saved-queries/:id', (req, res) =>
    library.remove(req.session.username, z.uuid().parse(req.params.id))
      ? ok(req, res, {})
      : fail(res, 404, 'NOT_FOUND', 'Saved query not found'),
  );
}
