import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { sql } from 'kysely';
import { readConfig } from '../../src/config/env.js';
import { CheckpointManager } from '../../src/database/checkpoint-manager.js';
import { DatabaseManager } from '../../src/database/database-manager.js';
import { QuerySessions } from '../../src/database/query-sessions.js';

async function fixture(t, extra = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return readConfig({
    AUTH_PASSWORD: 'disposable fixture password',
    SESSION_SECRET: 'disposable fixture session secret',
    DUCKDB_PATH: join(directory, 'working file.duckdb'),
    DUCKDB_TEMP_DIRECTORY: join(directory, 'temporary files'),
    DUCKDB_CREATE_IF_MISSING: 'true',
    AUTO_CHECKPOINT_ENABLED: 'false',
    ...extra,
  });
}

test('managed Kysely leases preserve commits, discard a failed transaction, and reopen repeatedly', async (t) => {
  const config = await fixture(t);
  const db = await DatabaseManager.open(config);
  try {
    await db.kysely.schema
      .createTable('numbers')
      .addColumn('id', 'bigint', (col) => col.primaryKey())
      .execute();
    const inserted = await db.kysely
      .insertInto('numbers')
      .values({ id: 9007199254740999n })
      .executeTakeFirstOrThrow();
    assert.equal(inserted.numInsertedOrUpdatedRows, 1n);
    await assert.rejects(
      db.kysely.transaction().execute(async (trx) => {
        await trx.insertInto('numbers').values({ id: 2n }).execute();
        await trx.insertInto('numbers').values({ id: 2n }).execute();
      }),
      /duplicate|constraint/i,
    );
    assert.deepEqual(await db.kysely.selectFrom('numbers').selectAll().execute(), [
      { id: 9007199254740999n },
    ]);
    assert.equal(db.status.active, 0);
    assert.equal(await db.checkpoints.run(), 'completed');
    assert.equal(db.checkpoints.status.pendingWrites, 0);
  } finally {
    await db.close();
  }
  for (let index = 0; index < 3; index++) {
    const reopened = await DatabaseManager.open(config);
    try {
      assert.deepEqual(await reopened.kysely.selectFrom('numbers').selectAll().execute(), [
        { id: 9007199254740999n },
      ]);
    } finally {
      await reopened.close();
    }
  }
});

test('startup preserves an orphaned WAL and respects missing/read-only configuration', async (t) => {
  const config = await fixture(t);
  await assert.rejects(
    DatabaseManager.open({ ...config, DUCKDB_CREATE_IF_MISSING: false }),
    /file is missing/,
  );
  await assert.rejects(DatabaseManager.open({ ...config, DUCKDB_READ_ONLY: true }), /file is missing/);
  const wal = `${config.DUCKDB_PATH}.wal`;
  await writeFile(wal, 'deliberately invalid WAL fixture');
  await assert.rejects(DatabaseManager.open(config), /WAL without its database/);
  assert.equal(await readFile(wal, 'utf8'), 'deliberately invalid WAL fixture');
  await assert.rejects(stat(config.DUCKDB_PATH), { code: 'ENOENT' });
});

test('read-only startup serves existing tables and automatic checkpoints follow committed writes', async (t) => {
  const config = await fixture(t, { AUTO_CHECKPOINT_ENABLED: 'true', CHECKPOINT_WRITE_THRESHOLD: '1' });
  const db = await DatabaseManager.open(config);
  try {
    await db.kysely.schema.createTable('readonly_probe').addColumn('i', 'integer').execute();
    await db.kysely.insertInto('readonly_probe').values({ i: 23 }).execute();
    for (let retry = 0; retry < 30 && db.checkpoints.status.pendingWrites > 0; retry++) await delay(10);
    assert.ok(db.checkpoints.status.successes > 0);
    assert.equal(db.checkpoints.status.pendingWrites, 0);
  } finally {
    await db.close();
  }
  const reader = await DatabaseManager.open({ ...config, DUCKDB_READ_ONLY: true });
  try {
    assert.deepEqual(await reader.kysely.selectFrom('readonly_probe').selectAll().execute(), [{ i: 23 }]);
    await assert.rejects(
      reader.kysely.insertInto('readonly_probe').values({ i: 24 }).execute(),
      /read.only/i,
    );
    assert.equal(await reader.checkpoints.run(), 'disabled');
  } finally {
    await reader.close();
  }
  await assert.rejects(
    DatabaseManager.open({ ...config, DUCKDB_PATH: config.DUCKDB_TEMP_DIRECTORY }),
    /regular file/,
  );
});

test(
  'ownership lock is respected and forced termination recovers only committed writes',
  { timeout: 15000 },
  async (t) => {
    const config = await fixture(t);
    const childCode = `
    import { DuckDBInstance } from '@duckdb/node-api';
    import { acquireFileOwnership } from './src/database/file-ownership.js';
    const release = await acquireFileOwnership(process.argv[1]);
    const db = await DuckDBInstance.create(process.argv[1], { wal_autocheckpoint_entries: '0' });
    const con = await db.connect();
    for (const stmt of ['CREATE TABLE recovery (i INTEGER)', 'CHECKPOINT', 'INSERT INTO recovery VALUES (7)',
      'BEGIN TRANSACTION', 'INSERT INTO recovery VALUES (8)']) {
      (await con.run(stmt)).closeSync();
    }
    process.stdout.write('ready\\n');
    setInterval(() => { void release; }, 1000);
  `;
    const child = spawn(process.execPath, ['--input-type=module', '--eval', childCode, config.DUCKDB_PATH], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const exited = once(child, 'exit');
    try {
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk) => {
        stderr += chunk;
      });
      const ready = await Promise.race([
        once(child.stdout, 'data').then(([buffer]) => buffer.toString()),
        exited.then(() => stderr),
      ]);
      assert.match(ready, /ready/);
      const walPath = `${config.DUCKDB_PATH}.wal`;
      const bytes = (await stat(walPath)).size;
      assert.ok(bytes > 0);
      await assert.rejects(DatabaseManager.open(config), /database ownership lock/i);
      assert.equal((await stat(walPath)).size, bytes);
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
    const reopened = await DatabaseManager.open(config);
    try {
      assert.deepEqual(await reopened.kysely.selectFrom('recovery').selectAll().execute(), [{ i: 7 }]);
    } finally {
      await reopened.close();
    }
  },
);

test('isolated tabs track committed writes, serialize exact results, and defer checkpoints during transactions', async (t) => {
  const config = await fixture(t, { MAX_QUERY_RESULT_ROWS: '2' });
  const db = await DatabaseManager.open(config);
  const sessions = new QuerySessions(db);
  try {
    const alpha = await sessions.create('user');
    const beta = await sessions.create('user');
    assert.throws(() => sessions.get('different-user', alpha.id), { status: 404 });
    const seed = await sessions.run(
      'user',
      alpha.id,
      'CREATE TABLE t (i BIGINT); CREATE TEMP TABLE private_tab (i INT);',
    );
    assert.equal(seed.status, 'completed');
    const isolated = await sessions.run('user', beta.id, 'SELECT * FROM private_tab');
    assert.equal(isolated.status, 'failed');
    const began = await sessions.run(
      'user',
      alpha.id,
      '/* ; */ BEGIN; INSERT INTO t VALUES (9007199254740999);',
    );
    assert.equal(began.transaction, 'active');
    assert.equal(began.status, 'completed');
    const observed = await sessions.run('user', beta.id, 'SELECT count(*) AS n FROM t');
    assert.deepEqual(observed.results[0].rows, [['0']]);
    assert.equal(await db.checkpoints.run(), 'deferred');
    const committed = await sessions.run('user', alpha.id, 'COMMIT; SELECT i, i FROM t');
    assert.equal(committed.transaction, 'idle');
    assert.deepEqual(committed.results[1].rows, [['9007199254740999', '9007199254740999']]);
    assert.deepEqual(
      committed.results[1].columns.map((column) => column.name),
      ['i', 'i'],
    );
    assert.equal(await db.checkpoints.run(), 'completed');
    const truncated = await sessions.run('user', beta.id, 'SELECT range FROM range(1000); SELECT 42');
    assert.equal(truncated.results[0].rows.length, 2);
    assert.equal(truncated.results[0].truncated, true);
    assert.deepEqual(truncated.results[1].rows, [[42]]);
    const rolledBack = await sessions.run(
      'user',
      beta.id,
      'INSERT INTO t VALUES (1); SELECT missing_column FROM t',
      { atomic: true },
    );
    assert.equal(rolledBack.status, 'failed');
    assert.deepEqual(await db.kysely.selectFrom('t').selectAll().execute(), [{ i: 9007199254740999n }]);
    await sessions.run('user', beta.id, 'BEGIN; INSERT INTO t VALUES (2)');
    await sessions.closeOwner('user');
    assert.deepEqual(await db.kysely.selectFrom('t').selectAll().execute(), [{ i: 9007199254740999n }]);
    assert.equal(db.status.openTransactions, 0);
    assert.equal(db.status.sessions, 0);
  } finally {
    await db.close();
  }
});

test(
  'bounded scheduling defers checkpoints and shutdown interrupts running queries',
  { timeout: 9000 },
  async (t) => {
    const config = await fixture(t, {
      MAX_CONCURRENT_QUERIES: '1',
      MAX_QUEUED_QUERIES: '0',
      SHUTDOWN_TIMEOUT_SECONDS: '2',
    });
    let signalStarted;
    const started = new Promise((resolve) => {
      signalStarted = resolve;
    });
    const db = await DatabaseManager.open(config);
    const sessions = new QuerySessions(db, (_owner, event) => {
      if (event === 'query.started') signalStarted();
    });
    try {
      const session = await sessions.create('user');
      const running = sessions.run(
        'user',
        session.id,
        'SELECT sum(sin(a.range * b.range)) FROM range(1000000) a, range(1000000) b',
      );
      const outcome = running.then(
        (result) => result,
        (error) => error,
      );
      await started;
      assert.equal(await db.checkpoints.run(), 'deferred');
      await assert.rejects(sql`SELECT 42`.execute(db.kysely), { code: 'QUEUE_FULL' });
      await db.close();
      const result = await outcome;
      assert.match(result.results?.[0]?.error ?? result.message, /interrupt/i);
      assert.equal(db.status.active, 0);
    } finally {
      await db.close();
    }
  },
);

test('checkpoint retry is bounded and updates measured status', async () => {
  let calls = 0;
  const checkpoint = new CheckpointManager(
    {
      DUCKDB_READ_ONLY: false,
      CHECKPOINT_MAX_RETRIES: 1,
      CHECKPOINT_RETRY_DELAY_SECONDS: 0.015,
    },
    async () => {
      calls++;
      if (calls === 1) throw new Error('checkpoint fixture error');
      return true;
    },
    () => {},
  );
  try {
    await assert.rejects(checkpoint.run(), /fixture error/);
    for (let retry = 0; retry < 20 && checkpoint.status.state !== 'completed'; retry++) await delay(10);
    assert.equal(calls, 2);
    assert.equal(checkpoint.status.failures, 1);
    assert.equal(checkpoint.status.successes, 1);
    assert.ok(checkpoint.status.lastSuccess);
  } finally {
    checkpoint.stop();
  }
});
