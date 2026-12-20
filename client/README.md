# DuckDB Studio Client

Standalone JavaScript Kysely dialect for a running DuckDB Studio service, using its configured HTTP(S) port and existing admin credentials. It uses Node.js 24 and Kysely 0.29.10-compatible releases.

## Install and connect

Copy `client/duckdb-dialect.js` from the Studio checkout into the `util` folder of your Node.js application.

From the other Node.js application's directory, install Kysely.

```sh
npm install kysely@0.29.10
```

Use the configured `PORT`, `AUTH_USERNAME` and `AUTH_PASSWORD` from the running service. Pass the password through the client application's environment. For a connection module at `config/db.js`, import the utility with the relative path below.

```js
import { Kysely } from 'kysely';
import { DuckDBRemoteDialect } from '../util/duckdb-dialect.js';

const db = new Kysely({
  dialect: new DuckDBRemoteDialect({
    url: 'http://127.0.0.1:9000',
    username: 'root',
    password: process.env.DB_PASSWORD,
  }),
});

const products = await db.selectFrom('products').selectAll().execute();
console.log(products);

// In a one-time script, close after the final query.
await db.destroy();
```

Create one Kysely instance per application and reuse it. `db.destroy()` closes the instance, releases remote connections and signs out its Studio session. In a one-time script, call it in `finally` after your work finishes. In Express or another long-running app, reuse `db` for every request and call `db.destroy()` once during application shutdown. The driver releases individual query connections automatically and acquires isolated connections for queries, transactions, and explicit `db.connection()` blocks. It authenticates independently from the browser. On a later acquisition after a server restart or auth expiry, the driver signs in again. An interrupted SQL operation is never automatically replayed.

## Transactions and streaming

```js
await db.transaction().execute(async (trx) => {
  await trx.insertInto('products').values({ id: 1n, name: 'Pencil' }).execute();
  await trx.updateTable('products').set({ name: 'Pen' }).where('id', '=', 1n).execute();
});

for await (const product of db.selectFrom('products').selectAll().stream(100)) {
  console.log(product);
}
```

Use `.withSchema('schema_name')` when accessing a schema other than the connection's default. The `sql` tag supports DuckDB-specific SQL using a single statement with bound parameters. `db.transaction()` handles transaction scope automatically; use `db.connection().execute()` when a series of operations depends on the same native connection state.

Buffered `.execute()` respects the server's query result row and byte limits, raising an explicit error if exceeded. Use `.stream()` for larger result sets. Each stream frame is byte-bounded, and query deadlines and shared admission limits apply to both modes. Use Kysely's abort signal or stop consuming a stream to request cancellation. The driver and server clean up disconnected leases, with idle expiration as a fallback. Large mutations with `RETURNING` can have committed before a result-delivery or cancellation error occurs. Check the database state before retrying.

## JavaScript values

| DuckDB type | Client value |
| --- | --- |
| SQL NULL, BOOLEAN, smaller integer types, FLOAT and DOUBLE | `null`, `boolean`, `number` (including nonfinite values) |
| BIGINT, UBIGINT, HUGEINT, UHUGEINT, BIGNUM | `bigint` |
| DECIMAL | Exact decimal string |
| DATE, TIME, TIMESTAMP, UUID, ENUM, BIT, JSON and other text representations | Strings preserving DuckDB's representation and precision |
| BLOB | `Buffer` |
| LIST, ARRAY, tuple STRUCT | Arrays |
| Named STRUCT and UNION | Objects (UNION has `tag` and `value`) |
| MAP | `Map` with typed keys and values |
| INTERVAL | Object with months, days, and exact microseconds |
| VARIANT | DuckDB's JSON-compatible representation, with exact large integers and temporal values represented as strings |

Accepted bind parameters include null, booleans, strings, numbers, bigint, JavaScript Date, Buffer/Uint8Array, arrays, plain objects and Map. Use bigint or an exact string for large numeric values, and exact strings for decimal and high-precision temporal values. A bound `Date` represents a UTC instant with millisecond precision. DuckDB infers scalar casts, and the server uses concrete prepared parameter types for nested collections. Provide explicit casts for ambiguous collection parameters, including empty arrays. For advanced nested scalar types that require special native wrappers, use DuckDB constructor expressions with individually bound scalar values. Use JSON text when storing serialized JSON containing bigint or other values JavaScript's JSON serializer does not accept directly.

The dialect supports normal CRUD, DDL, queries, streaming, and transactions. Custom isolation/access-mode options, savepoints, Kysely migration locking, and multiple statements in one compiled query are unsupported. Explicit migrations can be run as SQL within a controlled transaction. A client receives the same privileged SQL access as the configured Studio administrator; use loopback for applications on the same server, or HTTPS for a trusted remote deployment.
