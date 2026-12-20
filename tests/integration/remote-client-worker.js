import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { DuckDBRemoteDialect } from './util/duckdb-dialect.js';

const config = {
  url: process.env.REMOTE_FIXTURE_URL,
  username: 'admin',
  password: process.env.REMOTE_FIXTURE_PASSWORD,
};
const create = (options = {}) => new Kysely({ dialect: new DuckDBRemoteDialect({ ...config, ...options }) });
const db = create();
const other = create();
const invalid = create({ password: 'incorrect disposable password' });

try {
  await assert.rejects(sql`SELECT 1`.execute(invalid), /Invalid username or password/);
  await sql`CREATE TABLE products (
    id BIGINT PRIMARY KEY, name VARCHAR, price DECIMAL(18,3),
    tags BIGINT[], dimensions INTEGER[2], detail STRUCT(a BIGINT, b VARCHAR),
    attributes MAP(INTEGER,VARCHAR), choice UNION(a INTEGER, b VARCHAR),
    payload BLOB, created_at TIMESTAMPTZ
  )`.execute(db);
  const id = 9007199254740999n;
  const name = "O'Reilly'); DROP TABLE products; --";
  const date = new Date('2026-10-01T12:34:56.789Z');
  const inserted = await db
    .insertInto('products')
    .values({
      id,
      name,
      price: '123456789012345.123',
      tags: [1n, null, id],
      dimensions: [42, 3],
      detail: { b: 'x', a: id },
      attributes: new Map([
        [1, 'one'],
        [2, 'two'],
      ]),
      choice: { tag: 'a', value: 7 },
      payload: Buffer.from([0, 39, 92, 255]),
      created_at: date,
    })
    .executeTakeFirstOrThrow();
  assert.equal(inserted.numInsertedOrUpdatedRows, 1n);
  const row = await other.selectFrom('products').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  assert.equal(row.id, id);
  assert.equal(row.name, name);
  assert.equal(row.price, '123456789012345.123');
  assert.deepEqual(row.tags, [1n, null, id]);
  assert.deepEqual(row.dimensions, [42, 3]);
  assert.deepEqual(row.detail, { a: id, b: 'x' });
  assert.deepEqual(
    row.attributes,
    new Map([
      [1, 'one'],
      [2, 'two'],
    ]),
  );
  assert.deepEqual(row.choice, { tag: 'a', value: 7 });
  assert.deepEqual(row.payload, Buffer.from([0, 39, 92, 255]));
  assert.equal(typeof row.created_at, 'string');
  assert.equal(
    (await sql`SELECT epoch_ms(created_at) AS millis FROM products`.execute(db)).rows[0].millis,
    BigInt(date.getTime()),
  );
  const returned = await db
    .updateTable('products')
    .set({ name: 'updated' })
    .where('id', '=', id)
    .returning(['id', 'name'])
    .executeTakeFirstOrThrow();
  assert.deepEqual(returned, { id, name: 'updated' });
  assert.equal(
    (await db.deleteFrom('products').where('id', '=', -1n).executeTakeFirstOrThrow()).numDeletedRows,
    0n,
  );

  await db.transaction().execute(async (trx) => {
    await trx.insertInto('products').values({ id: 42n, name: 'committed' }).execute();
    assert.equal(
      (await trx.selectFrom('products').select('name').where('id', '=', 42n).executeTakeFirst()).name,
      'committed',
    );
    assert.equal(
      await other.selectFrom('products').select('id').where('id', '=', 42n).executeTakeFirst(),
      undefined,
    );
  });
  assert.equal(
    (await other.selectFrom('products').select('name').where('id', '=', 42n).executeTakeFirst()).name,
    'committed',
  );
  await assert.rejects(
    db.transaction().execute(async (trx) => {
      await trx.insertInto('products').values({ id: 43n, name: 'rolled back' }).execute();
      throw new Error('rollback sentinel');
    }),
    /rollback sentinel/,
  );
  assert.equal(
    await other.selectFrom('products').select('id').where('id', '=', 43n).executeTakeFirst(),
    undefined,
  );
  await assert.rejects(
    db.transaction().execute(async (trx) => {
      await trx.insertInto('products').values({ id: 44n }).execute();
      await trx.insertInto('products').values({ id: 42n }).execute();
    }),
    /constraint|duplicate/i,
  );
  assert.equal(
    await db.selectFrom('products').select('id').where('id', '=', 44n).executeTakeFirst(),
    undefined,
  );
  assert.equal(
    (await db.deleteFrom('products').where('id', '=', 42n).executeTakeFirstOrThrow()).numDeletedRows,
    1n,
  );

  const tables = await db.introspection.getTables();
  assert.equal(
    tables.find((table) => table.name === 'products').columns.find((column) => column.name === 'id').dataType,
    'BIGINT',
  );
  const duplicateNames = await sql`SELECT 1 AS n, 2 AS n`.execute(db);
  assert.deepEqual(Object.values(duplicateNames.rows[0]), [1, 2]);
  const big = 10n ** 45n;
  const special = (
    await sql`SELECT ${big}::BIGNUM AS big, ${-0}::DOUBLE AS zero, ${Infinity}::DOUBLE AS infinity, ${Buffer.alloc(0)}::BLOB AS empty`.execute(
      db,
    )
  ).rows[0];
  assert.equal(special.big, big);
  assert.ok(Object.is(special.zero, -0));
  assert.equal(special.infinity, Infinity);
  assert.deepEqual(special.empty, Buffer.alloc(0));
  await assert.rejects(sql.raw('SELECT 1; SELECT 2').execute(db), /exactly one/);
  await assert.rejects(sql`SELECT * FROM range(51)`.execute(db), /row limit/);
  await assert.rejects(sql`SELECT repeat('x', 2000000) AS large`.execute(db), /size limit/);

  const streamed = [];
  for await (const row of db
    .selectFrom(sql`range(20)`.as('r'))
    .select('range')
    .orderBy('range')
    .stream(3))
    streamed.push(row.range);
  assert.deepEqual(
    streamed,
    Array.from({ length: 20 }, (_, i) => BigInt(i)),
  );
  let total = 0;
  for await (const row of db
    .selectFrom(sql`range(20000)`.as('r'))
    .select('range')
    .stream(256)) {
    assert.equal(row.range, BigInt(total++));
  }
  assert.equal(total, 20000);
  for await (const row of db
    .selectFrom(sql`range(1000000)`.as('r'))
    .select('range')
    .stream(3)) {
    assert.equal(row.range, 0n);
    break;
  }
  await assert.rejects(
    sql`SELECT sum(sin(a.range * b.range)) FROM range(1000000) a, range(1000000) b`.execute(db, {
      signal: AbortSignal.timeout(100),
    }),
  );
  assert.equal((await sql`SELECT 42 AS answer`.execute(other)).rows[0].answer, 42);

  const migrations = () => ({
    '001_items': {
      async up(connection) {
        await connection.schema
          .createTable('items')
          .addColumn('id', 'integer', (col) => col.primaryKey())
          .execute();
        await connection.insertInto('items').values({ id: 1 }).execute();
      },
      async down(connection) {
        await connection.schema.dropTable('items').execute();
      },
    },
  });
  const alpha = migrations();
  const beta = migrations();
  const migrator = (client, schema, steps) =>
    new Migrator({
      db: client.withSchema(schema),
      migrationTableSchema: schema,
      provider: {
        async getMigrations() {
          return steps;
        },
      },
    });
  const alphaMigrator = migrator(db, 'app_alpha', alpha);
  const betaMigrator = migrator(other, 'app_beta', beta);
  const assertSuccess = (result) => {
    assert.equal(result.error, undefined, String(result.error));
    assert.ok(result.results.every(({ status }) => status === 'Success'));
    return result;
  };
  assertSuccess(await alphaMigrator.migrateToLatest());
  assertSuccess(await betaMigrator.migrateToLatest());
  for (const schema of ['app_alpha', 'app_beta']) {
    assert.deepEqual(await other.withSchema(schema).selectFrom('items').selectAll().execute(), [{ id: 1 }]);
    assert.deepEqual(
      (await other.withSchema(schema).selectFrom('kysely_migration').select('name').execute()).map(
        ({ name }) => name,
      ),
      ['001_items'],
    );
  }
  assert.deepEqual(assertSuccess(await alphaMigrator.migrateToLatest()).results, []);

  let entered;
  let resume;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const continueMigration = new Promise((resolve) => {
    resume = resolve;
  });
  alpha['002_extra'] = {
    async up(connection) {
      await connection.schema.createTable('extra').addColumn('id', 'integer').execute();
      entered();
      await continueMigration;
    },
    async down(connection) {
      await connection.schema.dropTable('extra').execute();
    },
  };
  beta['002_extra'] = {
    async up(connection) {
      await connection.schema.createTable('extra').addColumn('id', 'integer').execute();
    },
    async down(connection) {
      await connection.schema.dropTable('extra').execute();
    },
  };
  const migrating = alphaMigrator.migrateToLatest();
  try {
    await Promise.race([
      started,
      migrating.then((result) => {
        throw result.error ?? new Error('Migration finished before the read check');
      }),
    ]);
    assert.deepEqual(await other.withSchema('app_alpha').selectFrom('items').selectAll().execute(), [
      { id: 1 },
    ]);
    const competing = await migrator(other, 'app_alpha', alpha).migrateToLatest();
    assert.match(competing.error?.message, /Migrations are already running/);
    assertSuccess(await betaMigrator.migrateToLatest());
  } finally {
    resume();
    assertSuccess(await migrating);
  }
  assert.deepEqual(assertSuccess(await alphaMigrator.migrateToLatest()).results, []);
  assertSuccess(await alphaMigrator.migrateDown());
  await assert.rejects(
    other.withSchema('app_alpha').selectFrom('extra').selectAll().execute(),
    /does not exist/i,
  );
  assert.deepEqual(await other.withSchema('app_beta').selectFrom('extra').selectAll().execute(), []);
  assertSuccess(await alphaMigrator.migrateToLatest());
  alpha['003_failure'] = {
    async up(connection) {
      await connection.schema.createTable('failed_migration').addColumn('id', 'integer').execute();
      throw new Error('migration rollback sentinel');
    },
  };
  assert.match((await alphaMigrator.migrateToLatest()).error?.message, /migration rollback sentinel/);
  await assert.rejects(
    other.withSchema('app_alpha').selectFrom('failed_migration').selectAll().execute(),
    /does not exist/i,
  );
  delete alpha['003_failure'];
  assertSuccess(await alphaMigrator.migrateToLatest());

  const migrationFolder = path.join(import.meta.dirname, 'migrations');
  await fs.mkdir(migrationFolder);
  await fs.writeFile(
    path.join(migrationFolder, '001_create_events.js'),
    `
    export async function up(db) {
      await db.schema.createTable('events').addColumn('id', 'integer', col => col.primaryKey()).execute();
    }
    export async function down(db) {
      await db.schema.dropTable('events').execute();
    }
  `,
  );
  const files = new Migrator({
    db: db.withSchema('app_files'),
    migrationTableSchema: 'app_files',
    provider: new FileMigrationProvider({
      fs,
      path,
      migrationFolder,
      import: (filePath) => import(pathToFileURL(filePath).href),
    }),
  });
  assertSuccess(await files.migrateToLatest());
  assert.deepEqual(await other.withSchema('app_files').selectFrom('events').selectAll().execute(), []);
  assertSuccess(await files.migrateDown());
  await assert.rejects(
    other.withSchema('app_files').selectFrom('events').selectAll().execute(),
    /does not exist/i,
  );
  console.log('Independent Kysely client verified');
} finally {
  await Promise.all([db.destroy(), other.destroy(), invalid.destroy()]);
}
