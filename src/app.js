import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { format } from 'sql-formatter';
import { QueryQueueError } from './database/query-scheduler.js';
import { SessionError } from './database/query-sessions.js';
import { FilterError } from './database/visual-filter.js';
import { BrowseError } from './services/table-browser.js';
import { CatalogError, registerCatalogRoutes } from './http/catalog-routes.js';
import { registerDesignerRoutes } from './http/designer-routes.js';
import { registerQueryLibrary } from './http/query-library-routes.js';
import { registerOperations } from './http/operation-routes.js';
import { registerAdmin } from './http/admin-routes.js';
import { OperationError } from './services/transfers.js';
import { DesignError } from './services/type-designer.js';
import { fail, ok } from './http/respond.js';
import { requestUsesHttps } from './http/request-security.js';

const assets = fileURLToPath(new URL('../public/', import.meta.url));
const fontAwesome = new URL('../node_modules/@fortawesome/fontawesome-free/', import.meta.url);
const credentials = z.object({ username: z.string().min(1).max(128), password: z.string().min(1).max(1024) });
const query = z.object({
  sessionId: z.uuid(),
  sql: z.string().min(1).max(200000),
  stopOnError: z.boolean().optional(),
  atomic: z.boolean().optional(),
});

export function createApp({ database, auth, sessions, events, logger, library, transfers, backups }) {
  const app = express();
  const cdn = database.config.ASSET_CDN_ORIGIN;
  app.disable('x-powered-by');
  const securityHeaders = (secure) =>
    helmet({
      strictTransportSecurity: secure,
      contentSecurityPolicy: {
        directives: {
          ...(secure ? {} : { upgradeInsecureRequests: null }),
          ...(cdn ? { styleSrc: ["'self'", "'unsafe-inline'", cdn], fontSrc: ["'self'", 'data:', cdn] } : {}),
        },
      },
    });
  const httpHeaders = securityHeaders(false);
  const httpsHeaders = securityHeaders(true);
  app.use((req, res, next) => (requestUsesHttps(req) ? httpsHeaders : httpHeaders)(req, res, next));
  app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.set('X-Request-ID', req.requestId);
    next();
  });
  app.get('/healthz', (_req, res) => {
    res.status(database.status.accepting ? 200 : 503).json({ ready: database.status.accepting });
  });

  const api = express.Router();
  app.use('/api/v1', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const started = performance.now();
    res.once('finish', () => {
      logger.debug(
        {
          requestId: req.requestId,
          method: req.method,
          status: res.statusCode,
          durationMs: Math.round(performance.now() - started),
        },
        'API request',
      );
    });
    const safe = req.method === 'GET' || req.method === 'HEAD';
    if (!safe && req.get('Sec-Fetch-Site') === 'cross-site')
      return fail(res, 403, 'CROSS_SITE', 'Cross-site request rejected');
    next();
  });
  api.use(express.json({ limit: '256kb' }));
  api.post('/auth/login', async (req, res) => {
    if (!req.is('application/json')) return fail(res, 415, 'CONTENT_TYPE', 'Expected JSON');
    const body = credentials.parse(req.body);
    const result = await auth.login(req, res, body);
    if (result.status === 200) return ok(req, res, sessionInfo(result.session));
    if (result.status === 429) {
      res.set('Retry-After', String(result.retryAfter));
      return fail(res, 429, 'LOGIN_BUSY', 'Login is busy. Try again in a moment.');
    }
    if (result.status === 503) return fail(res, 503, 'SESSION_LIMIT', 'Session capacity reached');
    return fail(res, 401, 'INVALID_CREDENTIALS', 'Invalid username or password');
  });

  api.use((req, res, next) => {
    req.session = auth.read(req);
    if (!req.session) return fail(res, 401, 'AUTH_REQUIRED', 'Sign in to continue');
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      !auth.validCsrf(req.session, req.get('X-CSRF-Token'))
    ) {
      return fail(res, 403, 'INVALID_CSRF', 'Invalid session request token');
    }
    next();
  });
  api.get('/auth/session', (req, res) => ok(req, res, sessionInfo(req.session)));
  api.get('/auth/csrf', (req, res) => ok(req, res, { csrf: req.session.csrf }));
  api.post('/auth/logout', async (req, res) => {
    await auth.logout(req, res);
    ok(req, res, {});
  });

  api.get('/database/status', (req, res) =>
    ok(req, res, { ...database.status, checkpoint: database.checkpoints.status }),
  );
  registerCatalogRoutes(api, database, events);
  registerDesignerRoutes(api, database, events);
  registerQueryLibrary(api, library);
  registerOperations(api, transfers, backups);
  registerAdmin(api, database);
  api.get('/database/health', (req, res) => ok(req, res, { ready: database.status.accepting }));
  api.post('/checkpoint', async (req, res) => ok(req, res, { outcome: await database.checkpoints.run() }));
  api.get('/checkpoint/status', (req, res) => ok(req, res, database.checkpoints.status));
  api.get('/checkpoint/history', (req, res) => ok(req, res, database.checkpoints.history));
  api.get('/events', (req, res) => {
    if (!events.attach(req.session.id, res))
      return fail(res, 429, 'EVENT_LIMIT', 'Too many active event streams');
    const timer = setTimeout(() => res.end(), Math.max(1, req.session.expiresAt - Date.now()));
    timer.unref();
    res.once('close', () => clearTimeout(timer));
  });

  api.post('/query-sessions', async (req, res) => ok(req, res, await sessions.create(req.session.id), 201));
  api.get('/query-sessions', (req, res) => ok(req, res, sessions.list(req.session.id)));
  api.get('/query-sessions/:id', (req, res) =>
    ok(req, res, sessions.describe(sessions.get(req.session.id, req.params.id))),
  );
  api.delete('/query-sessions/:id', async (req, res) => {
    await sessions.close(req.session.id, req.params.id);
    ok(req, res, {});
  });
  api.post('/query-sessions/:id/cancel', (req, res) =>
    ok(req, res, { cancelled: sessions.cancel(req.session.id, req.params.id) }),
  );
  for (const command of ['begin', 'commit', 'rollback']) {
    api.post(`/query-sessions/:id/${command}`, async (req, res) =>
      ok(req, res, await sessions.run(req.session.id, req.params.id, command.toUpperCase())),
    );
  }
  api.post('/query/execute', async (req, res) => {
    const body = query.parse(req.body);
    const started = performance.now();
    const result = await sessions.run(req.session.id, body.sessionId, body.sql, body);
    if (database.config.LOG_SQL_STATEMENTS)
      logger.info({ queryId: result.queryId, sql: body.sql }, 'SQL executed');
    try {
      library?.record(
        req.session.username,
        result.queryId,
        body.sql,
        result.status,
        performance.now() - started,
      );
    } catch {
      logger.warn({ requestId: req.requestId }, 'History write failed after query execution');
    }
    ok(req, res, result);
  });
  api.post('/query/explain', async (req, res) => {
    const body = query.extend({ analyze: z.boolean().default(false) }).parse(req.body);
    ok(
      req,
      res,
      await sessions.run(req.session.id, body.sessionId, body.sql, {
        explain: body.analyze ? 'analyze' : 'plan',
      }),
    );
  });
  api.post('/query/format', (req, res) => {
    const { sql } = z.object({ sql: z.string().min(1).max(200000) }).parse(req.body);
    try {
      return ok(req, res, { sql: format(sql, { language: 'duckdb', keywordCase: 'upper' }) });
    } catch (error) {
      return fail(res, 400, 'FORMAT', error.message);
    }
  });
  api.get('/query/active', (req, res) => ok(req, res, sessions.active(req.session.id)));
  api.get('/query/:id/status', (req, res) => {
    const active = sessions.active(req.session.id).find(({ queryId }) => queryId === req.params.id);
    if (active) return ok(req, res, active);
    const cached = sessions.cache.read(req.session.id, req.params.id);
    return cached
      ? ok(req, res, { queryId: cached.queryId, status: cached.status })
      : fail(res, 404, 'NOT_FOUND', 'Query not found');
  });
  api.get('/query/:id/results', (req, res) => {
    const result = sessions.cache.read(req.session.id, req.params.id);
    return result
      ? ok(req, res, result)
      : fail(res, 404, 'NOT_FOUND', 'Query results expired or are unavailable');
  });
  api.delete('/query/:id/results', (req, res) =>
    sessions.cache.delete(req.session.id, req.params.id)
      ? ok(req, res, {})
      : fail(res, 404, 'NOT_FOUND', 'Query results unavailable'),
  );
  api.post('/query/:id/cancel', (req, res) => {
    const active = sessions.active(req.session.id).find(({ queryId }) => queryId === req.params.id);
    return active
      ? ok(req, res, { cancelled: sessions.cancel(req.session.id, active.sessionId) })
      : fail(res, 404, 'NOT_FOUND', 'Query is no longer running');
  });
  api.use((_req, res) => fail(res, 404, 'NOT_FOUND', 'API endpoint not found'));

  for (const directory of ['css', 'webfonts']) {
    app.use(
      `/vendor/fontawesome/${directory}`,
      express.static(fileURLToPath(new URL(directory, fontAwesome))),
    );
  }
  if (cdn) {
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replaceAll(
      /href="(\/(?:generated\/utilities\.css|vendor\/fontawesome\/css\/[\w.-]+))"/g,
      `href="${cdn}$1"`,
    );
    app.get(['/', '/index.html'], (_req, res) => res.type('html').send(html));
  }
  app.use(express.static(assets));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof z.ZodError)
      return fail(
        res,
        400,
        'VALIDATION_FAILED',
        'Invalid request',
        error.issues.map(({ path, code }) => ({ path, code })),
      );
    if (error instanceof QueryQueueError) return fail(res, 503, error.code, error.message);
    if (error instanceof SessionError) return fail(res, error.status, 'QUERY_SESSION', error.message);
    if (error instanceof CatalogError || error instanceof BrowseError || error instanceof DesignError)
      return fail(res, error.status, 'CATALOG', error.message);
    if (error instanceof FilterError) return fail(res, 400, 'INVALID_FILTER', error.message);
    if (error instanceof OperationError) return fail(res, error.status, 'OPERATION', error.message);
    if (error.type === 'entity.too.large')
      return fail(res, 413, 'REQUEST_SIZE', 'Request exceeds the size limit');
    if (error.type === 'entity.parse.failed') return fail(res, 400, 'INVALID_JSON', 'Invalid JSON request');
    logger.error({ requestId: req.requestId, errorType: error.name }, 'Request failed');
    return fail(res, 500, 'REQUEST_FAILED', 'The operation failed');
  });
  return app;
}

function sessionInfo(session) {
  return { username: session.username, csrf: session.csrf, expiresAt: session.expiresAt };
}
