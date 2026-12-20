# Remote DuckDB Service and Kysely Client

## Objective

Run one DuckDB Studio process on the configured `HOST` and `PORT` and allow other Node.js applications to execute Kysely queries against the same live database over HTTP. Only Studio opens the managed database file. The Studio UI and remote client operations share the central `DatabaseManager`.

```mermaid
flowchart LR
    App[Node.js application] --> Kysely[Kysely remote dialect]
    Kysely -->|Authenticated HTTP| API[Studio REST API]
    UI[Studio web UI] --> API
    API --> Sessions[Managed query sessions]
    Sessions --> Manager[DatabaseManager]
    Manager --> Native[@duckdb/node-api]
    Native --> File[(DuckDB database)]
```

## Connection contract

- Keep the existing `.env` `HOST`, `PORT`, `AUTH_USERNAME`, and `AUTH_PASSWORD`. The client authenticates with those credentials using its own server-side cookie session and CSRF token. Keep both tokens in client memory and sign out on client destruction. Use HTTPS if the client connects over an untrusted network.
- Provide a standalone JavaScript ES module `client/duckdb-dialect.js` with Kysely as its only dependency. Expose `DuckDBRemoteDialect({ url, username, password })`. Other Node.js apps can copy the single file into their utility directory and import it directly.
- Acquire an owned server query session when Kysely acquires a connection. Release the server session when that lease ends. Keep the same server session throughout an explicit Kysely transaction or `db.connection()` callback. Concurrent leases use separate native connections admitted by the shared scheduler.
- Allow authentication renewal before acquiring a new session after expiry. Never automatically replay an SQL statement when execution may already have occurred. Release or expire abandoned sessions and roll back outstanding transactions.

## Execution contract

- The authenticated API accepts a single compiled SQL statement and a separate typed parameter array. Verify statement counts using DuckDB's native extractor and bind parameters through its prepared statement API. Return database errors to clients with an explicit error status.
- Preserve exact integers and decimal, temporal, binary, and nested values through the wire format. Document the JavaScript representations and demonstrate supported parameter types. Use ordered column metadata plus row arrays on the wire, and deduplicate duplicate column names for Kysely row objects.
- Support queries, inserts, updates, deletes, returning clauses, DDL and DuckDB-specific SQL through Kysely's raw SQL tag. Support begin, commit and rollback. Report affected row counts as `bigint` in Kysely query results. Support the Kysely Migrator with a server-owned schema-scoped lock acquired before its migration transaction begins. Release the lock after the migration or session teardown. Reject unsupported transaction options and invoking the remote Migrator inside an existing transaction explicitly.
- Reuse the existing managed query session lifecycle for concurrency limits, query deadlines, cancellation, transaction state, idle expiry, auth teardown, checkpoint tracking, and graceful shutdown. Use bound and streamed native execution, and close prepared statements and results on every path. Coordinate checkpoints and backups through the database manager.
- Provide bounded buffered execution with an explicit error if the result exceeds configured limits. Support streamed results through Kysely's stream API with bounded frames and backpressure. Cancel work when the HTTP consumer disconnects. Never send a silently truncated result as a successful query.
- Respect the existing authentication and CSRF requirements, database read-only mode, and API request limits. Remote clients receive admin equivalent SQL access and use the same configured credentials as Studio. Do not log credentials, parameter values, or remote SQL by default.

## Verification and rollout

1. Verify the installed native driver and Kysely versions. Quack was tested with DuckDB v2.0.1 in disposable instances, but both connected and attached remote modes failed on bound Kysely insert parameters. The authenticated HTTP dialect will retain native parameter binding on the server.
2. Add server transport, a standalone client utility, and deployment instructions. Keep the current UI and existing API compatible.
3. Test with a separate Node.js process against a temporary Studio server: authentication, bound CRUD, exact BIGINT and decimal, nested values, streaming, concurrent leases, transaction visibility/rollback, query errors, cancellation, result bounds, connection teardown, and data persistence after restart. Test invalid credentials and session ownership.
4. Run repository lint, automated tests and browser workflows. Record the evidence and limitations in the implementation plan and verification notes. Commit and push the completed implementation.

## Usage target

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

try {
  const rows = await db.selectFrom('products').selectAll().execute();
  console.log(rows);
} finally {
  await db.destroy();
}
```

The [standalone client utility](../client/duckdb-dialect.js) implements this contract. See the [client reference](../client/README.md) for installation, transactions, streaming and data type examples and [verification](verification.md) for the independent application results.
