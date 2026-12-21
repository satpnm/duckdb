import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sql } from 'kysely';
import { readConfig } from '../../src/config/env.js';
import { startServer } from '../../src/server.js';

test(
  'authenticated HTTP and event streams own their sessions and expire unfinished writes',
  { timeout: 15000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-http-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const config = readConfig({
      AUTH_PASSWORD: 'disposable HTTP fixture password',
      DUCKDB_PATH: join(directory, 'integration.duckdb'),
      DUCKDB_TEMP_DIRECTORY: join(directory, 'temp'),
      DUCKDB_CREATE_IF_MISSING: 'true',
      APP_METADATA_DIRECTORY: join(directory, 'storage'),
      IMPORT_DIRECTORY: join(directory, 'imports'),
      EXPORT_DIRECTORY: join(directory, 'exports'),
      BACKUP_DIRECTORY: join(directory, 'backups'),
      LOG_LEVEL: 'silent',
      AUTO_CHECKPOINT_ENABLED: 'false',
    });
    const runtime = await startServer({ ...config, PORT: 0 });
    t.after(() => runtime.stop());
    const base = `http://127.0.0.1:${runtime.server.address().port}/api/v1`;
    const send = (path, method = 'GET', body, auth, extraHeaders) =>
      fetch(base + path, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(auth ? { Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf } : {}),
          ...extraHeaders,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    const login = async (https = false) => {
      const response = await send(
        '/auth/login',
        'POST',
        {
          username: 'admin',
          password: config.AUTH_PASSWORD,
        },
        undefined,
        https ? { 'X-Forwarded-Proto': 'https' } : undefined,
      );
      assert.equal(response.status, 200);
      const cookie = response.headers.getSetCookie().at(-1);
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      assert.match(cookie, /Max-Age=43200/);
      assert.equal(/; Secure(?:;|$)/.test(cookie), https);
      assert.equal(response.headers.has('Strict-Transport-Security'), https);
      assert.equal(
        response.headers.get('Content-Security-Policy').includes('upgrade-insecure-requests'),
        https,
      );
      return { cookie: cookie.split(';')[0], csrf: (await response.json()).data.csrf };
    };

    try {
      assert.equal((await send('/database/status')).status, 401);
      assert.equal((await send('/events')).status, 401);
      const first = await login();
      const second = await login();
      const secure = await login(true);
      assert.equal(
        (await send('/auth/logout', 'POST', {}, secure, { 'X-Forwarded-Proto': 'https' })).status,
        200,
      );
      assert.notEqual(first.cookie, second.cookie);
      assert.equal((await send('/query-sessions', 'POST', {}, { ...first, csrf: 'wrong' })).status, 403);
      const opened = await send('/query-sessions', 'POST', {}, first);
      assert.equal(opened.status, 201);
      const id = (await opened.json()).data.id;
      const syntax = await send('/query/execute', 'POST', { sessionId: id, sql: 'SELCT 1' }, first);
      assert.equal(syntax.status, 400);
      assert.match((await syntax.json()).error.message, /syntax|parser/i);
      assert.equal((await send(`/query-sessions/${id}`, 'GET', undefined, second)).status, 404);
      assert.equal(
        (await send('/query/execute', 'POST', { sessionId: id, sql: 'SELECT 1' }, second)).status,
        404,
      );

      const stream = await send('/events', 'GET', undefined, first);
      assert.match(stream.headers.get('content-type'), /text\/event-stream/);
      const reader = stream.body.getReader();
      try {
        const result = await send(
          '/query/execute',
          'POST',
          {
            sessionId: id,
            sql: 'CREATE TABLE expiring (i INT); BEGIN; INSERT INTO expiring VALUES (99)',
          },
          first,
        );
        assert.equal(result.status, 200);
        assert.equal((await result.json()).data.transaction, 'active');
        const text = new TextDecoder();
        let received = '';
        while (!received.includes('query.completed')) {
          const chunk = await reader.read();
          assert.equal(chunk.done, false);
          received += text.decode(chunk.value, { stream: true });
        }
        assert.match(received, /query\.started/);
      } finally {
        await reader.cancel();
      }

      runtime.auth.read({ headers: { cookie: first.cookie } }).expiresAt = Date.now() - 1;
      await runtime.auth.sweep();
      assert.equal((await send('/auth/session', 'GET', undefined, first)).status, 401);
      assert.equal(runtime.database.status.openTransactions, 0);
      assert.equal(runtime.database.status.sessions, 0);
      assert.deepEqual(await runtime.database.kysely.selectFrom('expiring').selectAll().execute(), []);
      assert.equal((await send('/auth/logout', 'POST', {}, second)).status, 200);
      assert.equal((await send('/auth/session', 'GET', undefined, second)).status, 401);

      for (let index = 0; index < 10; index++) {
        assert.equal(
          (await send('/auth/login', 'POST', { username: 'admin', password: 'wrong' })).status,
          401,
        );
      }
      assert.equal(
        (await send('/auth/login', 'POST', { username: 'admin', password: config.AUTH_PASSWORD })).status,
        200,
      );

      const csv = join(directory, 'private.csv');
      await writeFile(csv, 'id\n42\n');
      for (const statement of [
        sql`SELECT id FROM read_csv(${csv})`,
        sql`SELECT content FROM read_text(${directory} || '/private' || '.csv')`,
        sql`COPY (SELECT 1) TO '.env-copy'`,
        sql`INSTALL httpfs`,
      ]) {
        await assert.rejects(statement.execute(runtime.database.kysely), /Permission/i);
      }
      const staged = join(config.IMPORT_DIRECTORY, 'allowed.csv');
      await writeFile(staged, 'id\n42\n');
      const { rows: fileRows } = await sql`SELECT id::INTEGER AS id FROM read_csv(${staged})`.execute(
        runtime.database.kysely,
      );
      assert.deepEqual(fileRows, [{ id: 42 }]);
      const { rows: settings } = await sql`SELECT
        current_setting('enable_external_access') AS external_access,
        current_setting('allow_community_extensions') AS community_extensions,
        current_setting('allow_unsigned_extensions') AS unsigned_extensions,
        current_setting('autoinstall_known_extensions') AS auto_install,
        current_setting('autoload_known_extensions') AS auto_load`.execute(runtime.database.kysely);
      assert.deepEqual(settings, [
        {
          external_access: false,
          community_extensions: true,
          unsigned_extensions: false,
          auto_install: true,
          auto_load: true,
        },
      ]);
      await assert.rejects(
        sql`SET lock_configuration = false`.execute(runtime.database.kysely),
        /lock|cannot/i,
      );
    } finally {
      await runtime.stop();
    }
  },
);
