import { once } from 'node:events';
import { z } from 'zod';
import { SessionError } from '../database/query-sessions.js';
import { ok } from './respond.js';

const statement = z
  .object({
    sql: z.string().min(1).max(200000),
    parameters: z.array(z.unknown()).max(4000),
    stream: z.boolean().default(false),
  })
  .strict();

export function registerRemoteRoutes(api, sessions, events) {
  api.post('/query-sessions/:id/migration-lock', (req, res) => {
    const { schema } = z
      .object({ schema: z.string().min(1).max(256) })
      .strict()
      .parse(req.body);
    sessions.acquireMigrationLock(req.session.id, req.params.id, schema);
    ok(req, res, {});
  });
  api.delete('/query-sessions/:id/migration-lock', (req, res) => {
    sessions.releaseMigrationLock(req.session.id, req.params.id);
    ok(req, res, {});
  });
  api.post('/remote/connections', async (req, res) => {
    const owner = req.session.id;
    const controller = new AbortController();
    const disconnected = () => {
      if (!res.writableEnded) controller.abort(new SessionError(409, 'Remote client disconnected'));
    };
    res.once('close', disconnected);
    try {
      const session = await sessions.create(owner, controller.signal);
      if (controller.signal.aborted) await sessions.close(owner, session.id);
      else ok(req, res, session, 201);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      res.removeListener('close', disconnected);
    }
  });
  api.post('/query-sessions/:id/remote', async (req, res) => {
    const body = statement.parse(req.body);
    const owner = req.session.id;
    const id = req.params.id;
    const controller = new AbortController();
    const disconnected = () => {
      if (!res.writableEnded) controller.abort(new SessionError(409, 'Remote client disconnected'));
    };
    res.once('close', disconnected);
    try {
      const result = await sessions.runRemote(owner, id, body.sql, body.parameters, {
        stream: body.stream,
        signal: controller.signal,
        async write(line, signal) {
          signal.throwIfAborted();
          if (!res.headersSent)
            res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
          if (!res.write(line)) await once(res, 'drain', { signal });
        },
      });
      if (result.catalogChanged) events.broadcast('catalog.changed', {});
      if (!res.destroyed) res.end(`${JSON.stringify({ type: 'complete', ...result })}\n`);
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      if (!res.headersSent) throw error;
      const status = error instanceof SessionError ? error.status : 500;
      res.end(
        `${JSON.stringify({ type: 'error', status, message: error instanceof SessionError ? error.message : 'Remote query failed' })}\n`,
      );
    } finally {
      res.removeListener('close', disconnected);
      if (controller.signal.aborted) await sessions.close(owner, id).catch(() => {});
    }
  });
}
