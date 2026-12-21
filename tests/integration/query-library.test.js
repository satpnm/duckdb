import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import { readConfig } from '../../src/config/env.js';
import { QueryLibrary } from '../../src/services/query-library.js';

test('DuckDB metadata keeps the library and history with user ownership, retention, and mutations', async () => {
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
    library = await QueryLibrary.open(config);
    await assert.rejects(QueryLibrary.open(config), /database ownership lock/i);
    await library.record('admin', 'old', 'SELECT 1', 'completed', 12);
    const saved = { name: 'Old query', folder: 'folder', description: '', tags: ['tag'], sql: 'SELECT 2' };
    const id = await library.save('admin', saved);
    assert.equal((await library.history('admin', '', ''))[0].sql, 'SELECT 1');
    assert.deepEqual((await library.list('admin'))[0].tags, ['tag']);
    assert.deepEqual(await library.list('other'), []);
    const entry = { name: 'Updated query', folder: '', description: '', tags: [], sql: 'SELECT 3' };
    assert.equal(await library.save('other', entry, id), null);
    assert.equal(await library.save('admin', entry, id), id);
    assert.equal((await library.list('admin'))[0].name, 'Updated query');
    assert.equal(await library.remove('other', id), false);
    assert.equal(await library.remove('admin', id), true);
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
    assert.ok((await library.list('admin')).every((query) => query.id !== id));
  } finally {
    await library?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
