import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { DuckDBInstance, StatementType } from '@duckdb/node-api';
test('native statement extraction, nested types and early stream disposal', async () => {
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    const script = await connection.extractStatements(
      "SELECT ';' AS text; /* ; */ SELECT [1, 2]::INTEGER[2] AS a, [NULL]::BIGINT[] AS l;",
    );
    assert.equal(script.count, 2);
    const first = await script.prepare(0);
    try {
      assert.equal(first.statementType, StatementType.SELECT);
      const result = await first.run();
      try {
        assert.deepEqual(await result.getRowsJson(), [[';']]);
      } finally {
        result.closeSync();
      }
    } finally {
      first.destroySync();
    }
    const second = await script.prepare(1);
    try {
      const result = await second.run();
      try {
        assert.equal(result.columnType(0).toString(), 'INTEGER[2]');
        assert.equal(result.columnType(1).toString(), 'BIGINT[]');
        assert.deepEqual(await result.getRowsJson(), [[[1, 2], [null]]]);
      } finally {
        result.closeSync();
      }
    } finally {
      second.destroySync();
    }
    const stream = await connection.stream('SELECT range FROM range(2000000)');
    try {
      const chunk = await stream.fetchChunk();
      assert.ok(chunk && chunk.rowCount > 0 && chunk.rowCount < 2000000);
    } finally {
      stream.closeSync();
    }
    const after = await connection.run('SELECT 42');
    after.closeSync();
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
});
test('interrupting a running native query leaves another connection usable', async () => {
  const instance = await DuckDBInstance.create(':memory:', { threads: '2' });
  const target = await instance.connect();
  const sibling = await instance.connect();
  try {
    const work = target.run('SELECT sum(sin(a.range * b.range)) FROM range(1000000) a, range(1000000) b');
    const interrupted = assert.rejects(work, /interrupt/i);
    await delay(50);
    target.interrupt();
    const check = await sibling.run('SELECT 42');
    try {
      assert.deepEqual(await check.getRowsJson(), [[42]]);
    } finally {
      check.closeSync();
    }
    await interrupted;
  } finally {
    target.closeSync();
    sibling.closeSync();
    instance.closeSync();
  }
});
test('file with spaces reopens after native checkpoint and rolls back unfinished work', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'duckdb-studio-driver-'));
  const path = join(dir, 'driver probe.duckdb');
  const instance = await DuckDBInstance.create(path);
  const connection = await instance.connect();
  try {
    for (const sql of [
      'CREATE TABLE t (i INTEGER)',
      'INSERT INTO t VALUES (1)',
      'CHECKPOINT',
      'BEGIN',
      'INSERT INTO t VALUES (2)',
    ]) {
      (await connection.run(sql)).closeSync();
    }
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
  try {
    const reopened = await DuckDBInstance.create(path, { access_mode: 'READ_ONLY' });
    const reader = await reopened.connect();
    try {
      const result = await reader.run('SELECT * FROM t');
      try {
        assert.deepEqual(await result.getRowsJson(), [[1]]);
      } finally {
        result.closeSync();
      }
      await assert.rejects(reader.run('INSERT INTO t VALUES (3)'), /read.only/i);
    } finally {
      reader.closeSync();
      reopened.closeSync();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
