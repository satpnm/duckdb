import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { DuckDBInstance } from '@duckdb/node-api';
import { readConfig } from '../../src/config/env.js';
import { QueryLibrary } from '../../src/services/query-library.js';

test('DuckDB metadata preserves the legacy library, user ownership, retention, and mutations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-library-'));
  const config = readConfig({
    AUTH_PASSWORD: 'disposable fixture password',
    DUCKDB_PATH: join(directory, 'database.duckdb'),
    APP_METADATA_DIRECTORY: join(directory, 'metadata'),
    QUERY_HISTORY_LIMIT: '2',
  });
  let library;
  try {
    const managed = await DuckDBInstance.create(config.DUCKDB_PATH);
    managed.closeSync();
    await mkdir(config.APP_METADATA_DIRECTORY);
    const legacy = new DatabaseSync(join(config.APP_METADATA_DIRECTORY, 'studio.sqlite'));
    try {
      legacy.exec(`
        CREATE TABLE query_history (id TEXT PRIMARY KEY, username TEXT NOT NULL, sql_text TEXT NOT NULL,
          status TEXT NOT NULL, duration_ms INTEGER NOT NULL, executed_at INTEGER NOT NULL);
        CREATE TABLE saved_query (id TEXT PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL, folder TEXT NOT NULL,
          description TEXT NOT NULL, tags_json TEXT NOT NULL, sql_text TEXT NOT NULL, created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL);
      `);
      legacy
        .prepare('INSERT INTO query_history VALUES (?, ?, ?, ?, ?, ?)')
        .run('old', 'admin', 'SELECT 1', 'completed', 12, Date.now() - 5000);
      legacy
        .prepare('INSERT INTO saved_query VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('legacy', 'admin', 'Old query', 'folder', '', '["tag"]', 'SELECT 2', Date.now(), Date.now());
    } finally {
      legacy.close();
    }

    library = await QueryLibrary.open(config);
    await assert.rejects(QueryLibrary.open(config), /database ownership lock/i);
    assert.equal((await library.history('admin', '', ''))[0].sql, 'SELECT 1');
    assert.deepEqual((await library.list('admin'))[0].tags, ['tag']);
    assert.deepEqual(await library.list('other'), []);
    const entry = { name: 'Updated query', folder: '', description: '', tags: [], sql: 'SELECT 3' };
    assert.equal(await library.save('other', entry, 'legacy'), null);
    assert.equal(await library.save('admin', entry, 'legacy'), 'legacy');
    assert.equal((await library.list('admin'))[0].name, 'Updated query');
    assert.equal(await library.remove('other', 'legacy'), false);
    assert.equal(await library.remove('admin', 'legacy'), true);
    const ids = await library.import('admin', [entry, { ...entry, name: 'Second query' }]);
    assert.equal(ids.length, 2);
    await assert.rejects(library.import('admin', [entry, { ...entry, name: null }]));
    assert.equal((await library.list('admin')).length, 2);
    assert.equal((await library.list('admin', 'second')).length, 1);
    await Promise.all([
      library.record('admin', 'new1', 'SELECT 3', 'completed', 1),
      library.record('admin', 'new2', 'SELECT 4', 'failed', 2),
    ]);
    assert.equal((await library.history('admin', '', '')).length, 2);
    assert.equal((await library.history('admin', 'SELECT 4', 'failed'))[0].durationMs, 2);
    await library.clearHistory('admin');
    await library.close();
    library = await QueryLibrary.open(config);
    assert.deepEqual(await library.history('admin', '', ''), []);
    assert.equal((await library.list('admin')).length, 2);
    assert.ok((await library.list('admin')).every(({ id }) => id !== 'legacy'));
  } finally {
    await library?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
