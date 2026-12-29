# DuckDB Studio implementation plan

Update the table as work proceeds. Use Pending, In progress, Completed, Blocked, or Unsupported and link evidence when claiming completion or a limitation.

| Phase | Status | Deliverables and exit checks |
| --- | --- | --- |
| 1. Foundation | Completed | JavaScript setup, validated environment, auth and SSE, native DuckDB with managed Kysely leases, bounded scheduling, isolated SQL sessions, coordinated checkpoints, and graceful shutdown. See the verification below. |
| 2. UI foundation | Completed | Login, workspace shell, theme system, resizable explorer, schema workflows, tab management, and status bar. Browser automation was later removed; earlier browser verification is recorded in the verification notes. |
| 3. Browsing | Completed | Live catalog structure and DDL, server pages, raw and visual filters, sorting, and typed value inspection. Server pagination bounds result pages, and the benchmark exercises large datasets. |
| 4. Design and editing | Completed | Create and alter workflows, recursive types, nested value editors, and transactional record operations. Integration tests exercise exact numbers, fixed dimensions, nested NULLs, conflict checks, and rollback. |
| 5. SQL development | Completed | Monaco, metadata completion, statement extraction, bounded results, transaction controls, native cancellation, execution plans, and persistent query library. Reliability and integration tests cover the server-side flows; browser automation is no longer configured. |
| 6. Operations | Completed | File import, rejection reports, filtered and selected export, physical backup, checksum verification, restore staging, and administration tools. Integration tests cover session-scoped transfers and native external access. |
| 7. Production hardening | Completed | Clean package install, asset build, security and dependency checks, automated tests, large-data benchmarks, and deployment examples. Runtime and deployment validation limits are documented below. |
| 8. Remote database service | Completed | Authenticated remote Kysely client over the configured Studio port. See [remote Kysely implementation](remote-kysely-implementation.md) and [verification results](verification.md) for independent Node.js process tests, bounded streaming, transactions, schema-scoped migrations, standalone utility use, and restart recovery. |

## Phase 1 compatibility and reliability gate

1. Confirm the Node.js LTS and dependency versions. Check official docs and run small probes against disposable databases to verify dialect ownership and destruction, statement extraction, result chunking, interruption, transaction semantics, nested types, checkpoint behavior, and supported settings.
2. Test startup and failure handling for explicit file creation, read-only mode, path errors, lock conflicts, and a database with an existing WAL. Verify that startup failure preserves existing files.
3. Test committed and uncommitted writes across restarts and forced termination. Verify tab isolation and session expiry with an active transaction. Verify pool cleanup under errors, timeout, and shutdown.
4. Test checkpoints during active queries and transactions, failure/retry, and final shutdown. Exercise graceful restart repeatedly. Record versions, test commands, results, and known limitations before starting Phase 2.

Initial native probes pass on Node.js 24.11.1 with `@duckdb/node-api` 2.0.1-r.1. They exercise native statement extraction, fixed ARRAY versus LIST metadata, early stream disposal, connection-specific interruption, and reopening a checkpointed file with unfinished work rolled back. The managed dialect targets Kysely 0.29.10. The inspected `kysely-duckdb` 0.4.0 owns native connection acquisition and closes the supplied instance on destroy, so the project uses a dialect backed by its own managed leases.

Phase 1 verification on Windows used `npm test` and disposable databases. The tests cover read-only reopen, missing and invalid paths, orphaned WAL preservation, process termination and WAL replay, repeated graceful reopen, query timeouts during shutdown, bounded admission, tab isolation, rollback on session expiry, checkpoints after committed writes, checkpoint deferral and retry, auth, and SSE ownership. Native-only lock tests on Windows rejected a second process for an idle writer and an active transaction, but the forced-termination fixture reproduced a second open when an uncheckpointed WAL existed. Studio now uses an empty native DuckDB ownership guard for writable sessions. The forced-termination regression passes with that guard, and Studio continues to respect native DuckDB errors and requires exclusive ownership against third-party tools and remote replicas.

## Release evidence

- See [verification results](verification.md) for the seven acceptance workflows, measured performance, and version-specific limitations.
- See [deployment](deployment.md), [database safety](database-safety.md), and [troubleshooting](troubleshooting.md) for operating procedures and deployment checks.

See the [original brief](reference/product-brief.md) for full phase scope and release deliverables.
