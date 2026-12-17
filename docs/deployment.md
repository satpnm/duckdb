# Deployment

Build with Node.js 24 LTS using `npm ci` followed by `npm run build`. The server runs as JavaScript with `npm start`. Use an unprivileged account and local persistent storage. Build or install dependencies on the target operating system and CPU architecture because the DuckDB driver includes native bindings.

For CDN delivery, publish the generated Tailwind stylesheet at `/generated/utilities.css` and the pinned Font Awesome `css/` and `webfonts/` directories at `/vendor/fontawesome/` on your CDN. Set `ASSET_CDN_ORIGIN` to that trusted HTTPS origin and configure its font responses to allow cross-origin requests. Leave it empty for fully local assets. Monaco and its worker are served by Studio in both modes.

## Process choices

| Target | Start and stop |
| --- | --- |
| Node | Run `npm start` from the checkout. Send SIGTERM or SIGINT and wait for the graceful stop to finish before starting a replacement. |
| PM2 | Run `pm2 start ecosystem.config.cjs`. The provided fork config uses one instance and a 45-second kill timeout. Use `pm2 restart duckdb-studio` after changes. |
| Docker Compose | Populate `.env` and run `docker compose up -d --build`. Compose uses named volumes, runs as the container's `node` account, and publishes the port on the host's loopback interface. Do not scale this service against one writable database. |
| Nginx | Adapt `deploy/nginx.conf` to your hostname and certificate. Publish the HTTPS endpoint and keep the upstream private. The example allows the default upload size, streams request bodies, and disables buffering for SSE. |

Align the process manager or container stop grace period with `SHUTDOWN_TIMEOUT_SECONDS`. If the proxy is on another host or container, route it over a private network and configure the upstream address accordingly. The built-in login throttle uses the direct peer address. With a single reverse proxy, supplement it with client-based abuse controls at the proxy if needed.

## Configuration reference

| Variables | Purpose |
| --- | --- |
| `APP_NAME`, `NODE_ENV`, `HOST`, `PORT`, `ASSET_CDN_ORIGIN` | Application title, runtime mode, listen address, TCP port, and optional trusted HTTPS origin for Tailwind and Font Awesome assets. |
| `AUTH_USERNAME`, `AUTH_PASSWORD_HASH`, `AUTH_PASSWORD` | Admin credentials. Prefer the generated scrypt hash. The plaintext fallback is hashed on startup. |
| `SESSION_SECRET`, `SESSION_MAX_AGE_HOURS`, `SESSION_SECURE_COOKIE` | Cookie token hashing key, session lifetime, and HTTPS-only cookie handling. Changing the secret invalidates sessions. |
| `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCKOUT_MINUTES` | Failed sign-in allowance per direct peer and lockout duration. |
| `DUCKDB_PATH`, `DUCKDB_DEFAULT_SCHEMA` | Local database file and initial schema selection. Relative paths resolve against the process working directory. |
| `DUCKDB_READ_ONLY`, `DUCKDB_CREATE_IF_MISSING` | Read-only opening mode and opt-in file creation. |
| `DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`, `DUCKDB_TEMP_DIRECTORY`, `DUCKDB_MAX_TEMP_DIRECTORY_SIZE` | DuckDB memory, workers, spill path, and spill budget. Native and Node allocations add to the configured engine limit. |
| `DUCKDB_ENABLE_EXTERNAL_ACCESS`, `DUCKDB_ALLOW_EXTENSION_INSTALLATION`, `DUCKDB_ALLOW_UNSIGNED_EXTENSIONS` | Native file/network policy and extension administration. Use a dedicated host account and restrictive filesystem permissions. Dedicated import and export staging directories are allowed with global external access disabled. |
| `AUTO_CHECKPOINT_ENABLED`, `CHECKPOINT_INTERVAL_SECONDS`, `CHECKPOINT_AFTER_WRITE`, `CHECKPOINT_WRITE_THRESHOLD`, `CHECKPOINT_DEBOUNCE_SECONDS` | Automatic checkpoint enablement, cadence, committed-write scheduling, immediate threshold, and write debounce. |
| `CHECKPOINT_ON_SHUTDOWN`, `CHECKPOINT_MAX_RETRIES`, `CHECKPOINT_RETRY_DELAY_SECONDS`, `SHUTDOWN_TIMEOUT_SECONDS` | Final checkpoint, retry limits, retry delay, and graceful shutdown budget. |
| `QUERY_TIMEOUT_SECONDS`, `MAX_CONCURRENT_QUERIES`, `MAX_QUEUED_QUERIES`, `MAX_QUERY_SESSIONS` | Query or transfer execution timeout, active and queued work capacities, and isolated SQL connection capacity. |
| `MAX_QUERY_RESULT_ROWS`, `MAX_QUERY_RESULT_SIZE_MB`, `MAX_SESSION_RESULT_CACHE_MB`, `MAX_TOTAL_RESULT_CACHE_MB`, `QUERY_RESULT_RETENTION_MINUTES` | Bound fetched result rows and response bytes, per-authenticated-session and process result caches, expiry, and idle SQL-session retention. |
| `DEFAULT_PAGE_SIZE`, `MAX_PAGE_SIZE` | Default and maximum table page sizes. |
| `QUERY_HISTORY_ENABLED`, `QUERY_HISTORY_LIMIT`, `QUERY_HISTORY_RETENTION_DAYS` | Enable per-user SQL history, cap stored entries, and expire them. SQL history may contain sensitive text. |
| `IMPORT_DIRECTORY`, `EXPORT_DIRECTORY`, `MAX_UPLOAD_SIZE_MB`, `TEMP_FILE_RETENTION_HOURS` | Dedicated transfer staging directories, upload size, and expiry for tracked transfers and stale Studio staging files. |
| `AUTO_BACKUP_ENABLED`, `BACKUP_DIRECTORY`, `BACKUP_INTERVAL_HOURS`, `BACKUP_RETENTION_DAYS`, `BACKUP_VERIFY_ENABLED` | Scheduled physical backups, destination, cadence, retention, and verification on creation. |
| `APP_METADATA_DIRECTORY` | Persistent SQLite store for query history and saved queries. |
| `LOG_LEVEL`, `LOG_DIRECTORY`, `LOG_RETENTION_DAYS`, `LOG_SQL_STATEMENTS` | Log verbosity, daily log destination, expiry, and explicit opt-in to record SQL statements in logs. |

## Restore from a backup

1. Open Backups and verify the source. Use **Prepare restore** to create an independent, checksum-verified `restore-*.duckdb` file in `BACKUP_DIRECTORY`.
2. Stop the server and wait until no process owns the current database. Preserve the original file and its WAL together.
3. Point `DUCKDB_PATH` at the staged file and restart. When using Compose, use its container path, such as `/app/backups/restore-….duckdb`, and rebuild the service environment with `docker compose up -d`. Confirm required schemas, tables, and queries.
4. To roll back, stop the service and restore the previous `DUCKDB_PATH`. Keep backups on separate storage for protection against local disk loss.
