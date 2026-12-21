# DuckDB Studio

DuckDB Studio is a self-hosted DuckDB workspace with a schema explorer, SQL tabs, a paginated table browser, a nested type designer, typed record editing, file transfers, and physical backup management. It runs on Node.js 24 using JavaScript ES modules. Browser assets are served locally and the application can run without internet access after installation and build.

## Start locally

1. Run `npm ci` and `npm run build`.
2. Copy [.env.example](.env.example) to `.env`. Set `DUCKDB_PATH` to an existing local DuckDB file. For a fresh database, set `DUCKDB_CREATE_IF_MISSING=true` explicitly.
3. Set `AUTH_PASSWORD` to your desired login password. The server automatically generates a secure session key at startup.
4. Run `npm start` and open [DuckDB Studio locally](http://127.0.0.1:9000) (the `PORT` set in `.env.example`; without it the default is 8080). Sign in with the username and password configured above. Sessions last 12 hours, and HTTPS automatically enables Secure cookies.

`npm run dev` builds assets before starting Node's watch mode. Run one writable Studio process per database file. Deploy with [Node, PM2, Docker Compose, or Nginx](docs/deployment.md). See [database safety and recovery](docs/database-safety.md) before working with a valuable database.

## Connect other Node.js applications

The Studio service accepts remote Kysely connections on the same configured HTTP(S) port. Follow the [Node.js connection guide](client/nodejs-connection.md) ([PDF](client/nodejs-connection.pdf)) to copy the standalone dialect utility into your app and connect using `DuckDBRemoteDialect`. All applications share one managed DuckDB instance, its transaction lifecycle, query scheduler, and checkpoint coordination. See the [client reference](client/README.md) for advanced usage.

## Workspaces

- Open a schema and table to browse filtered pages, inspect normalized DDL, check constraints, and expand nested cell values. Exact row counts run when requested. Use the table designer for fixed ARRAY, variable LIST, STRUCT, MAP, ENUM, UNION, custom type expressions, and ordinary DuckDB types.
- Use independent Monaco tabs for SQL, explicit transactions, multi-statement results, formatting, explain plans, history, and saved queries. SQL settings, temporary objects, and active transactions belong to the tab connection. Statements are extracted by DuckDB.
- Import CSV, TSV, JSON, NDJSON, or Parquet. Excel import uses the DuckDB Excel extension, which DuckDB can load when needed. Export table data to CSV, TSV, JSON, NDJSON, or Parquet.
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
