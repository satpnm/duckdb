# Troubleshooting

| Symptom | Action |
| --- | --- |
| Startup reports a missing database | Check `DUCKDB_PATH` and the working directory. Enable `DUCKDB_CREATE_IF_MISSING` only for a new database. Preserve an existing WAL if startup reports one without the main file. |
| Ownership lock or DuckDB lock conflict | Close other Studio processes and any external DuckDB owner for the file. Wait for the owner to stop cleanly and retry. |
| Login starts successfully but the studio returns to sign-in | Verify the browser URL and, when using a TLS-terminating proxy, ensure it forwards the original scheme with `X-Forwarded-Proto`. |
| SQL tab is busy or a query cannot start | Allow the operation to finish, cancel it, or close an idle tab to free its session. Queue and connection limits are set in the [deployment configuration](deployment.md#configuration-reference). |
| An explicit transaction needs rollback | Use Rollback in its SQL tab. Close the tab to cancel active work and roll back when the session disconnects. |
| Import or export reports file access denied | Give the service account access to the files and its configured staging directories, keep staging directories dedicated to transfers, and avoid symlinks to private files. Excel requires the DuckDB Excel extension to be available. |
| Checkpoint or backup defers | Finish active operations and commit or roll back isolated transactions. Close SQL tabs before a physical backup. |
| A large response stops at a row or byte limit | Narrow the SQL query or use native table export. The UI marks bounded results that reached a configured limit. |
| Unable to edit or delete one row | Use a primary key or a non-null unique key. Refresh after a concurrent change before retrying an update. |
| Browser editor falls back to a plain SQL field | Run `npm ci` and `npm run build`, then confirm `public/generated/monaco.js` and `monaco-worker.js` are served by Studio. |
| Native driver won't load | Use a supported Node.js 24 platform, run `npm ci` on that platform, and keep optional native packages enabled. |

See [database safety](database-safety.md) for restart, WAL, and recovery handling.
