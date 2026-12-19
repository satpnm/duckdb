import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sql } from 'kysely';
import { readConfig } from '../../src/config/env.js';
import { DatabaseManager } from '../../src/database/database-manager.js';
import { Catalog } from '../../src/services/catalog.js';
import { TableBrowser } from '../../src/services/table-browser.js';
import { sqlWithParameters } from '../../public/js/sql-statements.js';

test('catalog and table browser preserve quoted identities, typed values, page bounds and expression boundaries', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-browse-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({
    AUTH_PASSWORD: 'disposable fixture password',
    DUCKDB_PATH: join(directory, 'catalog.duckdb'),
    DUCKDB_TEMP_DIRECTORY: join(directory, 'temp'),
    DUCKDB_CREATE_IF_MISSING: 'true',
    AUTO_CHECKPOINT_ENABLED: 'false',
  });
  const db = await DatabaseManager.open(config);
  try {
    const catalog = new Catalog(db);
    const browser = new TableBrowser(db);
    await catalog.createSchema('sales data');
    await sql`CREATE TABLE "sales data"."daily ""log""" (
      id BIGINT PRIMARY KEY, price DECIMAL(22, 2), categories VARCHAR[], dimensions INTEGER[2])`.execute(
      db.kysely,
    );
    await sql`INSERT INTO "sales data"."daily ""log""" VALUES
      (1, 100.12, ['one'], [10, 11]), (2, 200.31, NULL, [20, 21]), (3, 300.00, [], [30, 31]),
      (9007199254740999, 9007199254740999.95, [NULL], [40, 41])`.execute(db.kysely);
    assert.ok((await catalog.schemas()).some(({ name }) => name === 'sales data'));
    assert.ok(
      (await catalog.schemas()).some(({ name, internal }) => name === 'information_schema' && internal),
    );
    assert.ok(
      (await catalog.objects('information_schema')).some(
        ({ name, kind }) => name === 'columns' && kind === 'view',
      ),
    );
    assert.deepEqual(await catalog.objects('sales data'), [{ kind: 'table', name: 'daily "log"' }]);
    const object = await browser.metadata('sales data', 'daily "log"');
    assert.deepEqual(object.primaryKey, ['id']);
    assert.equal(object.columns[3].type, 'INTEGER[2]');
    const bounded = await browser.page('sales data', 'daily "log"', {
      limit: 2,
      offset: 0,
      where: 'id >= 2',
      order: 'id DESC',
    });
    assert.equal(bounded.hasNext, true);
    assert.match(bounded.query.sql, /SELECT \* FROM "sales data"\."daily ""log"""/);
    assert.match(bounded.query.sql, /ORDER BY id DESC/);
    assert.deepEqual(bounded.query.parameters, [3, 0]);
    assert.deepEqual(bounded.rows, [
      ['9007199254740999', '9007199254740999.95', [null], [40, 41]],
      ['3', '300.00', [], [30, 31]],
    ]);
    assert.deepEqual(await browser.count('sales data', 'daily "log"', 'id >= 2'), { count: '3' });
    const tail = await browser.page('sales data', 'daily "log"', {
      limit: 2,
      offset: 2,
      where: 'id >= 2',
      order: 'id DESC',
    });
    assert.deepEqual(tail.rows, [['2', '200.31', null, [20, 21]]]);
    assert.equal(tail.hasNext, false);
    const filter = {
      join: 'AND',
      children: [
        { column: 'id', operator: 'greater', value: '1' },
        {
          join: 'OR',
          children: [
            { column: 'id', operator: 'equal', value: '2' },
            { column: 'id', operator: 'equal', value: '9007199254740999' },
          ],
        },
      ],
    };
    const visual = await browser.page('sales data', 'daily "log"', {
      limit: 2,
      offset: 0,
      where: 'id >= 2',
      order: 'id DESC',
      filter,
    });
    assert.deepEqual(
      visual.rows.map((row) => row[0]),
      ['9007199254740999', '2'],
    );
    assert.deepEqual(visual.query.parameters, ['1', '2', '9007199254740999', 3, 0]);
    await db.withConnection(async (connection) => {
      const copied = await connection.run(sqlWithParameters(visual.query.sql, visual.query.parameters));
      try {
        assert.deepEqual(
          (await copied.getRowsJson()).map((row) => row[0]),
          visual.rows.map((row) => row[0]),
        );
      } finally {
        copied.closeSync();
      }
    });
    assert.deepEqual(await browser.count('sales data', 'daily "log"', '', undefined, filter), { count: '2' });
    for (const where of [
      'TRUE); DROP TABLE "sales data"."daily ""log"""; SELECT (TRUE',
      'TRUE) LIMIT 1 --',
    ]) {
      await assert.rejects(
        browser.page('sales data', 'daily "log"', { limit: 2, offset: 0, where, order: '' }),
        { status: 400 },
      );
    }
    await assert.rejects(
      browser.page('sales data', 'daily "log"', { limit: 2, offset: 0, where: '', order: 'id LIMIT 1' }),
      { status: 400 },
    );
    assert.deepEqual(await browser.count('sales data', 'daily "log"', ''), { count: '4' });
  } finally {
    await db.close();
  }
});
