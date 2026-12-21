# DuckDB Studio architecture

See the [implementation plan](implementation-plan.md) for current status and tested capabilities. Application code uses JavaScript ES modules in `.js` files.

## Application boundaries

```mermaid
flowchart TD
    UI["HTML, Tailwind CSS, Font Awesome, Monaco"]
    API["Express REST and authenticated SSE"]
    Services["Schema, table, query, type, import, export, backup services"]
    DB["DatabaseManager"]
    Kysely["Kysely and compatible DuckDB dialect"]
    Adapter["Native adapter using @duckdb/node-api"]
    Scheduler["Connection, query, transaction and checkpoint coordination"]
    File["Managed DuckDB instance and native WAL"]
    UI --> API --> Services --> DB
    DB --> Scheduler
    DB --> Kysely --> Adapter
    DB --> Adapter --> File
    Scheduler --> Adapter
```

- Put server entry points, configuration, database infrastructure, routes, and services under `src/`. Keep HTTP controllers focused on transport. Put browser modules, styles, and assets under `public/` and test suites under `tests/`.
- Apply environment validation before initialization. Resolve absolute and relative paths, including paths with spaces, and create a missing database only when explicitly enabled. Initialize the native instance, allow native recovery, initialize Kysely, apply verified settings, and pass a health check before accepting requests. Use the brief's environment template when creating `.env.example`.
- Use a single managed instance per application process. Make the manager responsible for native resource ownership, bounded connection allocation, query scheduling, transaction tracking, checkpoint and backup coordination, and shutdown. Confirm the dialect's release and destroy behavior so each resource closes exactly once. Extend or implement the dialect if a community one cannot safely share those connections.
- A writable Studio process holds a native DuckDB write lock on a sibling, empty `.studio-lock.duckdb` file with no application writes or WAL. The operating system releases the lock when the process stops. The guard coordinates Studio processes using the same canonical database path even during offline backups and the reproduced Windows WAL lock edge case. Deployments must still prevent other tools and replicas from opening the managed file for writes.
- Store application metadata such as history and saved queries in a separate `studio-metadata.duckdb` file with its own native ownership guard. Serialize metadata operations and use transactions for group writes. The first upgraded startup imports any legacy `studio.sqlite` metadata read-only and records completion. Bound retention and keep full SQL and sensitive values out of logs by default. Redact sensitive paths, secrets, and production stack traces from responses.

## Sessions and data contracts

- Allocate bounded connections and queues with backpressure and timeouts. Admin SQL sessions are scoped to the authenticated user session and tab. Pin a session connection when it holds transactions, temporary objects, settings, or prepared statements. On expiry or closure, clean up its work and release it only after rollback or appropriate disposal. Interrupt only the target query connection using a verified native capability.
- The standalone [remote Kysely client](../client/README.md) authenticates over the same REST port. Its driver opens an owned query session per acquired connection, shares the existing scheduler and native instance, and binds compiled SQL parameters on the server. Stream results as bounded NDJSON frames with backpressure; buffered requests fail explicitly on configured result limits. Remote catalog changes are published when committed.
- Kysely remote migrations use a schema-scoped lock on the owned query session before the migration transaction begins. The central session manager rejects competing migrations in that schema and releases the lock after the transaction or connection cleanup. Different schemas have independent locks; reads and other database operations use the existing scheduler and DuckDB concurrency model. Migration history remains in Kysely's schema-specific tables.
- Use server-side sessions, password hashes, cookie protections, session rotation, and CSRF protection. Authorize API operations, event streams, query sessions, cached results, and downloads by ownership. External access on the managed database is off unless `DUCKDB_EXTERNAL_ACCESS=true`; DuckDB then limits file access to the import, export, and `DUCKDB_ALLOWED_DIRECTORIES` paths. Keep import/export and backup staging in approved directories and verify extension signatures through DuckDB.
- For generated SQL, bind values, safely quote catalog/schema/object names, and verify permitted statement boundaries for advanced expressions and custom types. Treat raw SQL as privileged administration. Execute extracted statements in order, respect explicit and aborted transaction state, and retain a result section per statement.
- When the table designer's `nextval('id_seq')` preset is used, include the schema-qualified sequence creation in the SQL preview and create the sequence and table in one transaction. Reuse an existing sequence in that schema. A new record can omit a primary key with a database default.
- Push table page filtering and sorting into DuckDB. Prefer deterministic ordering when possible and disclose when rows may shift across pages. Defer expensive exact counts and invalidate affected metadata or counts on changes. Do not infer row identity from display position.
- Return the executed table page statement and its bound parameters with the page so the workspace can render a copyable SQL statement using SQL literals. Execute the original parameterized statement.
- Bound SQL results by row count, bytes, session cache budget, and retention. Fetch by streaming or chunks where verified. Mark truncated results explicitly and never silently replay arbitrary SQL for export. Use native or streaming mechanisms for large imports and exports.
- Use ordered column metadata and row arrays to preserve duplicate column names. Serialize large integers and exact decimals as strings with type metadata. Preserve temporal precision, binary encodings, and nonfinite values deliberately.
- Use recursive type metadata for ARRAY dimensions, LIST elements, STRUCT fields, MAP key/value types, and UNION member tags. Preserve typed MAP keys and distinguish NULL, empty collections, and collections containing NULL. Validate exact fixed ARRAY dimensions and nested values before saving.
- Use consistent success and error envelopes for JSON routes under `/api/v1`. Give SSE and downloads their appropriate streaming formats. Publish session-scoped events and measured progress, and reconnect without duplicate subscriptions.

## Persistence and maintenance

- Use DuckDB's native WAL recovery. Preserve the original database and WAL on startup or recovery failure. Never delete or truncate the WAL manually, bypass native file locks, or substitute an empty database after recovery fails.
- Coordinate standard `CHECKPOINT` with transaction and query state. Coalesce scheduled, manual, post-commit, and maintenance requests. Track committed writes, including explicit transactions from SQL tabs, and defer while unsafe. Use bounded retries for eligible failures. Skip write checkpoint work in read-only mode. Record actual checkpoint outcomes and timing.
- Shutdown in controlled order. Stop admitting requests and queries, pause background work, drain or cancel eligible operations within a timeout, roll back unfinished transactions, perform an eligible final checkpoint, and release Kysely and native resources exactly once.
- Quiesce and checkpoint before a physical backup and close the database where the chosen method requires it. Logical exports are another supported design path to validate. Verify physical copies independently in read-only mode and test logical restores with disposable targets. Preserve the live database during restore and retain the last verified backup when a newer attempt fails.
- Deploy one writable owner per file, including under PM2 fork mode and Docker. Align process and container stop timeouts with the application shutdown budget. Use persistent storage and an unprivileged runtime. Configure HTTPS and unbuffered SSE through the reverse proxy.

See the [original brief](reference/product-brief.md) for full API routes, environment variables, formats, deployment targets, and expected documentation.
