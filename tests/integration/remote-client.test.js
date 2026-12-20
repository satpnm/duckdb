import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { sql, Kysely } from 'kysely';
import { DuckDBRemoteDialect } from '../../client/duckdb-dialect.js';
import { readConfig } from '../../src/config/env.js';
import { startServer } from '../../src/server.js';

test(
  'independent Node.js Kysely clients share the managed database through authenticated HTTP',
  { timeout: 45000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-remote-'));
    const config = readConfig({
      AUTH_PASSWORD: 'disposable remote fixture password',
      DUCKDB_PATH: join(directory, 'remote.duckdb'),
      DUCKDB_CREATE_IF_MISSING: 'true',
      DUCKDB_TEMP_DIRECTORY: join(directory, 'temp'),
      APP_METADATA_DIRECTORY: join(directory, 'storage'),
      IMPORT_DIRECTORY: join(directory, 'imports'),
      EXPORT_DIRECTORY: join(directory, 'exports'),
      BACKUP_DIRECTORY: join(directory, 'backups'),
      LOG_LEVEL: 'silent',
      AUTO_CHECKPOINT_ENABLED: 'false',
      MAX_QUERY_RESULT_ROWS: '50',
      MAX_QUERY_RESULT_SIZE_MB: '1',
      MAX_QUERY_SESSIONS: '3',
      QUERY_TIMEOUT_SECONDS: '5',
    });
    let runtime;
    try {
      runtime = await startServer({ ...config, PORT: 0 });
      const port = runtime.server.address().port;
      const url = `http://127.0.0.1:${port}`;
      const send = (path, { method = 'GET', body, auth } = {}) =>
        fetch(`${url}/api/v1${path}`, {
          method,
          headers: {
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(auth ? { Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      const login = async () => {
        const response = await send('/auth/login', {
          method: 'POST',
          body: { username: 'admin', password: config.AUTH_PASSWORD },
        });
        return {
          cookie: response.headers.getSetCookie().at(-1).split(';')[0],
          csrf: (await response.json()).data.csrf,
        };
      };
      assert.equal((await send('/remote/connections', { method: 'POST' })).status, 401);
      const first = await login();
      const second = await login();
      assert.equal(
        (await send('/remote/connections', { method: 'POST', auth: { ...first, csrf: 'bad' } })).status,
        403,
      );
      const opened = await send('/remote/connections', { method: 'POST', auth: first });
      assert.equal(opened.status, 201);
      const id = (await opened.json()).data.id;
      const more = await Promise.all(
        [1, 2].map(() => send('/remote/connections', { method: 'POST', auth: second })),
      );
      for (const response of more) assert.equal(response.status, 201);
      const [secondId, thirdId] = await Promise.all(
        more.map(async (response) => (await response.json()).data.id),
      );
      const full = await send('/remote/connections', { method: 'POST', auth: first });
      assert.equal(full.status, 503);
      assert.equal((await full.json()).error.code, 'SESSION_LIMIT');
      const lock = (sessionId, auth, schema) =>
        send(`/query-sessions/${sessionId}/migration-lock`, {
          method: 'POST',
          auth,
          body: { schema },
        });
      assert.equal((await lock(id, first, 'Alpha')).status, 200);
      assert.equal((await lock(id, second, 'Alpha')).status, 404);
      assert.equal((await lock(secondId, second, 'alpha')).status, 409);
      assert.equal((await lock(thirdId, second, 'beta')).status, 200);
      assert.equal(
        (await send(`/query-sessions/${id}/migration-lock`, { method: 'DELETE', auth: second })).status,
        404,
      );
      assert.equal(
        (await send(`/query-sessions/${thirdId}/migration-lock`, { method: 'DELETE', auth: second })).status,
        200,
      );
      assert.equal(
        (
          await send(`/query-sessions/${id}/remote`, {
            method: 'POST',
            auth: second,
            body: { sql: 'SELECT 1', parameters: [] },
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await send(`/query-sessions/${id}/remote`, {
            method: 'POST',
            auth: first,
            body: { sql: 'SELECT $1', parameters: [] },
          })
        ).status,
        400,
      );
      assert.equal((await send(`/query-sessions/${id}`, { method: 'DELETE', auth: first })).status, 200);
      assert.equal((await lock(secondId, second, 'alpha')).status, 200);
      await send('/auth/logout', { method: 'POST', auth: first });
      await send('/auth/logout', { method: 'POST', auth: second });
      assert.equal(runtime.database.status.sessions, 0);

      // Use the same copy-and-import workflow as a standalone Node.js application.
      const clientDirectory = join(directory, 'client-app');
      const utilDirectory = join(clientDirectory, 'util');
      const modulesDirectory = join(clientDirectory, 'node_modules');
      await mkdir(utilDirectory, { recursive: true });
      await mkdir(modulesDirectory);
      await writeFile(join(clientDirectory, 'package.json'), JSON.stringify({ type: 'module' }));
      await copyFile(
        fileURLToPath(new URL('../../client/duckdb-dialect.js', import.meta.url)),
        join(utilDirectory, 'duckdb-dialect.js'),
      );
      await copyFile(
        fileURLToPath(new URL('./remote-client-worker.js', import.meta.url)),
        join(clientDirectory, 'worker.js'),
      );
      await symlink(
        fileURLToPath(new URL('../../node_modules/kysely', import.meta.url)),
        join(modulesDirectory, 'kysely'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const child = spawn(process.execPath, [join(clientDirectory, 'worker.js')], {
        cwd: clientDirectory,
        env: { ...process.env, REMOTE_FIXTURE_URL: url, REMOTE_FIXTURE_PASSWORD: config.AUTH_PASSWORD },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let output = '';
      child.stdout.on('data', (data) => (output += data));
      child.stderr.on('data', (data) => (output += data));
      const [code] = await once(child, 'exit');
      assert.equal(code, 0, output);
      assert.match(output, /Independent Kysely client verified/);
      assert.equal(runtime.database.status.sessions, 0);
      assert.equal(runtime.database.status.openTransactions, 0);
      assert.ok(runtime.database.checkpoints.status.pendingWrites > 0);
      assert.deepEqual((await sql`SELECT id, name FROM products`.execute(runtime.database.kysely)).rows, [
        { id: 9007199254740999n, name: 'updated' },
      ]);

      const abandoned = await login();
      const lease = (await (await send('/remote/connections', { method: 'POST', auth: abandoned })).json())
        .data.id;
      assert.equal((await lock(lease, abandoned, 'main')).status, 200);
      const executeRemote = async (sql, parameters = []) => {
        const response = await send(`/query-sessions/${lease}/remote`, {
          method: 'POST',
          auth: abandoned,
          body: { sql, parameters },
        });
        assert.equal(response.status, 200);
        const frames = (await response.text()).trim().split('\n').map(JSON.parse);
        assert.equal(frames.at(-1).type, 'complete');
      };
      await executeRemote('BEGIN');
      await executeRemote('INSERT INTO products (id, name) VALUES ($1, $2)', [777, 'abandoned']);
      assert.equal(runtime.database.status.openTransactions, 1);
      assert.equal(
        (await send(`/query-sessions/${lease}/migration-lock`, { method: 'DELETE', auth: abandoned })).status,
        409,
      );
      assert.equal(await runtime.database.checkpoints.run(), 'deferred');
      assert.equal((await send('/auth/logout', { method: 'POST', auth: abandoned })).status, 200);
      assert.equal(runtime.database.status.sessions, 0);
      assert.equal(runtime.database.status.openTransactions, 0);
      const replacement = await login();
      const replacementId = (
        await (await send('/remote/connections', { method: 'POST', auth: replacement })).json()
      ).data.id;
      assert.equal((await lock(replacementId, replacement, 'MAIN')).status, 200);
      await send('/auth/logout', { method: 'POST', auth: replacement });
      assert.equal(await runtime.database.checkpoints.run(), 'completed');
      assert.deepEqual(
        (await sql`SELECT id FROM products WHERE id = 777`.execute(runtime.database.kysely)).rows,
        [],
      );

      const client = new Kysely({
        dialect: new DuckDBRemoteDialect({
          url,
          username: 'admin',
          password: config.AUTH_PASSWORD,
        }),
      });
      try {
        const expected = [{ id: 9007199254740999n, name: 'updated' }];
        assert.deepEqual(await client.selectFrom('products').select(['id', 'name']).execute(), expected);
        // Keep the same client instance and URL over a real server restart. Its
        // old login is invalid and only acquisition may quietly authenticate again.
        await runtime.stop();
        runtime = await startServer({ ...config, PORT: port });
        assert.deepEqual(await client.selectFrom('products').select(['id', 'name']).execute(), expected);
        await runtime.stop();
        runtime = await startServer({ ...config, PORT: port, DUCKDB_READ_ONLY: true });
        assert.deepEqual(await client.selectFrom('products').select(['id', 'name']).execute(), expected);
        await assert.rejects(client.insertInto('products').values({ id: 555n }).execute(), /read.only/i);
      } finally {
        await client.destroy();
      }
    } finally {
      await runtime?.stop();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
