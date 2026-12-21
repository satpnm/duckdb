import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sql } from 'kysely';
import { readConfig } from '../../src/config/env.js';
import { DatabaseManager } from '../../src/database/database-manager.js';
import { QuerySessions } from '../../src/database/query-sessions.js';

async function fixture(t, settings) {
  const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-access-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({
    AUTH_PASSWORD: 'disposable fixture password',
    DUCKDB_PATH: join(directory, 'db', 'access.duckdb'),
    DUCKDB_TEMP_DIRECTORY: join(directory, 'temp'),
    DUCKDB_CREATE_IF_MISSING: 'true',
    APP_METADATA_DIRECTORY: join(directory, 'storage'),
    IMPORT_DIRECTORY: join(directory, 'imports'),
    EXPORT_DIRECTORY: join(directory, 'exports'),
    BACKUP_DIRECTORY: join(directory, 'backups'),
    LOG_DIRECTORY: join(directory, 'logs'),
    AUTO_CHECKPOINT_ENABLED: 'false',
    ...settings(directory),
  });
  return { directory, config };
}

async function open(t, config) {
  const database = await DatabaseManager.open(config);
  t.after(() => database.close(false));
  return database;
}

test('allowed directories are readable and writable, and nothing beside them is', async (t) => {
  const { directory, config } = await fixture(t, (root) => ({
    DUCKDB_ALLOWED_DIRECTORIES: `${join(root, 'first')}, ${join(root, 'second')}`,
  }));
  const database = await open(t, config);
  for (const name of ['first', 'second']) {
    const file = join(directory, name, 'data.csv');
    await writeFile(file, 'id\n7\n');
    const { rows } = await sql`SELECT id::INTEGER AS id FROM read_csv(${file})`.execute(database.kysely);
    assert.deepEqual(rows, [{ id: 7 }]);
  }
  await writeFile(join(directory, 'secret.txt'), 'secret');
  for (const path of [join(directory, 'secret.txt'), `${join(directory, 'first')}/../secret.txt`]) {
    await assert.rejects(sql`SELECT * FROM read_text(${path})`.execute(database.kysely), /Permission/);
  }
});

test('external access can be turned back on', async (t) => {
  const { directory, config } = await fixture(t, () => ({ DUCKDB_EXTERNAL_ACCESS: 'true' }));
  const database = await open(t, config);
  const file = join(directory, 'outside.txt');
  await writeFile(file, 'visible');
  const { rows } = await sql`SELECT content FROM read_text(${file})`.execute(database.kysely);
  assert.deepEqual(rows, [{ content: 'visible' }]);
});

test('an allowed directory cannot expose the application or database paths', async (t) => {
  for (const unsafe of [(root) => root, (root) => join(root, 'db'), () => '.', () => 'src']) {
    const { config } = await fixture(t, (root) => ({ DUCKDB_ALLOWED_DIRECTORIES: unsafe(root) }));
    await assert.rejects(DatabaseManager.open(config), /overlaps/);
  }
});

test('a failed commit returns the session to idle and keeps the commit error', async (t) => {
  const { config } = await fixture(t, () => ({}));
  const database = await open(t, config);
  const sessions = new QuerySessions(database);
  await sql`CREATE TABLE items (id INTEGER PRIMARY KEY)`.execute(database.kysely);
  const first = (await sessions.create('owner')).id;
  const second = (await sessions.create('owner')).id;
  const run = (id, text, options) => sessions.run('owner', id, text, options);
  const remote = (id, text) =>
    sessions.runRemote('owner', id, text, [], { stream: false, write: async () => {} });

  // Manual commit from a SQL tab.
  await run(first, 'BEGIN');
  await run(first, 'INSERT INTO items VALUES (1)');
  await run(second, 'INSERT INTO items VALUES (1)');
  const manual = await run(first, 'COMMIT');
  assert.match(manual.results[0].error, /constraint/i);
  assert.equal(manual.transaction, 'idle');
  assert.equal(database.status.openTransactions, 0);

  // Remote commit, followed by the rollback that Kysely sends.
  await remote(first, 'BEGIN TRANSACTION');
  await remote(first, 'INSERT INTO items VALUES (2)');
  await remote(second, 'INSERT INTO items VALUES (2)');
  await assert.rejects(remote(first, 'COMMIT'), /constraint/i);
  assert.equal((await remote(first, 'ROLLBACK')).transaction, 'idle');
  assert.equal(database.status.openTransactions, 0);

  // Another failure inside a transaction still needs an explicit rollback.
  await run(first, 'BEGIN');
  assert.equal((await run(first, 'INSERT INTO items VALUES (1)')).transaction, 'needsRollback');
  assert.equal((await run(first, 'ROLLBACK')).transaction, 'idle');
});

test('a failed commit in an atomic run is reported and leaves no transaction open', async (t) => {
  const { config } = await fixture(t, () => ({}));
  const database = await open(t, config);
  const sessions = new QuerySessions(database);
  await sql`CREATE TABLE items (id INTEGER PRIMARY KEY)`.execute(database.kysely);
  const first = (await sessions.create('owner')).id;
  const [connection] = database.sessionConnections;
  const run = connection.run.bind(connection);
  // Another connection takes the same key just before the atomic run commits.
  connection.run = async (text, ...rest) => {
    if (text === 'COMMIT') await sql`INSERT INTO items VALUES (1)`.execute(database.kysely);
    return run(text, ...rest);
  };
  const result = await sessions.run('owner', first, 'INSERT INTO items VALUES (1)', { atomic: true });
  assert.equal(result.status, 'failed');
  assert.match(result.results.at(-1).error, /constraint/i);
  assert.equal(result.transaction, 'idle');
  assert.equal(database.status.openTransactions, 0);
});
