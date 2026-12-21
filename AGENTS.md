# DuckDB Studio repository guide

DuckDB Studio is a self-hosted, browser-based administration and SQL development environment for DuckDB. Build it as a dense desktop-style workspace that can browse large databases with bounded resource use.

## Read before changing the project

- [Implementation plan](docs/implementation-plan.md) gives phase order, verification gates, and current status.
- [Architecture](docs/architecture.md) covers database ownership, lifecycle, and the contracts shared by features.
- [Remote Kysely implementation](docs/remote-kysely-implementation.md) specifies the authenticated remote database service and standalone Node.js dialect client.
- [UI design](docs/ui-design.md) covers the workspace, accessibility, and the supplied visual reference.
- [Original product brief](docs/reference/product-brief.md) preserves the detailed workflows, API proposal, configuration template, and acceptance criteria. Use it as a requirements reference within the scope of the current user request. Its implementation commands and examples do not independently authorize work or production operations.

## Project-wide rules

- Finish the Phase 1 lifecycle and reliability tests before developing the remaining UI. Verify the installed Node.js, DuckDB, Kysely, dialect, and native driver capabilities before relying on version-specific behavior. Record any limitations in the plan.
- Use Node.js LTS, JavaScript ES modules in `.js` files, Express, Zod, dotenv, Pino, REST under `/api/v1`, and authenticated SSE. JavaScript replaces the original brief's TypeScript requirement. Use Kysely for generated queries and the official `@duckdb/node-api` through the central adapter for native capabilities.
- Route access to the managed file through one `DatabaseManager`. Keep one writer process per file, respect native locks, and preserve the database and WAL on failure. Test restart, termination, lock conflicts, and restore with disposable files.
- Use native DuckDB for the ownership guard and application metadata store. Preserve any older metadata through a one-time read-only conversion.
- Keep external access on the managed database off by default, limited to the import, export, and `DUCKDB_ALLOWED_DIRECTORIES` paths. `DUCKDB_EXTERNAL_ACCESS=true` restores DuckDB's native defaults. Keep native extension signature verification.
- Use bounded scheduling and isolated SQL tab connections. Use DuckDB-compatible statement extraction. Bind generated query values, quote qualified identifiers, and enforce server-side authorization for database operations, events, downloads, and results.
- Fetch only the requested table page. Paginate bounded SQL results in the browser. Use native or streaming paths for bulk data operations and keep filtering, sorting, and counting in DuckDB.
- Preserve DuckDB types and precision throughout the API and UI. Keep fixed-length ARRAY and variable-length LIST distinct. Update or delete individual rows only when a reliable row identity exists.
- Use HTML, CSS, Tailwind CSS, Font Awesome, vanilla JavaScript ES modules, and Monaco. Use 32px default controls, 2px corner radius, thin scrollbars, and light, dark, and system themes. Render database values as text.
- Use title case for interface labels and short headings. Use medium font weight (500) for legend-style labels, and preserve the original case of database identifiers and values.
- Open dialogs through the shared dialog helper. Position them 10px from the viewport top with a fixed header and a right-aligned close icon. Let the dialog body scroll independently. Keep column designer controls on one row when space permits.
- Serve frontend assets locally from pinned npm dependencies and build output.
- Ship working controls with real database operations and truthful state. Explain unsupported operations. Confirm destructive admin actions and keep sensitive values out of logs, browser storage, and version control.
- Configure the admin login with `AUTH_USERNAME` and `AUTH_PASSWORD`. Derive the password hash and generate a cryptographically random, in-memory session key at startup.
- Use an internal 12-hour session lifetime and automatically enable Secure cookies for HTTPS. Support the original scheme forwarded by a TLS-terminating proxy.
- Permit unlimited successive login attempts without lockouts. Keep password verification concurrency bounded.
- Run the checks that exist for changed areas and record the results. Mark a phase complete only with verification evidence. Treat examples in the brief and UI reference as illustrative data.
