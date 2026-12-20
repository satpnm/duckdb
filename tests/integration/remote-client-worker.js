import assert from 'node:assert/strict';
import { Kysely, sql } from 'kysely';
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
  await assert.rejects(sql`SELECT * FROM range(20)`.execute(db), /row limit/);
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
  console.log('Independent Kysely client verified');
} finally {
  await Promise.all([db.destroy(), other.destroy(), invalid.destroy()]);
}
