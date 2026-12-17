# DuckDB Studio

DuckDB Studio is a self-hosted DuckDB workspace with a schema explorer, SQL tabs, a paginated table browser, a nested type designer, typed record editing, file transfers, and physical backup management. It runs on Node.js 24 using JavaScript ES modules. Browser assets are served locally and the application can run without internet access after installation and build.

## Start locally

1. Run `npm ci` and `npm run build`.
2. Copy [.env.example](.env.example) to `.env`. Set `DUCKDB_PATH` to an existing local DuckDB file. For a fresh database, set `DUCKDB_CREATE_IF_MISSING=true` explicitly.
3. Set `AUTH_PASSWORD_HASH` to the output of `npm run --silent generate-password-hash`, with the password supplied through standard input. Set `SESSION_SECRET` to a random value of at least 32 characters. For example, generate it with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
4. For HTTP development over loopback, set `SESSION_SECURE_COOKIE=false`. Use `true` on HTTPS deployments.
5. Run `npm start` and open [DuckDB Studio locally](http://127.0.0.1:8080). Sign in with the username and password configured above.

`npm run dev` builds assets before starting Node's watch mode. Run one writable Studio process per database file. Deploy with [Node, PM2, Docker Compose, or Nginx](docs/deployment.md). See [database safety and recovery](docs/database-safety.md) before working with a valuable database.

## Workspaces

- Open a schema and table to browse filtered pages, inspect normalized DDL, check constraints, and expand nested cell values. Exact row counts run when requested. Use the table designer for fixed ARRAY, variable LIST, STRUCT, MAP, ENUM, UNION, custom type expressions, and ordinary DuckDB types.
- Use independent Monaco tabs for SQL, explicit transactions, multi-statement results, formatting, explain plans, history, and saved queries. SQL settings, temporary objects, and active transactions belong to the tab connection. Statements are extracted by DuckDB.
- Import CSV, TSV, JSON, NDJSON, or Parquet. Excel import requires an available, explicitly loaded DuckDB extension. Export table data to CSV, TSV, JSON, NDJSON, or Parquet.
- Open Administration to view resource and checkpoint status. Physical backups require a quiescent database and closed SQL sessions. Preparing a restore creates a verified replacement file for a controlled restart.

## Verify

```sh
npm test
npm run test:e2e
npm run test:performance
npm run lint
npm audit --omit=dev
```

The end-to-end tests use installed Chrome by default. Set `PLAYWRIGHT_BROWSER_CHANNEL=msedge` to use Edge. The tests and benchmark create disposable databases.

See the [API](docs/api.md), [architecture](docs/architecture.md), [implementation plan](docs/implementation-plan.md), [verification results](docs/verification.md), and [troubleshooting](docs/troubleshooting.md).
