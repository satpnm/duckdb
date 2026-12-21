# Deployment

Build with Node.js 24 LTS using `npm ci` followed by `npm run build`. The server runs as JavaScript with `npm start`. Use an unprivileged account and local persistent storage. Build or install dependencies on the target operating system and CPU architecture because the DuckDB driver includes native bindings.

The pinned npm dependencies provide frontend assets. The build compiles Tailwind into `public/generated/utilities.css` and bundles Monaco and its worker. Express serves these files and the stylesheets and webfonts from `node_modules/@fortawesome/fontawesome-free` and `node_modules/@fontsource-variable/inter`. After installing and building, the browser can load all assets locally.

## Process choices

| Target | Start and stop |
| --- | --- |
| Node | Run `npm start` from the checkout. Send SIGTERM or SIGINT and wait for the graceful stop to finish before starting a replacement. |
| PM2 | Run `pm2 start ecosystem.config.cjs`. The provided fork config uses one instance and a 45-second kill timeout. Use `pm2 restart duckdb-studio` after changes. |
| Docker Compose | Populate `.env` and run `docker compose up -d --build`. Compose uses named volumes for the database, imports, exports, query files, metadata, backups, and logs, runs as the container's `node` account, and publishes the port on the host's loopback interface. Do not scale this service against one writable database. |
| Nginx | Adapt `deploy/nginx.conf` to your hostname and certificate. Publish the HTTPS endpoint and keep the upstream private. The example allows the default upload size, streams request bodies, and disables buffering for SSE. |

Align the process manager or container stop grace period with `SHUTDOWN_TIMEOUT_SECONDS`. If the proxy is on another host or container, route it over a private network and configure the upstream address accordingly. Failed login attempts have no cumulative limit or lockout. The server permits up to four concurrent password checks.

The [remote Kysely client](../client/README.md) connects to this same configured port with the Studio administrator credentials. Copy the standalone `client/duckdb-dialect.js` utility into each external Node.js application and install Kysely. Use loopback for applications on the same server, and keep the reverse proxy's streaming responses unbuffered. Remote leases are included in the existing query-session limit and are subject to the same transaction, checkpoint, and backup coordination as browser SQL sessions.

## Runtime folders

By default all files Studio creates while running live under `./var`, which is ignored by git:

| Folder | Contents |
| --- | --- |
| `var/data` | The managed database, its WAL and ownership lock, and the `tmp` spill directory |
| `var/storage` | Studio metadata: query history and saved queries |
| `var/imports`, `var/exports` | Upload and download staging, cleaned up after `TEMP_FILE_RETENTION_HOURS` |
| `var/files` | Folder SQL may read and write when external access is off |
| `var/backups` | Physical backups and staged restores. Point `BACKUP_DIRECTORY` at another disk in production when possible |
| `var/logs` | Daily log files |

Stop Studio before moving these folders, and move each database file together with its WAL.

## Configuration reference

Sessions last 12 hours and use an automatically generated key. HTTPS requests receive Secure cookies and HTTPS security headers. A TLS-terminating proxy must overwrite `X-Forwarded-Proto` with the original scheme, as the provided Nginx example does. Browser users sign in again after a restart. Remote clients renew authentication when acquiring a new connection; interrupted operations are reported without automatic SQL replay.

| Variables | Purpose |
| --- | --- |
| `APP_NAME`, `NODE_ENV`, `HOST`, `PORT` | Application title, runtime mode, listen address, and TCP port. |
| `AUTH_USERNAME`, `AUTH_PASSWORD` | Admin login credentials. The server hashes the configured password in memory on startup. |
| `DUCKDB_PATH`, `DUCKDB_DEFAULT_SCHEMA` | Local database file and initial schema selection. Relative paths resolve against the process working directory. Defaults to `./var/data/database.duckdb`. |
| `DUCKDB_EXTERNAL_ACCESS`, `DUCKDB_ALLOWED_DIRECTORIES` | External access is off by default. List comma-separated folders that queries may read and write (example: `./var/files`); they must not overlap application or data-management paths. Restart to apply. |
| `QUERY_SESSION_IDLE_MINUTES` | Close SQL sessions idle this long (default 30), rolling back open transactions and dropping temporary tables. |
| `DUCKDB_READ_ONLY`, `DUCKDB_CREATE_IF_MISSING` | Read-only opening mode and opt-in file creation. |
| `DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`, `DUCKDB_TEMP_DIRECTORY`, `DUCKDB_MAX_TEMP_DIRECTORY_SIZE` | DuckDB memory, workers, spill path, and spill budget. Native and Node allocations add to the configured engine limit. |
| `AUTO_CHECKPOINT_ENABLED`, `CHECKPOINT_INTERVAL_SECONDS`, `CHECKPOINT_AFTER_WRITE`, `CHECKPOINT_WRITE_THRESHOLD`, `CHECKPOINT_DEBOUNCE_SECONDS` | Automatic checkpoint enablement, cadence, committed-write scheduling, immediate threshold, and write debounce. |
| `CHECKPOINT_ON_SHUTDOWN`, `CHECKPOINT_MAX_RETRIES`, `CHECKPOINT_RETRY_DELAY_SECONDS`, `SHUTDOWN_TIMEOUT_SECONDS` | Final checkpoint, retry limits, retry delay, and graceful shutdown budget. |
| `QUERY_TIMEOUT_SECONDS`, `MAX_CONCURRENT_QUERIES`, `MAX_QUEUED_QUERIES`, `MAX_QUERY_SESSIONS` | Query or transfer execution timeout, active and queued work capacities, and isolated SQL connection capacity. |
| `MAX_QUERY_RESULT_ROWS`, `MAX_QUERY_RESULT_SIZE_MB`, `MAX_SESSION_RESULT_CACHE_MB`, `MAX_TOTAL_RESULT_CACHE_MB`, `QUERY_RESULT_RETENTION_MINUTES` | Bound fetched result rows and response bytes, per-authenticated-session and process result caches, and expiry. |
| `DEFAULT_PAGE_SIZE`, `MAX_PAGE_SIZE` | Default and maximum table page sizes. |
| `QUERY_HISTORY_ENABLED`, `QUERY_HISTORY_LIMIT`, `QUERY_HISTORY_RETENTION_DAYS` | Enable per-user SQL history, cap stored entries, and expire them. SQL history may contain sensitive text. |
| `IMPORT_DIRECTORY`, `EXPORT_DIRECTORY`, `MAX_UPLOAD_SIZE_MB`, `TEMP_FILE_RETENTION_HOURS` | Dedicated transfer staging directories (defaults `./var/imports` and `./var/exports`), upload size, and expiry for tracked transfers and stale Studio staging files. |
| `AUTO_BACKUP_ENABLED`, `BACKUP_DIRECTORY`, `BACKUP_INTERVAL_HOURS`, `BACKUP_RETENTION_DAYS`, `BACKUP_VERIFY_ENABLED` | Scheduled physical backups, destination, cadence, retention, and verification on creation. |
| `APP_METADATA_DIRECTORY` | Separate persistent DuckDB metadata file for query history and saved queries. Use a separate directory for each running Studio instance. |
| `LOG_LEVEL`, `LOG_DIRECTORY`, `LOG_RETENTION_DAYS`, `LOG_SQL_STATEMENTS` | Log verbosity, daily log destination, expiry, and explicit opt-in to record SQL statements in logs. |

## Restore from a backup

1. Open Backups and verify the source. Use **Prepare restore** to create an independent, checksum-verified `restore-*.duckdb` file in `BACKUP_DIRECTORY`.
2. Stop the server and wait until no process owns the current database. Preserve the original file and its WAL together.
3. Point `DUCKDB_PATH` at the staged file and restart. When using Compose, use its container path, such as `/app/var/backups/restore-….duckdb`, and rebuild the service environment with `docker compose up -d`. Confirm required schemas, tables, and queries.
4. To roll back, stop the service and restore the previous `DUCKDB_PATH`. Keep backups on separate storage for protection against local disk loss.
