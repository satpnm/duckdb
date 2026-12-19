import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { readConfig } from '../../src/config/env.js';
import { startServer } from '../../src/server.js';

test(
  'authenticated transfer jobs, verified backup, restore staging and durable query library',
  { timeout: 20000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'duckdb-studio-operations-'));
    const config = readConfig({
      AUTH_PASSWORD: 'disposable operations password',
      SESSION_SECURE_COOKIE: 'false',
      DUCKDB_CREATE_IF_MISSING: 'true',
      AUTO_CHECKPOINT_ENABLED: 'false',
      DUCKDB_PATH: join(dir, 'operations.duckdb'),
      DUCKDB_TEMP_DIRECTORY: join(dir, 'tmp'),
      IMPORT_DIRECTORY: join(dir, 'in'),
      EXPORT_DIRECTORY: join(dir, 'out'),
      APP_METADATA_DIRECTORY: join(dir, 'storage'),
      BACKUP_DIRECTORY: join(dir, 'backups'),
      LOG_LEVEL: 'silent',
    });
    let runtime;
    let credentials;
    function send(path, method = 'GET', body, upload = false, session = credentials) {
      const headers = session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {};
      if (body !== undefined)
        headers['Content-Type'] = upload ? 'application/octet-stream' : 'application/json';
      return fetch(`http://127.0.0.1:${runtime.server.address().port}/api/v1${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : upload ? body : JSON.stringify(body),
      });
    }
    async function login() {
      const response = await send(
        '/auth/login',
        'POST',
        { username: 'admin', password: config.AUTH_PASSWORD },
        false,
        null,
      );
      assert.equal(response.status, 200);
      return {
        cookie: response.headers.getSetCookie().at(-1).split(';')[0],
        csrf: (await response.json()).data.csrf,
      };
    }
    async function json(response, status = 200) {
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      return body.data;
    }
    async function finish(kind, id) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const job = await json(await send(`/${kind}/${id}/status`));
        if (job.status === 'completed') return job;
        assert.notEqual(job.status, 'failed', job.error);
        await wait(20);
      }
      throw new Error('Operation did not complete');
    }

    try {
      runtime = await startServer({ ...config, PORT: 0 });
      credentials = await login();
      assert.ok((await json(await send('/database/settings'))).some(({ name }) => name === 'memory_limit'));
      await json(await send('/database/settings', 'PATCH', { name: 'threads', value: 2 }));
      assert.equal(
        (await json(await send('/database/settings'))).find(({ name }) => name === 'threads').value,
        '2',
      );
      assert.equal((await json(await send('/database/storage'))).length, 1);
      assert.ok((await json(await send('/extensions'))).length > 0);
      const other = await login();
      const upload = await json(
        await send(
          '/import/upload?filename=fixture.csv',
          'POST',
          'id,notes\n1,first\n2,=SUM(1)\n3,third\n',
          true,
        ),
        201,
      );
      assert.equal((await send(`/import/${upload.id}/status`, 'GET', undefined, false, other)).status, 404);
      const preview = await json(await send(`/import/${upload.id}/preview`, 'POST', { header: true }));
      assert.deepEqual(
        preview.columns.map(({ name }) => name),
        ['id', 'notes'],
      );
      assert.equal(preview.rows.length, 3);
      await json(
        await send(`/import/${upload.id}/execute`, 'POST', {
          schema: 'main',
          table: 'incoming',
          mode: 'create',
          header: true,
        }),
        202,
      );
      assert.equal(String((await finish('import', upload.id)).summary.rows), '3');
      const exported = await json(
        await send('/export', 'POST', {
          schema: 'main',
          table: 'incoming',
          where: 'id >= 2',
          order: 'id',
          format: 'csv',
          spreadsheetSafe: true,
          filter: { column: 'id', operator: 'less', value: '4' },
        }),
        202,
      );
      await finish('export', exported.id);
      const download = await send(`/export/${exported.id}/download`);
      assert.equal(download.status, 200);
      assert.match(await download.text(), /id,notes\r?\n2,'=SUM\(1\)\r?\n3,third/);
      assert.equal(
        (await send(`/export/${exported.id}/download`, 'GET', undefined, false, other)).status,
        404,
      );
      assert.equal(
        (await send('/import/upload?filename=..%2Fescape.csv', 'POST', 'id\n1', true)).status,
        400,
      );

      const dirty = await json(
        await send(
          '/import/upload?filename=rejected.csv',
          'POST',
          'id,notes\n4,fourth\n5,missing,extra\n6,sixth\n',
          true,
        ),
        201,
      );
      await json(
        await send(`/import/${dirty.id}/execute`, 'POST', {
          schema: 'main',
          table: 'incoming',
          mode: 'append',
          header: true,
          delimiter: ',',
          skipInvalid: true,
        }),
        202,
      );
      const appended = await finish('import', dirty.id);
      assert.equal(appended.summary.rejected, 1);
      assert.equal(appended.hasRejectedRecords, true);
      const report = await send(`/import/${dirty.id}/rejected-records`);
      assert.equal(report.status, 200);
      assert.match(await report.text(), /missing,extra/);
      const suggestions = await json(await send('/schemas/main/suggestions'));
      assert.ok(suggestions.some(({ name, kind }) => name === 'incoming' && kind === 'table'));
      const session = await json(await send('/query-sessions', 'POST'), 201);
      const keyed = await json(
        await send('/query/execute', 'POST', {
          sessionId: session.id,
          sql: 'ALTER TABLE incoming ADD PRIMARY KEY (id)',
        }),
      );
      assert.equal(keyed.status, 'completed');
      const picked = await json(
        await send('/export', 'POST', {
          schema: 'main',
          table: 'incoming',
          format: 'csv',
          selected: [{ id: '3' }, { id: '6' }],
          order: 'id',
        }),
        202,
      );
      const selected = await finish('export', picked.id);
      assert.equal(Number(selected.summary.rows), 2);
      const completed = await json(
        await send('/query/execute', 'POST', { sessionId: session.id, sql: 'SELECT count(*) FROM incoming' }),
      );
      assert.deepEqual(completed.results[0].rows, [['5']]);
      assert.equal(
        (await send(`/query/${completed.queryId}/results`, 'GET', undefined, false, other)).status,
        404,
      );
      assert.equal((await send('/backups', 'POST')).status, 409);
      await json(await send(`/query-sessions/${session.id}`, 'DELETE'));
      const created = await json(await send('/backups', 'POST'), 201);
      assert.equal(created.verification.checkedTables, 1);
      const verification = await json(await send(`/backups/${created.id}/verify`, 'POST'));
      assert.equal(created.verification.sha256, verification.verification.sha256);
      const restore = await json(
        await send(`/backups/${created.id}/restore`, 'POST', { confirmation: created.id }),
        201,
      );
      assert.notEqual(restore.filename, created.filename);
      assert.equal(restore.verification.sha256, created.verification.sha256);
      assert.deepEqual(
        await readFile(join(config.BACKUP_DIRECTORY, restore.filename)),
        await readFile(join(config.BACKUP_DIRECTORY, created.filename)),
      );
      assert.equal(
        (await send(`/backups/${created.id}`, 'DELETE', { confirmation: created.id })).status,
        409,
      );
      await json(
        await send('/saved-queries', 'POST', {
          name: 'Count incoming',
          sql: 'SELECT count(*) FROM incoming',
          tags: ['import'],
        }),
        201,
      );
      await runtime.stop();
      runtime = await startServer({ ...config, PORT: 0 });
      assert.equal((await send('/auth/session')).status, 401);
      credentials = await login();
      assert.equal((await json(await send('/saved-queries')))[0].name, 'Count incoming');
      assert.equal((await json(await send('/query/history')))[0].sql, 'SELECT count(*) FROM incoming');
    } finally {
      await runtime?.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
