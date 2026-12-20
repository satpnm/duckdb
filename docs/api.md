# HTTP API

All routes below use `/api/v1`. JSON responses use `{ success, data, meta }` or `{ success: false, error }`. Error codes and HTTP status distinguish invalid input, missing or inaccessible objects, conflicts, and unavailable resources. Downloads, event streams, and remote query streams return their native HTTP formats.

Start with `POST /auth/login` using JSON `username` and `password`. The response sets the HTTP-only session cookie and returns a session CSRF token. Include `X-CSRF-Token` on authenticated mutations. Use `GET /auth/session` to retrieve the current session and `POST /auth/logout` to invalidate it. `GET /healthz` is the unversioned liveness route.

| Area | Routes |
| --- | --- |
| Database | `GET /database/info`, `/database/status`, `/database/health`, `/database/settings`, `/database/storage`. |
| Catalog | `GET /schemas`, `POST /schemas`, `DELETE /schemas/:schema`, `GET /schemas/:schema/objects`, `/objects/:kind/:object`, `/suggestions`. |
| Tables | `GET /schemas/:schema/tables` and `/tables/:table` with optional `/structure`, `/ddl`, `/statistics`, or `/storage`. Use `POST /tables/preview` for CREATE SQL, `POST /tables` to create, and `PATCH /tables/:table` with a typed `change` to alter. `DELETE /tables/:table` and `POST /tables/:table/truncate` require the table name in `confirmation`. |
| Types and records | `GET /types`, `POST /types/validate`, `POST /schemas/:schema/tables/:table/records`. The latter takes a bounded `changes` array with `insert`, `update`, or `delete` operations. Update/delete include original key values. Delete also requires `confirmation`. |
| Query execution | `POST /query/execute`, `/query/explain`, and `/query/format`. Retrieve state/results with `GET /query/:id/status` and `/query/:id/results`. Use `GET /query/active`, `POST /query/:id/cancel`, or `DELETE /query/:id/results`. |
| Isolated SQL sessions | `POST /query-sessions`, `GET /query-sessions`, `GET` or `DELETE /query-sessions/:id`, and `POST /query-sessions/:id/begin`, `/commit`, `/rollback`, or `/cancel`. |
| Remote Kysely | `POST /remote/connections` to allocate an owned connection, `POST /query-sessions/:id/remote` to execute one parameterized statement, and `DELETE /query-sessions/:id` to release the connection. Use `POST /query-sessions/:id/migration-lock` with `schema` and `DELETE /query-sessions/:id/migration-lock` to manage the schema-scoped migration lock. |
| Query library | `GET` or `DELETE /query/history`, `DELETE /query/history/:id`, `GET` or `POST /saved-queries`, and `PATCH` or `DELETE /saved-queries/:id`. |
| Checkpoints | `POST /checkpoint`, `GET /checkpoint/status`. |
| Transfers | Upload to `POST /import/upload?filename=…` with `application/octet-stream`. Use `POST /import/:id/preview`, `/execute`, and `GET /import/:id/rejected-records`. Create an export with `POST /export` and download from `GET /export/:id/download`. Both kinds have `GET /:kind/:id/status`, `POST /:kind/:id/cancel`, and `DELETE /:kind/:id`. |
| Backups | `GET` or `POST /backups`, `GET /backups/:id`, `GET /backups/:id/download`, `POST /backups/:id/verify`, `POST /backups/:id/restore`, and `DELETE /backups/:id`. Restore and delete require the backup ID as `confirmation`. |
| Administration | `GET /extensions`, `POST /extensions/install`, `POST /extensions/load`, `GET /logs`, `GET /logs/:name`, and `GET /logs/:name/download`. |
| Events | `GET /events` using the authenticated cookie. Event names include `query.started`, `query.completed`, `catalog.changed`, transfer and backup lifecycle events, and `application.shutdown`. Use the status routes after reconnecting to recover current state. |

## Paging and typed values

`POST /schemas/:schema/tables/:table/data` accepts `limit`, `offset`, optional `where` and `order`, and an optional visual filter tree. Check `hasNext` to navigate without an exact count. Request `POST /schemas/:schema/tables/:table/count` with the same filters when a count is needed. Advanced expressions are parsed inside a SELECT, while visual filter values are bound as parameters.

Results use ordered `columns` and ordered `rows`. Columns include a display type and recursive `logicalType` information. Large integers and exact decimals use strings. ARRAY length is carried in the type, LISTs can be empty, MAP entries use `{ key, value }`, and UNION values use `{ tag, value }`. Use JSON `null` for SQL NULL.

Create a SQL session before `POST /query/execute`. Send `sessionId`, `sql`, and optionally `stopOnError` or `atomic`. Every executed statement returns its own section. Cached results are associated with the authenticated session and expire. Treat `truncated` as evidence the server returned only part of a result.

## Remote database clients

Use the [standalone Kysely client](../client/README.md) for automatic cookie authentication, typed parameter encoding, transaction scope and result decoding. The remote endpoint accepts `sql`, `parameters` and `stream`. The response is `application/x-ndjson` with ordered column metadata (`columns`), followed by `row` frames and a `complete` frame containing the exact affected-row count and transaction state. A failure after a stream starts sends an `error` frame. The client requires a complete response and never silently returns truncated results. Native statement extraction, parameter binding and session ownership apply to every remote request.
