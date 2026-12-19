import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readConfig } from '../../src/config/env.js';
import { DatabaseManager } from '../../src/database/database-manager.js';
import { createTableDefinition, createTableSql, designType } from '../../src/services/type-designer.js';
import { editRecords } from '../../src/services/records.js';
import { TableBrowser } from '../../src/services/table-browser.js';

const scalar = (name) => ({ kind: 'scalar', name });
const column = (name, type) => ({ name, type });

test('design and edit nested values through exact, safely keyed transactional mutations', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-designer-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({
    AUTH_PASSWORD: 'disposable fixture password',
    DUCKDB_PATH: join(directory, 'designer.duckdb'),
    DUCKDB_TEMP_DIRECTORY: join(directory, 'temp'),
    DUCKDB_CREATE_IF_MISSING: 'true',
    AUTO_CHECKPOINT_ENABLED: 'false',
  });
  const db = await DatabaseManager.open(config);
  try {
    const fixed = { kind: 'array', length: 2, valueType: scalar('INTEGER') };
    const definition = {
      name: 'nested',
      primaryKey: ['id'],
      columns: [
        column('id', scalar('BIGINT')),
        column('price', { kind: 'decimal', width: 25, scale: 2 }),
        column('matrix', { kind: 'array', length: 2, valueType: fixed }),
        column('tags', { kind: 'list', valueType: scalar('VARCHAR') }),
        column('label', { kind: 'enum', values: ['ready', "isn't ready"] }),
        column('record', {
          kind: 'struct',
          fields: [
            column('preferences', { kind: 'map', keyType: scalar('BIGINT'), valueType: scalar('VARCHAR') }),
            column('choice', {
              kind: 'union',
              fields: [column('number', scalar('BIGINT')), column('text', scalar('VARCHAR'))],
            }),
          ],
        }),
        column('custom', { kind: 'custom', expression: 'BIGINT[]' }),
      ],
    };
    await db.withConnection(async (connection) => {
      await assert.rejects(
        designType(connection, {
          kind: 'custom',
          expression: 'INT); CREATE TABLE oops(x INT); SELECT (NULL',
        }),
      );
      const statement = await createTableSql(connection, 'main', definition);
      assert.match(statement, /INTEGER\[2\]\[2\]/);
      (await connection.run(statement)).closeSync();
    });
    await db.withConnection(async (connection) => {
      const execute = async (sql) => {
        const result = await connection.run(sql);
        try {
          return await result.getRowsJson();
        } finally {
          result.closeSync();
        }
      };
      const autoId = {
        name: 'first',
        ensureIdSequence: true,
        primaryKey: ['id'],
        columns: [
          { name: 'id', type: scalar('BIGINT'), nullable: false, defaultExpression: "nextval('id_seq')" },
        ],
      };
      await execute('CREATE SCHEMA "with spaces"');
      await execute('CREATE SCHEMA failed');
      await execute('CREATE TABLE failed.first (id BIGINT)');
      await execute('CREATE SEQUENCE main.id_seq START 100');
      const preview = await createTableDefinition(connection, 'with spaces', autoId, true);
      assert.match(preview, /CREATE SEQUENCE IF NOT EXISTS "with spaces"\."id_seq" START 1/);
      const sequences = (schema) =>
        execute(
          `SELECT sequence_name FROM duckdb_sequences() WHERE schema_name = '${schema}' AND sequence_name = 'id_seq'`,
        );
      assert.deepEqual(await sequences('with spaces'), []);
      await createTableDefinition(connection, 'with spaces', autoId);
      await execute('INSERT INTO "with spaces".first DEFAULT VALUES');
      await createTableDefinition(connection, 'with spaces', { ...autoId, name: 'second' });
      await execute('INSERT INTO "with spaces".second DEFAULT VALUES');
      assert.deepEqual(await execute('SELECT id FROM "with spaces".first'), [['1']]);
      assert.deepEqual(await execute('SELECT id FROM "with spaces".second'), [['2']]);
      assert.deepEqual(await execute("SELECT nextval('main.id_seq')"), [['100']]);
      await assert.rejects(createTableDefinition(connection, 'failed', autoId));
      assert.deepEqual(await sequences('failed'), []);
      await createTableDefinition(connection, 'failed', { ...autoId, ifNotExists: true });
      assert.deepEqual(await sequences('failed'), []);
    });
    const id = '9223372036854775806';
    const values = {
      id,
      price: '9007199254740999.82',
      matrix: [
        [1, 2],
        [3, 4],
      ],
      tags: [],
      label: "isn't ready",
      record: {
        preferences: [{ key: '9007199254740999', value: 'large' }],
        choice: { tag: 'number', value: '9007199254740999' },
      },
      custom: [null, '9007199254740999'],
    };
    const browser = new TableBrowser(db);
    const page = () => browser.page('main', 'nested', { where: '', order: '', limit: 100, offset: 0 });
    await assert.rejects(
      editRecords(db, 'main', 'nested', [{ operation: 'insert', values: { ...values, matrix: [[1]] } }]),
      /exactly 2/,
    );
    await assert.rejects(
      editRecords(db, 'main', 'nested', [
        { operation: 'insert', values },
        {
          operation: 'insert',
          values: {
            ...values,
            record: {
              ...values.record,
              preferences: [
                { key: '1', value: 'one' },
                { key: '1', value: 'duplicate' },
              ],
            },
          },
        },
      ]),
      /duplicate|unique/i,
    );
    assert.deepEqual((await page()).rows, []);
    assert.deepEqual(await editRecords(db, 'main', 'nested', [{ operation: 'insert', values }]), {
      affectedRows: 1,
    });
    const [old] = (await page()).rows;
    assert.deepEqual(old, Object.values(values));
    await editRecords(db, 'main', 'nested', [
      { operation: 'update', original: { id, tags: [] }, values: { tags: [null] } },
    ]);
    await assert.rejects(
      editRecords(db, 'main', 'nested', [
        { operation: 'update', original: { id, tags: [] }, values: { tags: null } },
      ]),
      { status: 409 },
    );
    assert.deepEqual((await page()).rows[0][3], [null]);
    await editRecords(db, 'main', 'nested', [
      { operation: 'update', original: { id, tags: [null] }, values: { tags: null } },
    ]);
    assert.equal((await page()).rows[0][3], null);
    await editRecords(db, 'main', 'nested', [{ operation: 'delete', original: { id } }]);
    assert.deepEqual((await page()).rows, []);
  } finally {
    await db.close();
  }
});
