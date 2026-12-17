# Build an Enterprise-Grade DuckDB Management Studio

## 1. Project Objective

Build a complete, production-ready, self-hosted, web-based DuckDB database management application named **DuckDB Studio**.

The application should provide a professional database administration and SQL development environment inspired by:

- DBeaver
- JetBrains DataGrip
- MySQL Workbench
- pgAdmin
- Microsoft SQL Server Management Studio
- TablePlus

The application must be specifically optimized for DuckDB and capable of efficiently managing databases containing millions or billions of records.

The application should be lightweight, secure, reliable, highly responsive, visually sophisticated, and suitable for daily professional use.

Do not build a generic admin dashboard, basic CRUD application, or proof of concept. Build a complete database management studio with a desktop-class user experience inside a web browser.

The primary objectives are:

- Reliable DuckDB database management.
- Safe database lifecycle and connection management.
- Automatic checkpoint coordination.
- Efficient handling of large datasets.
- Advanced SQL development capabilities.
- Professional database object management.
- Comprehensive DuckDB data type support.
- Minimal frontend dependencies.
- Enterprise-grade user interface and functionality.

---

## 2. Technology Stack

### 2.1 Backend

Use:

- Node.js LTS.
- TypeScript with strict mode.
- Express.js.
- Kysely SQL query builder.
- Compatible DuckDB dialect for Kysely.
- Official `@duckdb/node-api` driver.
- Zod for request and configuration validation.
- dotenv for environment configuration.
- Pino for structured logging.
- Server-Sent Events for real-time operation updates.

Use Kysely as the primary database access and query-building layer.

Use Kysely's raw SQL capabilities for DuckDB-specific operations that cannot be expressed through the standard query builder.

Where native DuckDB functionality is necessary, such as query interruption, statement extraction, streaming, result metadata, or specialized connection management, use the official native driver through a centralized database adapter.

Before implementation:

- Verify compatibility between Kysely, the selected DuckDB dialect, and `@duckdb/node-api`.
- Verify that the dialect supports the required native driver version.
- Inspect the actual connection ownership and destruction behavior.
- Verify supported transaction, cancellation, and streaming APIs.
- If the community dialect is insufficient, implement or extend a compatible Kysely dialect rather than introducing unsafe database connections.

Do not use deprecated DuckDB Node.js drivers.

### 2.2 Frontend

Use:

- HTML5.
- CSS3.
- Tailwind CSS through CDN.
- Font Awesome through CDN.
- Vanilla JavaScript using ES modules.
- Monaco Editor for advanced SQL editing.

Do not use:

- React.
- Angular.
- Vue.
- Bootstrap.
- jQuery.
- Heavy frontend frameworks.

Organize frontend JavaScript into reusable modules, components, services, and utilities.

Pin external dependency versions wherever possible.

Provide an optional locally hosted dependency configuration for offline deployments and hardened production environments.

---

## 3. Environment Configuration

All major application and database settings must be configurable through a `.env` file.

Provide a comprehensive `.env.example`.

```env
# ==================================================
# APPLICATION
# ==================================================

APP_NAME=DuckDB Studio
NODE_ENV=production
HOST=127.0.0.1
PORT=8080

# ==================================================
# AUTHENTICATION
# ==================================================

AUTH_USERNAME=admin
AUTH_PASSWORD=
AUTH_PASSWORD_HASH=
SESSION_SECRET=
SESSION_MAX_AGE_HOURS=12
LOGIN_MAX_ATTEMPTS=5
LOGIN_LOCKOUT_MINUTES=15

# ==================================================
# DUCKDB
# ==================================================

DUCKDB_PATH=./data/database.duckdb
DUCKDB_MEMORY_LIMIT=2GB
DUCKDB_THREADS=4
DUCKDB_TEMP_DIRECTORY=./data/tmp
DUCKDB_MAX_TEMP_DIRECTORY_SIZE=20GB
DUCKDB_READ_ONLY=false
DUCKDB_CREATE_IF_MISSING=false
DUCKDB_DEFAULT_SCHEMA=main

# ==================================================
# DATABASE SECURITY
# ==================================================

DUCKDB_ENABLE_EXTERNAL_ACCESS=false
DUCKDB_ALLOW_EXTENSION_INSTALLATION=false
DUCKDB_ALLOW_UNSIGNED_EXTENSIONS=false

# ==================================================
# CHECKPOINT MANAGEMENT
# ==================================================

AUTO_CHECKPOINT_ENABLED=true
CHECKPOINT_INTERVAL_SECONDS=60
CHECKPOINT_AFTER_WRITE=true
CHECKPOINT_WRITE_THRESHOLD=100
CHECKPOINT_DEBOUNCE_SECONDS=5
CHECKPOINT_ON_SHUTDOWN=true
CHECKPOINT_MAX_RETRIES=3
CHECKPOINT_RETRY_DELAY_SECONDS=5

# ==================================================
# SHUTDOWN
# ==================================================

SHUTDOWN_TIMEOUT_SECONDS=30

# ==================================================
# QUERY EXECUTION
# ==================================================

QUERY_TIMEOUT_SECONDS=120
MAX_CONCURRENT_QUERIES=4
MAX_QUEUED_QUERIES=50
MAX_QUERY_RESULT_ROWS=10000
MAX_QUERY_RESULT_SIZE_MB=25
MAX_SESSION_RESULT_CACHE_MB=100
QUERY_RESULT_RETENTION_MINUTES=30
DEFAULT_PAGE_SIZE=100
MAX_PAGE_SIZE=1000

# ==================================================
# QUERY HISTORY
# ==================================================

QUERY_HISTORY_ENABLED=true
QUERY_HISTORY_LIMIT=500
QUERY_HISTORY_RETENTION_DAYS=30

# ==================================================
# IMPORT AND EXPORT
# ==================================================

IMPORT_DIRECTORY=./data/imports
EXPORT_DIRECTORY=./data/exports
MAX_UPLOAD_SIZE_MB=2048
TEMP_FILE_RETENTION_HOURS=24

# ==================================================
# BACKUP
# ==================================================

AUTO_BACKUP_ENABLED=false
BACKUP_DIRECTORY=./backups
BACKUP_INTERVAL_HOURS=24
BACKUP_RETENTION_DAYS=7
BACKUP_VERIFY_ENABLED=true

# ==================================================
# APPLICATION METADATA
# ==================================================

APP_METADATA_DIRECTORY=./storage

# ==================================================
# LOGGING
# ==================================================

LOG_LEVEL=info
LOG_DIRECTORY=./logs
LOG_RETENTION_DAYS=14
LOG_SQL_STATEMENTS=false
```

Requirements:

- Validate environment variables at startup.
- Provide meaningful configuration errors.
- Support absolute and relative database paths.
- Support database paths containing spaces.
- Never expose credentials or secrets to the frontend.
- Never provide an insecure default production password.
- Prefer password hashes over plaintext passwords.
- Clearly document every environment variable.
- Verify that each DuckDB setting is supported by the installed version.
- Do not silently ignore unsupported configuration.

---

## 4. Database Architecture

### 4.1 Central Database Manager

Create a centralized `DatabaseManager` responsible for the entire DuckDB lifecycle.

Responsibilities:

- Database initialization.
- Database instance ownership.
- Kysely initialization.
- Native connection management.
- Database configuration.
- Query scheduling.
- Transaction tracking.
- Connection allocation and release.
- Checkpoint coordination.
- Backup coordination.
- Graceful shutdown.
- Database health monitoring.

Use a single shared DuckDB database instance per application process.

Do not create a new DuckDB instance for every HTTP request.

Do not allow individual controllers or services to independently open the database file.

All database operations must pass through the centralized database layer.

### 4.2 Connection Management

Implement:

- Controlled connection allocation.
- Connection reuse.
- Configurable concurrency limits.
- Bounded connection and query queues.
- Query-session isolation.
- Transaction-aware connection ownership.
- Connection cleanup.
- Idle query-session cleanup.
- Connection error handling.
- Backpressure.

A SQL query tab requiring session-specific state, temporary tables, prepared statements, or explicit transactions should retain an appropriate connection for that session.

Ensure that temporary tables and session-specific settings do not unexpectedly leak between unrelated query tabs.

Avoid unlimited persistent connections.

### 4.3 Single-Process Database Ownership

The application should be the sole read-write owner of the configured DuckDB database file.

Requirements:

- Prevent accidental duplicate application instances where practical.
- Respect DuckDB's native database locking.
- Never bypass native database locks.
- Handle database locking errors gracefully.
- Do not use PM2 cluster mode for a shared writable DuckDB file.
- Do not run multiple independent writable application replicas against the same file.

If another application already owns the DuckDB database in read-write mode, provide a documented integration architecture using the existing database-owning process or a supported remote database interface.

Do not attempt to circumvent DuckDB's concurrency restrictions.

### 4.4 Database Initialization Sequence

During application startup:

1. Validate environment configuration.
2. Resolve the configured database path.
3. Verify filesystem permissions.
4. Verify available disk space where practical.
5. Verify database existence.
6. Create a database only when explicitly permitted.
7. Initialize the native DuckDB instance.
8. Allow native WAL recovery to complete.
9. Initialize Kysely.
10. Apply supported database settings.
11. Perform a lightweight health check.
12. Initialize query management.
13. Initialize checkpoint management.
14. Initialize backup scheduling.
15. Start the HTTP server.

If initialization fails:

- Preserve the existing database and WAL.
- Display actionable error messages.
- Do not silently create a replacement database.
- Do not delete existing database files.
- Do not attempt undocumented recovery operations.

---

## 5. Database Reliability and Automatic CHECKPOINT Management

Database reliability is one of the most important requirements.

Create a dedicated `CheckpointManager`.

### 5.1 Automatic Checkpoints

Support:

- DuckDB's native automatic checkpoint functionality.
- Periodic application-managed checkpoints.
- Checkpoints following successful committed write operations.
- Configurable write-operation thresholds.
- Debounced checkpoints following bursts of writes.
- Manual checkpoints.
- Checkpoints before eligible backup operations.
- Final checkpoints during graceful shutdown.

Use standard DuckDB `CHECKPOINT` commands.

Do not execute a checkpoint after every inserted record.

Do not unnecessarily checkpoint read-only workloads.

Do not use `FORCE CHECKPOINT` as a routine operation.

### 5.2 Checkpoint Coordination

The checkpoint manager must:

- Prevent overlapping checkpoints.
- Track active transactions.
- Track committed write activity.
- Coordinate with the query scheduler.
- Defer checkpoints when the database is busy.
- Coalesce multiple pending checkpoint requests.
- Avoid interrupting active transactions.
- Retry eligible failures using bounded exponential backoff.
- Avoid excessive checkpoint frequency.
- Record checkpoint duration and outcome.
- Handle read-only database mode appropriately.

Account for writes performed through the unrestricted SQL editor, including multi-statement SQL and explicit transactions.

Where write classification is uncertain, use conservative checkpoint scheduling instead of assuming that an operation was read-only.

### 5.3 Checkpoint Monitoring

Track:

- Last successful checkpoint.
- Last attempted checkpoint.
- Next scheduled checkpoint.
- Last checkpoint duration.
- Pending checkpoint requests.
- Pending committed write operations.
- Successful checkpoint count.
- Failed checkpoint count.
- Deferred checkpoint count.
- WAL file size when available.
- Current checkpoint status.

Possible statuses:

- Idle.
- Scheduled.
- Running.
- Deferred.
- Completed.
- Failed.
- Disabled.

Expose checkpoint information through the administration UI and status bar.

### 5.4 Graceful Shutdown

Handle:

- SIGINT.
- SIGTERM.
- PM2 stop.
- PM2 restart.
- Docker stop.
- Controlled application shutdown.

Shutdown sequence:

1. Mark the application as shutting down.
2. Stop accepting new queries.
3. Stop accepting new HTTP connections.
4. Pause scheduled background tasks.
5. Wait for active operations within the configured timeout.
6. Cancel eligible long-running operations when necessary.
7. Roll back unfinished transactions where applicable.
8. Release transaction-owned connections.
9. Execute a final checkpoint when safe.
10. Destroy Kysely instances.
11. Close remaining native connections.
12. Close the native DuckDB instance.
13. Flush application metadata and logs.
14. Exit the process.

Ensure that Kysely and native driver cleanup do not double-close shared resources.

### 5.5 WAL Protection

Never:

- Automatically delete WAL files.
- Manually truncate WAL files.
- Directly modify DuckDB database files.
- Replace an existing database with an empty database following an error.
- Silently ignore database recovery errors.
- Assume that copying an actively changing database file produces a valid backup.

If recovery fails, preserve all original database files and provide clear recovery guidance.

### 5.6 Reliability Limitations

Do not claim that checkpointing guarantees zero data loss or zero corruption.

Document limitations involving:

- SIGKILL.
- Power failure.
- Hardware failure.
- Filesystem corruption.
- Disk space exhaustion.
- Unsupported network filesystems.
- Native driver bugs.
- Operating-system crashes.

Use transactions, native WAL recovery, coordinated checkpoints, verified backups, and graceful shutdown together to maximize reliability.

---

## 6. Authentication and Security

Create a professional login page.

Authentication credentials must be configurable through environment variables.

### 6.1 Login Features

- Username.
- Password.
- Password visibility toggle.
- Remember session option where configured.
- Loading state.
- Invalid credential messages.
- Session expiration handling.
- Automatic redirection after successful login.
- Logout.

### 6.2 Authentication Architecture

Implement:

- Secure server-side authentication.
- Password hashing using an appropriate modern password-hashing algorithm.
- Constant-time credential comparison where appropriate.
- Server-side session management.
- HttpOnly session cookies.
- SameSite cookie protection.
- Secure cookies under HTTPS.
- Session rotation after login.
- Session expiration.
- Session invalidation after logout.
- Login rate limiting.
- Brute-force protection.
- CSRF protection.

Protect every database-related API endpoint.

### 6.3 Application Security

Implement:

- Request validation.
- Parameterized queries.
- Safe SQL identifier quoting.
- SQL injection protection for generated queries.
- XSS protection.
- Appropriate security headers.
- Restricted CORS.
- Path traversal protection.
- File upload validation.
- Download authorization.
- Session-specific result authorization.
- Safe error responses.
- Sensitive information redaction.

Never expose:

- Passwords.
- Session secrets.
- Authentication tokens.
- Internal stack traces in production.
- Sensitive filesystem paths unnecessarily.

### 6.4 SQL Editor Security

The SQL editor intentionally allows authenticated administrators to execute arbitrary SQL.

Treat this as a privileged administrative capability.

DuckDB SQL can potentially access:

- Local files.
- Remote files.
- Network resources.
- Extensions.
- External databases.
- Operating-system resources available to the application process.

Use supported DuckDB security settings to restrict external access and extension capabilities.

Configure restrictions during initialization and lock security-sensitive settings where supported.

Do not rely on SQL keyword blacklists as a security boundary.

Run the application using a dedicated, non-root operating-system account.

Restrict filesystem access to approved directories.

If external access is disabled, ensure that import, export, and backup functionality uses compatible controlled mechanisms or clearly explains which capabilities require additional permissions.

---

## 7. Enterprise UI Design System

Create a sophisticated, compact, desktop-style database management interface.

The UI should resemble professional database software rather than a website or generic admin dashboard.

### 7.1 Mandatory Styling Rules

Use:

- Tailwind CSS through CDN.
- Font Awesome through CDN.
- CSS custom properties.
- Consistent design tokens.
- Vanilla JavaScript components.
- Responsive Flexbox and CSS Grid layouts.

Mandatory dimensions:

- Default input height: 36px.
- Default button height: 36px.
- Default select height: 36px.
- Default toolbar control height: 36px.
- Default border radius: 0px.
- Compact data grid row height: approximately 28–32px.
- Thin scrollbars throughout the application.

All UI components must have zero border radius, including:

- Buttons.
- Inputs.
- Selects.
- Textareas.
- Dropdown menus.
- Dialogs.
- Tabs.
- Cards.
- Panels.
- Context menus.
- Tooltips.
- Toast notifications.
- Search boxes.
- Pagination controls.

Apply a consistent global border-radius policy.

Do not use rounded pills, rounded cards, or oversized controls.

### 7.2 Visual Style

Use:

- Neutral enterprise color palette.
- Subtle borders.
- Restrained accent colors.
- Compact spacing.
- Clear typography.
- Consistent iconography.
- High information density.
- Strong visual hierarchy.
- Accessible contrast.

Avoid:

- Gradients.
- Glassmorphism.
- Excessive shadows.
- Large decorative illustrations.
- Oversized dashboard cards.
- Unnecessary animations.
- Excessive whitespace.

### 7.3 Themes

Support:

- Light theme.
- Dark theme.
- System theme.

All components, including Monaco Editor, data grids, dialogs, menus, and scrollbars, must support theme switching.

Persist theme preferences locally.

### 7.4 Interaction States

Provide consistent:

- Hover states.
- Active states.
- Selected states.
- Focus indicators.
- Disabled states.
- Loading states.
- Skeleton loaders.
- Empty states.
- Error states.
- Warning states.
- Tooltips.
- Confirmation dialogs.

Do not use browser-native alert, prompt, or confirm dialogs.

Create reusable accessible custom components.

### 7.5 Accessibility

Support:

- Keyboard navigation.
- Visible focus indicators.
- Accessible form labels.
- ARIA attributes where appropriate.
- Focus trapping in dialogs.
- Escape to dismiss menus and dialogs.
- Screen-reader-friendly operation feedback.
- Accessible contrast in both themes.

---

## 8. Main Application Layout

The application should occupy the complete browser viewport.

Avoid unnecessary document-level scrolling.

Each major workspace panel should manage its own scrolling.

### Layout Structure

```text
┌─────────────────────────────────────────────────────────────┐
│ Application Header / Database / User / Settings             │
├─────────────────────────────────────────────────────────────┤
│ Schema Selector / Create Schema / New Query / Admin         │
├─────────────────┬───────────────────────────────────────────┤
│                 │ Workspace Tabs                            │
│ Database        ├───────────────────────────────────────────┤
│ Explorer        │ Context Toolbar                           │
│                 ├───────────────────────────────────────────┤
│ Tables          │                                           │
│ Views           │ Table Data Grid / SQL Editor              │
│ Indexes         │                                           │
│ Sequences       ├───────────────────────────────────────────┤
│ Macros          │ Query Results / Messages                  │
│                 │                                           │
├─────────────────┴───────────────────────────────────────────┤
│ Status Bar / Connection / Checkpoint / Memory / Queries     │
└─────────────────────────────────────────────────────────────┘
```

### 8.1 Application Header

Include:

- Application logo.
- Application name.
- Database filename.
- Database connection indicator.
- Database read-only indicator.
- Schema selector.
- Create schema button.
- New SQL query button.
- Refresh database objects button.
- Administration menu.
- Settings.
- Theme toggle.
- Logged-in username.
- Logout.

### 8.2 Resizable Panels

Allow resizing of:

- Database explorer sidebar.
- SQL editor panel.
- Query results panel.
- Data grid columns.
- Optional details inspector panel.

Provide:

- Sidebar collapse and expand.
- Full-screen workspace.
- Full-screen SQL editor.
- Full-screen results.
- Persisted panel dimensions.

### 8.3 Status Bar

Display:

- Database connection status.
- Current schema.
- Active query count.
- Queued query count.
- Database file size.
- WAL file size.
- Configured memory limit.
- DuckDB version.
- Last successful checkpoint.
- Current operation status.
- Application read-only status.

Avoid expensive database operations for frequent status updates.

---

## 9. Schema Management

After successful login, retrieve all available schemas dynamically.

Provide a searchable schema dropdown.

Default to the configured schema or `main` when available.

Distinguish between:

- User schemas.
- Default schemas.
- System schemas.
- Temporary schemas.

Hide system schemas by default, with an option to display them.

### 9.1 Schema Operations

Support:

- Select schema.
- Create schema.
- Refresh schemas.
- Copy schema name.
- View schema information.
- Drop schema.
- Rename schema where natively supported.

Disable unsupported operations and explain their limitations.

### 9.2 Create Schema Dialog

Include:

- Schema name.
- Optional `IF NOT EXISTS`.
- Live SQL preview.
- Create button.
- Cancel button.

Validate and safely quote identifiers.

### 9.3 Drop Schema

Support applicable `RESTRICT` and `CASCADE` options.

Before destructive operations:

- Display dependent objects where available.
- Display generated SQL.
- Require explicit confirmation.
- Require typing the schema name for cascade operations.

Refresh the schema dropdown and explorer after successful changes.

---

## 10. Database Explorer Sidebar

After selecting a schema, dynamically display its database objects.

Use a hierarchical expandable tree.

### Object Groups

- Tables.
- Views.
- Indexes.
- Sequences.
- Macros.
- Types.
- Other supported DuckDB objects.

Display object counts.

### 10.1 Explorer Toolbar

Include:

- Object search.
- Refresh icon.
- Create table.
- Expand all.
- Collapse all.
- Object type filters.
- Sidebar collapse.

Refresh objects without reloading the entire application.

### 10.2 Table Tree

Allow expanding a table to display:

- Columns.
- Data types.
- Primary keys.
- Constraints.
- Indexes.
- Foreign keys.

Lazy-load detailed metadata when a table is expanded.

### 10.3 Table Context Menu

Right-clicking a table should provide:

- View data.
- Open in new tab.
- View structure.
- Show CREATE TABLE.
- Generate SELECT statement.
- Generate INSERT statement.
- Generate UPDATE statement.
- Generate DELETE statement.
- Generate DROP statement.
- Copy table name.
- Copy fully qualified table name.
- Import data.
- Export data.
- Rename table.
- Duplicate table.
- Truncate table.
- Drop table.

Show only supported operations.

Use schema-qualified identifiers throughout.

### 10.4 Explorer Behavior

- Preserve expanded tree nodes during refresh.
- Highlight the active table.
- Support keyboard navigation.
- Automatically refresh metadata after successful DDL operations.
- Handle externally changed objects gracefully.
- Display meaningful empty and loading states.

---

## 11. Multi-Tab Workspace

Implement a professional desktop-style tab management system.

### 11.1 Supported Tab Types

- Table data.
- Table structure.
- SQL query.
- View data.
- Database administration.
- Import wizard.
- Export manager.
- Query history.
- Saved queries.
- Backup manager.

### 11.2 Table Tab Behavior

When a table is clicked:

- Open its records in a new workspace tab.
- Use the table name as the tab title.
- If already open, activate the existing tab by default.
- Allow explicitly opening duplicate tabs.
- Preserve schema and catalog identity even when the selected schema changes.

### 11.3 Independent Tab State

Each tab must independently maintain:

- Schema.
- Table identity.
- Current page.
- Page size.
- WHERE expression.
- ORDER BY expression.
- Selected columns.
- Column widths.
- Column visibility.
- Scroll position.
- SQL editor content.
- Query results.
- Selected result set.
- Query execution state.
- Transaction state where applicable.

### 11.4 Tab Management

Support:

- Close tab.
- Close other tabs.
- Close tabs to the right.
- Close all tabs.
- Duplicate tab.
- Rename SQL tab.
- Pin tab.
- Unpin tab.
- Drag-and-drop tab reordering.
- Reopen recently closed tabs.
- Horizontal scrolling.
- Tab overflow dropdown.
- Unsaved changes indicator.
- Running query indicator.
- Error indicator.

### 11.5 Workspace Persistence

Persist appropriate workspace preferences in local storage.

Support restoring tabs after browser refresh.

Do not store credentials or sensitive query results in local storage.

Make SQL draft persistence configurable because SQL may contain sensitive information.

When closing a tab with an active transaction or running query, provide safe confirmation and cleanup behavior.

---

## 12. Table Data Browser

Display table records using a professional spreadsheet-like data grid.

### 12.1 Table Toolbar

Include:

- Refresh data.
- WHERE condition input.
- ORDER BY condition input.
- Apply filters.
- Clear filters.
- Visual filter builder.
- Column visibility.
- Page size selector.
- Insert record.
- Edit records.
- Delete selected records.
- Export.
- Table structure.
- Show CREATE TABLE.
- Full-screen grid.

### 12.2 Server-Side Pagination

Table browsing must always use server-side pagination.

Never load an entire table into Node.js or browser memory merely to display one page.

Supported page sizes:

- 25.
- 50.
- 100.
- 250.
- 500.
- 1000.

Use `LIMIT` and `OFFSET` for standard pagination.

Optionally support keyset pagination when a suitable unique ordering key exists.

Provide stable ordering where possible.

If deterministic ordering cannot be guaranteed, inform the user that records may shift between pages.

### 12.3 Pagination Controls

Include:

- First page.
- Previous page.
- Next page.
- Last page when total count is known.
- Current page number.
- Jump to page.
- Page size changer.
- Displayed record range.
- Total record count.
- Calculate exact count button when appropriate.

Example:

```text
Showing 101–200 of 2,450,782 records

[First] [Previous] [Page 2] [Next] [Last]

Page size: [100]
```

Avoid unnecessarily executing expensive `COUNT(*)` queries on every page change.

Support cached, deferred, optional, or unknown total counts.

Invalidate cached counts after relevant data changes.

### 12.4 WHERE Condition

Provide an advanced SQL expression input.

Example:

```sql
status = 'active' AND amount > 1000
```

Users should not need to type the WHERE keyword.

Support multiline conditions.

Provide syntax highlighting or SQL-aware editing where practical.

### 12.5 ORDER BY Condition

Provide an SQL expression input.

Example:

```sql
created_at DESC, id ASC
```

Users should not need to type the ORDER BY keyword.

Support multiple ordering expressions.

Clicking column headers should update the sorting configuration.

### 12.6 Visual Filter Builder

Support:

- Equals.
- Not equals.
- Contains.
- Does not contain.
- Starts with.
- Ends with.
- Greater than.
- Greater than or equal.
- Less than.
- Less than or equal.
- Between.
- IN.
- NOT IN.
- IS NULL.
- IS NOT NULL.

Support nested AND and OR groups.

Generate parameterized queries for visual filters.

Validate advanced SQL expressions using appropriate parsing and statement-boundary checks.

Prevent generated table browsing queries from accidentally executing additional statements.

Treat advanced raw SQL expressions as privileged administrative SQL.

### 12.7 Data Grid Features

Implement:

- Sticky column headers.
- Sticky row number column.
- Horizontal scrolling.
- Vertical scrolling.
- Resizable columns.
- Reorderable columns.
- Sortable columns.
- Column type indicators.
- Primary key indicators.
- Column visibility management.
- Freeze selected columns.
- Row selection.
- Multiple row selection.
- Select all visible rows.
- Cell selection.
- Range selection where practical.
- Copy cell value.
- Copy selected rows.
- Copy with headers.
- Copy as CSV.
- Copy as JSON.
- Copy as SQL INSERT.
- Double-click to inspect long values.
- Column-specific formatting.
- Compact and comfortable grid density.

Use efficient rendering and virtualization where necessary.

Avoid creating unnecessary DOM elements for large result sets.

### 12.8 Value Display

Display:

- NULL distinctly from empty strings.
- Empty arrays distinctly from NULL arrays.
- Boolean values consistently.
- Numeric values with preserved precision.
- Date and timestamp values accurately.
- JSON in compact form.
- Complex nested values in expandable form.
- BLOB values as safe previews.
- Long strings with ellipsis and full-value inspection.

Never render database content as executable HTML.

---

## 13. Table Structure and Metadata

Provide a dedicated table structure workspace.

### 13.1 Columns

Display:

- Column name.
- Column position.
- Data type.
- Nullable status.
- Default expression.
- Primary key.
- Unique constraint.
- Generated column information.
- Column comments.

### 13.2 Constraints

Display:

- Primary keys.
- Unique constraints.
- Foreign keys.
- Check constraints.
- NOT NULL constraints.

### 13.3 Indexes

Display:

- Index name.
- Indexed columns or expressions.
- Index type where available.
- Uniqueness.
- Index SQL.

### 13.4 Table Properties

Display:

- Schema.
- Table name.
- Catalog.
- Table comments.
- Column count.
- Estimated or exact row count.
- Temporary table status.
- Storage information where available.

### 13.5 Metadata Tabs

Provide:

- Columns.
- Constraints.
- Indexes.
- DDL.
- Properties.
- Statistics.

Retrieve metadata using supported DuckDB catalog functions and information schema.

Examples include:

- `duckdb_tables()`
- `duckdb_columns()`
- `duckdb_constraints()`
- `duckdb_indexes()`
- `duckdb_schemas()`
- `information_schema.tables`
- `information_schema.columns`

Verify supported metadata fields against the installed DuckDB version.

---

## 14. Show CREATE TABLE and Object DDL

Provide a dedicated Show CREATE TABLE action.

Retrieve available table DDL using DuckDB metadata.

Do not assume DuckDB supports MySQL-style `SHOW CREATE TABLE` syntax.

Use supported metadata such as the SQL definition exposed by `duckdb_tables()`.

If exact original DDL is unavailable, clearly label the displayed SQL as reconstructed or normalized DDL.

Display DDL in a syntax-highlighted read-only Monaco Editor.

Provide:

- Copy SQL.
- Download SQL.
- Open in new SQL query tab.
- Refresh definition.
- Format SQL.

Provide equivalent DDL inspection for views, indexes, sequences, macros, and other supported objects.

---

## 15. Visual Table Designer

Create a complete visual table creation and modification interface.

### 15.1 Table Configuration

Include:

- Schema selector.
- Table name.
- Table comment.
- Temporary table option.
- `IF NOT EXISTS` option.
- Live generated SQL preview.

### 15.2 Column Designer

Provide an editable grid with:

- Column name.
- Data type.
- Type parameters.
- Nullable checkbox.
- Primary key checkbox.
- Unique checkbox.
- Default expression.
- Generated expression where supported.
- Column comment.
- Delete column action.
- Drag-and-drop column reordering.

Support:

- Add column.
- Duplicate column.
- Remove column.
- Reorder columns.
- Configure composite primary keys.
- Configure composite unique constraints.
- Configure check constraints.
- Configure foreign keys.

### 15.3 Supported DuckDB Data Types

Support a comprehensive set of DuckDB data types.

#### Boolean

- BOOLEAN

#### Signed Integers

- TINYINT
- SMALLINT
- INTEGER
- BIGINT
- HUGEINT

#### Unsigned Integers

- UTINYINT
- USMALLINT
- UINTEGER
- UBIGINT
- UHUGEINT

#### Arbitrary Precision Integers

- BIGNUM

#### Floating Point

- FLOAT
- REAL
- DOUBLE

#### Fixed Precision

- DECIMAL(precision, scale)
- NUMERIC aliases where supported

Provide configurable precision and scale with DuckDB-compatible validation.

#### Text

- VARCHAR
- TEXT
- Supported string aliases

#### Binary

- BLOB
- BIT

#### Date and Time

- DATE
- TIME
- TIMETZ where supported
- TIMESTAMP
- TIMESTAMP_S
- TIMESTAMP_MS
- TIMESTAMP_NS
- TIMESTAMPTZ
- INTERVAL

#### Identifiers

- UUID

#### JSON

- JSON

#### Fixed-Length Arrays

- ARRAY

Examples:

```sql
INTEGER[3]
DOUBLE[10]
FLOAT[768]
VARCHAR[5]
INTEGER[3][4]
DECIMAL(12, 2)[12]
```

#### Variable-Length Arrays / Lists

- LIST

Examples:

```sql
INTEGER[]
VARCHAR[]
DOUBLE[]
BIGINT[]
DECIMAL(12, 2)[]
INTEGER[][]
```

#### Structured Data

- STRUCT

Example:

```sql
STRUCT(
    name VARCHAR,
    age INTEGER,
    active BOOLEAN
)
```

#### Key-Value Collections

- MAP

Example:

```sql
MAP(VARCHAR, VARCHAR)
```

#### Enumeration

- ENUM

Support inline or named enumeration definitions where supported.

#### Union Types

- UNION

Example:

```sql
UNION(
    text_value VARCHAR,
    numeric_value DOUBLE
)
```

#### User-Defined Types

Support selecting existing user-defined types where available.

#### Extension-Provided Types

Support installed extension-provided types where available and permitted.

Examples may include spatial or other specialized types.

Do not automatically install extensions merely because a data type was selected.

### 15.4 Dynamic Type Selector

Create a searchable data type selector.

Group types by category.

Display:

- Type name.
- Short description.
- Example SQL syntax.
- Required type parameters.
- Supported aliases.

Do not treat every data type as a simple static string.

Provide dynamic configuration controls depending on the selected type.

### 15.5 ARRAY Configuration

Provide dedicated configuration controls for fixed-length ARRAY types.

Allow:

- Selecting the element data type.
- Specifying the array length.
- Adding multiple dimensions.
- Configuring nested element types.
- Configuring arrays containing STRUCT values.
- Configuring arrays containing LIST values.
- Configuring arrays containing other arrays.
- Previewing generated SQL.

Examples:

```sql
coordinates DOUBLE[3]
embedding FLOAT[768]
matrix INTEGER[3][4]
monthly_revenue DECIMAL(15, 2)[12]
```

Validate:

- Positive array dimensions.
- Fixed array lengths.
- Element data types.
- Nested type definitions.
- Supported dimensional limits.

### 15.6 LIST Configuration

Provide dedicated configuration controls for variable-length LIST types.

Allow:

- Selecting the element data type.
- Configuring nested LIST values.
- Configuring lists containing STRUCT values.
- Configuring lists containing ARRAY values.
- Configuring lists containing MAP values.
- Configuring lists containing JSON values.
- Previewing generated SQL.

Examples:

```sql
tags VARCHAR[]
category_ids INTEGER[]
related_products BIGINT[]
price_history DECIMAL(12, 2)[]
nested_values INTEGER[][]
```

Clearly distinguish:

- ARRAY: fixed-length collection.
- LIST: variable-length collection.

### 15.7 STRUCT Configuration

Provide a recursive STRUCT designer.

Allow:

- Add field.
- Remove field.
- Rename field.
- Reorder fields.
- Select field data type.
- Configure nested STRUCT.
- Configure nested ARRAY.
- Configure nested LIST.
- Configure nested MAP.
- Configure other supported complex types.

Example:

```sql
STRUCT(
    name VARCHAR,
    address STRUCT(
        city VARCHAR,
        country VARCHAR,
        postal_code VARCHAR
    ),
    phone_numbers VARCHAR[],
    coordinates DOUBLE[2]
)
```

### 15.8 MAP Configuration

Provide controls for:

- Key data type.
- Value data type.
- Nested value types.
- SQL preview.

Examples:

```sql
MAP(VARCHAR, VARCHAR)

MAP(VARCHAR, DOUBLE)

MAP(VARCHAR, STRUCT(
    quantity INTEGER,
    price DECIMAL(12, 2)
))
```

Validate applicable DuckDB MAP constraints.

### 15.9 ENUM Configuration

Allow:

- Add enumeration value.
- Remove enumeration value.
- Reorder values.
- Create a named enumeration type where supported.
- Select an existing enumeration type.
- Preview SQL.

Validate duplicate enumeration values.

### 15.10 UNION Configuration

Allow:

- Add union member.
- Remove union member.
- Configure member name.
- Configure member data type.
- Configure nested types.
- Preview SQL.

### 15.11 Custom Data Type Expression

Always provide an advanced custom SQL data type expression input.

Examples:

```sql
VARCHAR[]

FLOAT[1536]

STRUCT(
    url VARCHAR,
    width INTEGER,
    height INTEGER
)[]

MAP(VARCHAR, INTEGER[])

STRUCT(
    values DOUBLE[3],
    metadata JSON
)[]
```

Validate custom type expressions using the database's supported parsing or binding capabilities without executing unrelated statements.

This feature must allow users to work with advanced and future DuckDB data types without requiring changes to the visual type selector.

### 15.12 Comprehensive Table Example

The table designer must be capable of generating a table similar to:

```sql
CREATE TABLE main.products (
    id BIGINT PRIMARY KEY,
    sku VARCHAR UNIQUE NOT NULL,
    name VARCHAR NOT NULL,
    price DECIMAL(12, 2),
    tags VARCHAR[],
    category_ids INTEGER[],
    dimensions DOUBLE[3],
    embedding FLOAT[768],
    monthly_sales INTEGER[12],
    price_history DECIMAL(12, 2)[],
    images STRUCT(
        url VARCHAR,
        is_primary BOOLEAN,
        width INTEGER,
        height INTEGER
    )[],
    attributes MAP(VARCHAR, VARCHAR),
    supplier STRUCT(
        name VARCHAR,
        contact_numbers VARCHAR[],
        address STRUCT(
            city VARCHAR,
            country VARCHAR
        )
    ),
    metadata JSON,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

### 15.13 SQL Preview and Execution

Provide:

- Live SQL preview.
- SQL formatting.
- Copy generated SQL.
- Open generated SQL in query editor.
- Validate definition.
- Create table.
- Cancel.

Do not execute DDL until the user explicitly confirms.

---

## 16. Table Modification

Support native DuckDB table modification operations where available.

Include:

- Rename table.
- Add column.
- Drop column.
- Rename column.
- Change column type.
- Set default.
- Drop default.
- Set NOT NULL.
- Drop NOT NULL.
- Modify supported constraints.
- Add or modify comments.

Display generated ALTER TABLE statements before execution.

Do not silently emulate unsupported operations by dropping and recreating tables.

If an operation requires table reconstruction:

- Explain why.
- Display the proposed migration.
- Explain data conversion risks.
- Require explicit confirmation.
- Recommend a backup.
- Use transactions where supported.

Refresh metadata and affected workspace tabs after successful modifications.

---

## 17. Record Editing and Complex Value Inspector

Provide professional data editing functionality.

### 17.1 Record Operations

Support:

- Insert new record.
- Edit individual cell.
- Edit entire record.
- Duplicate record.
- Delete selected records.
- Review pending changes.
- Apply changes.
- Discard changes.

### 17.2 Pending Changes

Track:

- Original values.
- Modified values.
- Inserted records.
- Deleted records.
- Validation errors.

Highlight modified cells and rows.

Provide generated SQL previews.

Apply related changes in transactions where appropriate.

### 17.3 Safe Record Identification

Only allow row-level updates and deletes when a record can be identified reliably.

Use:

- Primary key.
- Composite primary key.
- Suitable unique key.

Do not use visible row numbers or pagination offsets as permanent record identifiers.

If a table lacks a reliable row identifier, disable unsafe editing and explain the limitation.

Detect conflicting changes where practical.

### 17.4 Data Type-Aware Editors

Use appropriate editors for each type:

- Boolean checkbox or selector.
- Numeric input.
- Decimal input preserving precision.
- Date picker.
- Time input.
- Timestamp editor.
- UUID input.
- Multiline text editor.
- JSON editor.
- ARRAY editor.
- LIST editor.
- STRUCT editor.
- MAP editor.
- ENUM selector.
- UNION editor.
- BLOB inspector.

### 17.5 ARRAY and LIST Value Editor

Provide a dedicated expandable collection editor.

Support:

- Add element.
- Edit element.
- Remove element.
- Reorder elements.
- Duplicate element.
- Set element to NULL where permitted.
- Clear collection.
- Set entire collection to NULL.
- Paste JSON-style values.
- Copy collection.
- Nested collection editing.

For fixed-length ARRAY values:

- Display the required length.
- Validate the exact number of elements.
- Validate multidimensional shapes.
- Prevent saving invalid array dimensions.

For LIST values:

- Allow variable numbers of elements.
- Support empty lists.

Clearly distinguish:

```text
NULL
[]
[NULL]
[1, 2, 3]
```

Preserve element types and numeric precision.

### 17.6 STRUCT Value Editor

Display STRUCT values as editable named fields.

Support recursive editing of nested fields.

Display:

- Field name.
- Field type.
- Current value.
- NULL state.
- Validation errors.

### 17.7 MAP Value Editor

Display MAP values as key-value rows.

Support:

- Add entry.
- Edit key.
- Edit value.
- Remove entry.
- Validate duplicate keys.
- Validate key constraints.
- Edit nested values.

### 17.8 JSON Editor

Provide:

- Syntax highlighting.
- JSON formatting.
- Validation.
- Tree view.
- Raw JSON view.
- Copy JSON.
- Expand and collapse nodes.

### 17.9 Complex Value Inspector

For ARRAY, LIST, STRUCT, MAP, UNION, JSON, and other nested values, provide a dedicated inspector panel or dialog.

Include:

- Tree view.
- Raw representation.
- Type information.
- Element count.
- Nested structure.
- Copy value.
- Download value.
- Edit value where permitted.

Avoid expanding extremely large collections automatically.

Provide bounded previews and lazy expansion where practical.

---

## 18. SQL Query Workspace

Implement an advanced SQL development environment using Monaco Editor.

Users must be able to open multiple independent SQL query tabs.

### 18.1 SQL Editor Features

Include:

- SQL syntax highlighting.
- DuckDB-specific keyword support.
- Line numbers.
- Automatic indentation.
- Bracket matching.
- Code folding.
- Multiple cursors.
- Find and replace.
- Undo and redo.
- SQL formatting.
- Keyword autocomplete.
- Schema autocomplete.
- Table autocomplete.
- Column autocomplete.
- Function autocomplete.
- SQL snippets.
- Error highlighting where available.
- Configurable font size.
- Word wrapping.
- Full-screen mode.

### 18.2 Intelligent Autocomplete

Retrieve metadata dynamically.

Support:

- Available schemas.
- Tables.
- Views.
- Columns.
- Data types.
- Functions.
- Macros.
- SQL keywords.
- Table aliases where practical.

Cache autocomplete metadata.

Invalidate the cache following relevant DDL changes.

### 18.3 Query Toolbar

Include:

- Execute all statements.
- Execute selected SQL.
- Execute current statement.
- Stop query.
- Format SQL.
- Clear editor.
- Save query.
- Open SQL file.
- Download SQL file.
- Explain query.
- Explain analyze.
- Query history.
- Transaction controls.
- Toggle results panel.
- Full-screen editor.

Clearly distinguish EXPLAIN from EXPLAIN ANALYZE because EXPLAIN ANALYZE executes the underlying statement.

### 18.4 Keyboard Shortcuts

Support:

- Ctrl/Cmd + Enter: Execute selected or current statement.
- Ctrl/Cmd + Shift + Enter: Execute all statements.
- Ctrl/Cmd + Shift + F: Format SQL.
- Ctrl/Cmd + S: Save SQL.
- Ctrl/Cmd + Alt + N: New SQL query tab.
- Escape: Dismiss applicable menus or dialogs.

Provide a keyboard shortcut reference dialog.

Avoid overriding important browser shortcuts unnecessarily.

### 18.5 SQL Templates

Provide useful templates for:

- SELECT.
- INSERT.
- UPDATE.
- DELETE.
- CREATE TABLE.
- ALTER TABLE.
- CREATE VIEW.
- CREATE SCHEMA.
- COPY.
- CHECKPOINT.
- EXPLAIN.
- ARRAY and LIST operations.
- JSON operations.
- Window functions.
- Common table expressions.

Templates must be editable and must not execute automatically.

---

## 19. Multiple SQL Statement Execution

Support executing multiple SQL statements in a single SQL editor.

Example:

```sql
CREATE SCHEMA IF NOT EXISTS analytics;

CREATE TABLE IF NOT EXISTS analytics.sales (
    id BIGINT,
    amount DECIMAL(12, 2),
    tags VARCHAR[]
);

INSERT INTO analytics.sales
VALUES
    (1, 500, ['online', 'retail']),
    (2, 800, ['wholesale']);

SELECT * FROM analytics.sales;

SELECT COUNT(*) FROM analytics.sales;
```

### 19.1 Statement Extraction

Do not split SQL using a simple semicolon string split.

Use DuckDB-compatible native statement extraction or a suitable SQL parser.

Correctly handle:

- Semicolons inside string literals.
- Quoted identifiers.
- SQL comments.
- Multiline statements.
- Nested expressions.
- Explicit transactions.
- Supported DuckDB SQL syntax.

### 19.2 Execution Modes

Provide:

- Stop on first error.
- Continue on error.
- Execute within a transaction when compatible.
- Explicit transaction control.

Execute statements sequentially in their original order.

Use the same query-session connection where necessary.

Respect transaction state.

Do not blindly continue after transaction-aborting errors.

### 19.3 Transaction Controls

Support:

- Begin transaction.
- Commit.
- Rollback.
- Transaction status indicator.

Do not return a connection with an active transaction to the general connection pool.

Handle session expiration and tab closure safely.

### 19.4 Multiple Result Sections

Every executed statement must have its own result section.

Display all results vertically in execution order below the SQL editor.

Do not replace earlier statement results when subsequent statements complete.

Example:

```text
Statement 1 — CREATE SCHEMA
Success | 12 ms

Statement 2 — CREATE TABLE
Success | 18 ms

Statement 3 — INSERT
Success | 2 rows affected | 24 ms

Statement 4 — SELECT
Success | 2 rows returned | 8 ms
[Result Grid]

Statement 5 — SELECT COUNT(*)
Success | 1 row returned | 3 ms
[Result Grid]
```

Each result section should contain:

- Statement number.
- Executed SQL.
- Execution status.
- Execution duration.
- Returned row count.
- Affected row count when reliably available.
- Result grid.
- Command message.
- Error details.
- Expand and collapse.
- Copy result.
- Export result.
- Independent pagination.

Provide:

- Expand all results.
- Collapse all results.
- Clear results.
- Search results where practical.
- Jump to result section.

---

## 20. Query Result Pagination and Memory Protection

SQL query results should use client-side pagination for bounded result sets.

### 20.1 Client-Side Pagination

Support:

- 25 rows.
- 50 rows.
- 100 rows.
- 250 rows.
- 500 rows.

Each result set must maintain independent pagination state.

### 20.2 Result Limits

Never load unlimited query results into Node.js or browser memory.

Enforce:

- Maximum result rows.
- Maximum result response size.
- Maximum result cache size per session.
- Result retention timeout.
- Bounded concurrent result fetching.

Use native streaming or chunked fetching where supported.

Avoid materializing a complete result merely to discard excess rows.

When a result exceeds the configured limit:

- Display a truncation warning.
- Display the number of rows actually retrieved.
- Do not claim that retrieved rows represent the complete result.
- Offer a compatible streaming export.
- Allow the user to refine the SQL.

Do not automatically append LIMIT to arbitrary SQL statements in ways that change their semantics.

Do not silently re-execute arbitrary SQL for export because it may contain side effects or produce different results.

### 20.3 Result Cleanup

Clean up result caches when:

- A query tab is closed.
- A session expires.
- A user logs out.
- The configured retention period expires.
- Memory limits are reached.

Use predictable eviction behavior.

---

## 21. Query Execution Manager

Create a dedicated `QueryManager`.

Every query execution must have a unique ID.

Track:

- Query ID.
- Query session ID.
- Workspace tab ID.
- Statement index.
- SQL statement.
- Start timestamp.
- End timestamp.
- Duration.
- Connection ownership.
- Execution status.
- Cancellation state.
- Error information.
- Returned rows.
- Affected rows where available.

### Supported Statuses

- Queued.
- Running.
- Completed.
- Failed.
- Cancelled.
- Timed out.

### Query Scheduling

Implement:

- Configurable concurrency.
- Bounded queues.
- Backpressure.
- Query timeouts.
- Query-session isolation.
- Safe cancellation.
- Resource cleanup.

Use native query interruption when supported.

Do not simulate cancellation by merely hiding the loading indicator.

Ensure that cancellation affects only the intended query connection.

If cancellation is unavailable for a particular operation, report that limitation accurately.

### Active Queries Panel

Display:

- Query ID.
- SQL preview.
- Start time.
- Running duration.
- Status.
- Query tab.
- Cancel action.

Allow inspecting and cancelling eligible operations.

---

## 22. Query History and Saved Queries

Create a searchable query history workspace.

### Query History

Display:

- SQL statement.
- Execution timestamp.
- Execution duration.
- Schema.
- Status.
- Returned row count.
- Affected row count.
- Error summary.

Support:

- Search history.
- Filter successful queries.
- Filter failed queries.
- Filter by date.
- Filter by schema.
- Re-execute query.
- Open in new tab.
- Copy SQL.
- Delete history entry.
- Clear history.

### Saved Queries

Allow saving SQL with:

- Query name.
- Description.
- Folder.
- Tags.
- SQL content.
- Created timestamp.
- Updated timestamp.

Support:

- Create folders.
- Rename folders.
- Search saved queries.
- Edit query.
- Duplicate query.
- Delete query.
- Export saved queries.
- Import saved queries.

Store application metadata separately from the managed DuckDB database.

Use a durable local metadata store with bounded retention.

Do not create internal application tables in the managed database unless explicitly requested.

Warn that SQL history may contain sensitive information.

Allow disabling query history entirely.

---

## 23. Import Data

Create a professional multi-step import wizard.

### Supported Formats

- CSV.
- TSV.
- JSON.
- NDJSON.
- Parquet.
- Excel where supported through an approved extension.

### 23.1 Import Workflow

1. Select or upload file.
2. Detect file format.
3. Preview sample records.
4. Configure parsing options.
5. Detect column names.
6. Detect data types.
7. Select destination schema.
8. Select existing table or create a new table.
9. Map source columns.
10. Configure type conversion.
11. Configure duplicate handling.
12. Configure invalid record handling.
13. Preview generated SQL.
14. Execute import.
15. Display progress.
16. Display final summary.

### 23.2 Import Configuration

Support:

- Header row.
- Delimiter.
- Quote character.
- Escape character.
- Supported encodings.
- Date format.
- Timestamp format.
- NULL representation.
- Type inference.
- Manual column type overrides.
- Column mapping.
- Append mode.
- Replace mode.
- Create new table.

Require explicit confirmation for destructive replace operations.

### 23.3 Duplicate Handling

Support applicable strategies:

- Reject duplicates.
- Ignore duplicates.
- Update existing records.
- Deduplicate incoming records.
- Select matching key columns.

Handle duplicates within the uploaded file and against existing destination records.

Do not assume a unique constraint exists.

Explain the behavior when no reliable matching key is available.

### 23.4 Invalid Record Handling

Support:

- Stop on first error.
- Reject invalid records and continue where supported.
- Collect rejected records.
- Download rejected-record report.
- Validate required fields.
- Validate type conversions.
- Validate constraints.

Use staging tables and set-based validation where appropriate.

Do not silently discard invalid records.

### 23.5 Complex Type Imports

Support importing ARRAY, LIST, STRUCT, MAP, and JSON values where the source format and DuckDB capabilities permit.

Provide:

- JSON-style collection parsing.
- Nested type mapping.
- Element type conversion.
- Fixed-length array validation.
- Nested field validation.
- Clear rejected-record messages.

Do not silently flatten nested values or lose their structure.

### 23.6 Large File Handling

The import system must support files containing millions of records.

Do not load entire uploaded files into JavaScript arrays.

Use:

- Streaming file uploads.
- Controlled temporary directories.
- DuckDB native file-reading functions.
- Native bulk import.
- Staging tables.
- Set-based SQL transformations.
- Bounded transactions where appropriate.

Clearly distinguish atomic imports from partial-success imports.

### 23.7 Import Summary

Display:

- File name.
- File size.
- Total processed records when known.
- Successfully imported records.
- Rejected records.
- Duplicate records.
- Updated records where applicable.
- Execution duration.
- Error details.
- Download rejected-record report.

Clean up temporary files safely.

---

## 24. Export Data

Support exporting:

- Entire table.
- Filtered table.
- Selected records.
- SQL query results.
- Table structure.
- Object DDL.

### Supported Formats

- CSV.
- TSV.
- JSON.
- NDJSON.
- Parquet.
- SQL INSERT statements where practical.

### Export Configuration

Include:

- Filename.
- File format.
- Selected columns.
- Include headers.
- Delimiter.
- Compression.
- NULL representation.
- Date and timestamp formatting where supported.

### Large Export Handling

Use native DuckDB `COPY` functionality or streaming where appropriate.

Never load an entire large export into Node.js memory.

Provide:

- Progress.
- Cancellation where supported.
- Download status.
- Temporary file cleanup.

Restrict generated files to approved directories.

### Complex Type Export

Preserve ARRAY, LIST, STRUCT, MAP, and JSON structures.

For formats that cannot preserve native nested types:

- Clearly document the representation.
- Use a consistent serialized format.
- Avoid silent data loss.

Provide an optional spreadsheet-safe CSV export mode to mitigate formula injection.

---

## 25. Database Administration Workspace

Create a dedicated administration workspace.

### 25.1 Database Information

Display:

- DuckDB version.
- Database filename.
- Database file size.
- WAL file size.
- Database read-only status.
- Database storage information.
- Schema count.
- Table count.
- View count.
- Index count.
- Configured memory limit.
- Available memory metrics.
- Configured threads.
- Temporary directory usage.
- Available disk space.
- Active connections.
- Active queries.
- Queued queries.
- Last checkpoint.
- Application uptime.

Distinguish configured memory limits from actual process memory consumption.

### 25.2 Administration Actions

Provide:

- Run checkpoint.
- Refresh database information.
- Create backup.
- View backups.
- View database settings.
- View active queries.
- View application logs.
- Run lightweight health check.
- View installed extensions.
- View available extensions.

### 25.3 DuckDB Settings

Display supported database settings with:

- Setting name.
- Current value.
- Default value where available.
- Description.
- Scope.
- Data type.
- Whether modification is permitted.

Allow changing approved settings through validated administrative APIs.

Do not allow arbitrary frontend modification of `.env`.

Clearly indicate settings requiring restart.

### 25.4 Extension Management

Display:

- Extension name.
- Installed status.
- Loaded status.
- Description.
- Version where available.

Allow installation and loading only when explicitly authorized and permitted by configuration.

Do not automatically install unsigned or untrusted extensions.

---

## 26. Backup and Recovery

Create a dedicated `BackupManager`.

### 26.1 Backup Features

Support:

- Manual backups.
- Scheduled backups.
- Backup retention.
- Backup history.
- Backup verification.
- Backup download.
- Backup deletion.

Display:

- Backup ID.
- Backup name.
- Backup type.
- Creation timestamp.
- File size.
- Duration.
- Verification status.
- Backup status.
- Error information.

### 26.2 Backup Consistency

Use a backup strategy supported by DuckDB.

For physical database backups:

- Coordinate database quiescence.
- Prevent conflicting writes.
- Complete required checkpoints.
- Close connections or the database instance where necessary.
- Copy only when the database is in an appropriate consistent state.

Alternatively, support logical database exports.

Clearly distinguish physical backups from logical backups.

Do not assume that copying a live database file is safe.

### 26.3 Backup Verification

Where practical:

- Open physical backups independently in read-only mode.
- Perform basic metadata and data checks.
- Verify logical backup restoration using a disposable database.
- Record verification results.

Do not claim that a basic verification proves complete database integrity.

### 26.4 Restore Workflow

Restore operations must:

- Require explicit confirmation.
- Verify the selected backup.
- Preserve the existing database.
- Stop conflicting operations.
- Use a controlled maintenance workflow.
- Provide rollback instructions.
- Avoid overwriting the active database while it is open.

Never automatically restore over a damaged database without administrator approval.

### 26.5 Backup Retention

Automatically remove expired backups according to configured retention.

Do not delete the last verified backup merely because a newer backup attempt failed.

Recommend storing important backups on separate storage.

---

## 27. Database Storage and Performance Inspection

Provide a database inspection workspace.

Where supported, display:

- Table storage information.
- Row groups.
- Column segments.
- Compression information.
- Column statistics.
- Estimated cardinality.
- Index information.
- Temporary storage usage.
- Database block information.

Use supported DuckDB functions and pragmas.

Do not fabricate unavailable metrics.

Provide a manual refresh for expensive inspection operations.

### Query Execution Plans

Support:

- EXPLAIN.
- EXPLAIN ANALYZE.
- Text execution plan.
- Structured execution plan where supported.
- Operator tree visualization where practical.
- Operator timing.
- Estimated and actual cardinality where available.

Do not present estimated values as measured values.

---

## 28. Notifications and Operation Feedback

Implement a centralized notification system.

Support:

- Success.
- Information.
- Warning.
- Error.
- Progress.

Examples:

- Schema created successfully.
- Query completed in 124 ms.
- Checkpoint completed successfully.
- Database busy; checkpoint deferred.
- Query cancelled.
- Import completed with rejected records.
- Session expired.
- Backup verification failed.

Long-running operations should display persistent progress notifications.

Do not display fabricated percentage progress.

Use indeterminate progress when accurate progress is unavailable.

Provide a notification history panel.

---

## 29. Real-Time Application Events

Use Server-Sent Events for real-time updates.

Supported event categories:

- Query queued.
- Query started.
- Query completed.
- Query failed.
- Query cancelled.
- Import progress.
- Export progress.
- Backup progress.
- Checkpoint started.
- Checkpoint completed.
- Checkpoint failed.
- Database status changed.
- Metadata invalidated.
- Application shutting down.

Authenticate event connections.

Isolate session-specific events.

Provide reconnection behavior.

Do not create duplicate event subscriptions after reconnecting.

---

## 30. REST API Architecture

Use a consistent versioned API under `/api/v1`.

### Authentication

```text
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
GET    /api/v1/auth/session
GET    /api/v1/auth/csrf
```

### Database

```text
GET    /api/v1/database/info
GET    /api/v1/database/health
GET    /api/v1/database/settings
PATCH  /api/v1/database/settings
GET    /api/v1/database/storage
GET    /api/v1/database/status
```

### Schemas

```text
GET    /api/v1/schemas
POST   /api/v1/schemas
DELETE /api/v1/schemas/:schema
GET    /api/v1/schemas/:schema/objects
```

### Tables

```text
GET    /api/v1/schemas/:schema/tables
POST   /api/v1/schemas/:schema/tables

GET    /api/v1/schemas/:schema/tables/:table
PATCH  /api/v1/schemas/:schema/tables/:table
DELETE /api/v1/schemas/:schema/tables/:table

GET    /api/v1/schemas/:schema/tables/:table/structure
GET    /api/v1/schemas/:schema/tables/:table/ddl
GET    /api/v1/schemas/:schema/tables/:table/statistics
GET    /api/v1/schemas/:schema/tables/:table/storage

POST   /api/v1/schemas/:schema/tables/:table/data
POST   /api/v1/schemas/:schema/tables/:table/count

POST   /api/v1/schemas/:schema/tables/:table/records
PATCH  /api/v1/schemas/:schema/tables/:table/records
DELETE /api/v1/schemas/:schema/tables/:table/records
```

### Data Types

```text
GET    /api/v1/types
POST   /api/v1/types/validate
GET    /api/v1/types/user-defined
```

### Query Execution

```text
POST   /api/v1/query/execute
GET    /api/v1/query/:queryId/status
GET    /api/v1/query/:queryId/results
POST   /api/v1/query/:queryId/cancel
DELETE /api/v1/query/:queryId/results

GET    /api/v1/query/active
GET    /api/v1/query/history
DELETE /api/v1/query/history

POST   /api/v1/query/explain
POST   /api/v1/query/format
```

### Query Sessions

```text
POST   /api/v1/query-sessions
GET    /api/v1/query-sessions/:sessionId
DELETE /api/v1/query-sessions/:sessionId

POST   /api/v1/query-sessions/:sessionId/begin
POST   /api/v1/query-sessions/:sessionId/commit
POST   /api/v1/query-sessions/:sessionId/rollback
```

### Saved Queries

```text
GET    /api/v1/saved-queries
POST   /api/v1/saved-queries
PATCH  /api/v1/saved-queries/:id
DELETE /api/v1/saved-queries/:id
```

### Checkpoints

```text
POST   /api/v1/checkpoint
GET    /api/v1/checkpoint/status
GET    /api/v1/checkpoint/history
```

### Import

```text
POST   /api/v1/import/upload
POST   /api/v1/import/preview
POST   /api/v1/import/validate
POST   /api/v1/import/execute

GET    /api/v1/import/:jobId/status
POST   /api/v1/import/:jobId/cancel
GET    /api/v1/import/:jobId/rejected-records
```

### Export

```text
POST   /api/v1/export
GET    /api/v1/export/:jobId/status
POST   /api/v1/export/:jobId/cancel
GET    /api/v1/export/:jobId/download
```

### Backups

```text
GET    /api/v1/backups
POST   /api/v1/backups
GET    /api/v1/backups/:backupId
GET    /api/v1/backups/:backupId/download
POST   /api/v1/backups/:backupId/verify
DELETE /api/v1/backups/:backupId
```

### Extensions

```text
GET    /api/v1/extensions
POST   /api/v1/extensions/install
POST   /api/v1/extensions/load
```

### Application Events

```text
GET    /api/v1/events
```

### Standard Success Response

```json
{
    "success": true,
    "data": {},
    "meta": {
        "requestId": "unique-request-id",
        "durationMs": 125
    }
}
```

### Standard Error Response

```json
{
    "success": false,
    "error": {
        "code": "QUERY_EXECUTION_FAILED",
        "message": "Unable to execute SQL statement",
        "details": {}
    }
}
```

Use appropriate HTTP status codes.

Streaming downloads and event endpoints may use specialized response formats.

Register static routes before conflicting parameterized routes.

---

## 31. DuckDB Data Type Serialization

Create a centralized `ResultSerializer`.

DuckDB supports data types that cannot be safely serialized using standard JavaScript JSON serialization.

Correctly handle:

- BIGINT.
- HUGEINT.
- UBIGINT.
- UHUGEINT.
- BIGNUM.
- DECIMAL.
- DATE.
- TIME.
- TIMESTAMP.
- TIMESTAMPTZ.
- INTERVAL.
- UUID.
- BLOB.
- BIT.
- JSON.
- ARRAY.
- LIST.
- STRUCT.
- MAP.
- ENUM.
- UNION.
- NULL.
- NaN.
- Positive infinity.
- Negative infinity.

### 31.1 Precision Preservation

Do not convert large integers into JavaScript numbers when precision would be lost.

Do not convert precise DECIMAL values into floating-point numbers unnecessarily.

Serialize precision-sensitive values using strings and appropriate type metadata.

### 31.2 Ordered Result Structure

Return ordered column metadata and ordered row arrays.

Example:

```json
{
    "columns": [
        {
            "name": "id",
            "type": "BIGINT"
        },
        {
            "name": "tags",
            "type": "VARCHAR[]"
        },
        {
            "name": "dimensions",
            "type": "DOUBLE[3]"
        },
        {
            "name": "price",
            "type": "DECIMAL(12,2)"
        }
    ],
    "rows": [
        [
            "9007199254740993",
            ["fashion", "clothing"],
            [10.5, 20.5, 30.5],
            "1499.99"
        ]
    ]
}
```

Do not rely exclusively on JavaScript object keys because arbitrary SQL queries may return duplicate column names.

### 31.3 Recursive Type Metadata

Represent nested type metadata recursively.

For example:

```json
{
    "name": "images",
    "type": "LIST",
    "elementType": {
        "type": "STRUCT",
        "fields": [
            {
                "name": "url",
                "type": "VARCHAR"
            },
            {
                "name": "is_primary",
                "type": "BOOLEAN"
            }
        ]
    }
}
```

Preserve fixed ARRAY dimensions separately from variable LIST metadata.

Preserve nested numeric precision.

Represent MAP entries in a way that does not lose non-string key types.

Preserve UNION member identity.

Use safe encoding for binary values.

---

## 32. Recommended Project Structure

```text
duckdb-studio/
├── src/
│   ├── server.ts
│   ├── app.ts
│   ├── config/
│   │   ├── env.ts
│   │   └── database.config.ts
│   ├── database/
│   │   ├── database-manager.ts
│   │   ├── kysely-provider.ts
│   │   ├── duckdb-dialect.ts
│   │   ├── connection-manager.ts
│   │   ├── checkpoint-manager.ts
│   │   ├── query-manager.ts
│   │   ├── query-scheduler.ts
│   │   ├── query-session.ts
│   │   ├── transaction-manager.ts
│   │   ├── metadata-provider.ts
│   │   ├── type-registry.ts
│   │   ├── type-validator.ts
│   │   └── result-serializer.ts
│   ├── controllers/
│   ├── routes/
│   ├── services/
│   │   ├── auth.service.ts
│   │   ├── schema.service.ts
│   │   ├── table.service.ts
│   │   ├── record.service.ts
│   │   ├── query.service.ts
│   │   ├── import.service.ts
│   │   ├── export.service.ts
│   │   ├── backup.service.ts
│   │   ├── history.service.ts
│   │   ├── saved-query.service.ts
│   │   └── extension.service.ts
│   ├── middleware/
│   ├── validators/
│   ├── types/
│   ├── utils/
│   ├── events/
│   └── storage/
├── public/
│   ├── index.html
│   ├── login.html
│   ├── css/
│   │   ├── base.css
│   │   ├── tokens.css
│   │   ├── themes.css
│   │   ├── components.css
│   │   ├── layout.css
│   │   ├── data-grid.css
│   │   └── editor.css
│   ├── js/
│   │   ├── app.js
│   │   ├── api.js
│   │   ├── state.js
│   │   ├── events.js
│   │   ├── components/
│   │   │   ├── dialog.js
│   │   │   ├── dropdown.js
│   │   │   ├── context-menu.js
│   │   │   ├── toast.js
│   │   │   ├── pagination.js
│   │   │   ├── splitter.js
│   │   │   └── data-grid.js
│   │   ├── modules/
│   │   │   ├── explorer.js
│   │   │   ├── workspace.js
│   │   │   ├── tabs.js
│   │   │   ├── table-browser.js
│   │   │   ├── table-designer.js
│   │   │   ├── table-structure.js
│   │   │   ├── type-designer.js
│   │   │   ├── array-editor.js
│   │   │   ├── list-editor.js
│   │   │   ├── struct-editor.js
│   │   │   ├── map-editor.js
│   │   │   ├── json-editor.js
│   │   │   ├── value-inspector.js
│   │   │   ├── record-editor.js
│   │   │   ├── sql-editor.js
│   │   │   ├── query-results.js
│   │   │   ├── query-history.js
│   │   │   ├── schema-manager.js
│   │   │   ├── import-wizard.js
│   │   │   ├── export-manager.js
│   │   │   ├── backup-manager.js
│   │   │   └── database-admin.js
│   │   └── utils/
│   └── assets/
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── reliability/
│   ├── performance/
│   └── e2e/
├── scripts/
├── data/
├── storage/
├── backups/
├── logs/
├── docs/
│   ├── architecture.md
│   ├── api.md
│   ├── database-safety.md
│   ├── deployment.md
│   └── troubleshooting.md
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
├── ecosystem.config.cjs
├── Dockerfile
├── docker-compose.yml
├── AGENTS.md
└── README.md
```

Adjust the structure when necessary, but maintain clear separation of concerns.

Avoid oversized controllers and monolithic frontend JavaScript files.

---

## 33. Performance Requirements

The application must efficiently manage tables containing millions of records.

Implement:

- Server-side table pagination.
- Bounded SQL result fetching.
- Native streaming.
- Streaming imports and exports.
- Metadata caching.
- Efficient DOM rendering.
- Row virtualization where necessary.
- Debounced search.
- Request cancellation.
- Protection against stale API responses.
- Controlled query concurrency.
- Bounded query queues.
- Lazy metadata loading.
- Deferred expensive counts.
- Efficient connection reuse.
- Configurable database memory limits.
- Temporary disk spill configuration.
- Result cache eviction.
- Temporary file cleanup.

Push data-intensive operations into DuckDB.

Never retrieve an entire table merely to perform filtering, sorting, counting, or pagination in JavaScript.

Remember that DuckDB's configured memory limit is not necessarily a hard limit for the complete Node.js process.

Account for:

- JavaScript heap.
- Native driver allocations.
- Query result buffers.
- Import and export buffers.
- Result serialization.
- Browser memory.

Measure actual process memory during performance tests.

---

## 34. Error Handling and Logging

Implement centralized backend error handling.

Handle:

- Invalid SQL.
- Missing schema.
- Missing table.
- Invalid identifier.
- Invalid data type.
- Invalid ARRAY dimensions.
- Invalid nested values.
- Constraint violations.
- Database locking.
- Out-of-memory errors.
- Disk space exhaustion.
- Query timeout.
- Query cancellation.
- Invalid imports.
- Checkpoint failures.
- Backup failures.
- Database initialization failures.
- Authentication failures.
- Session expiration.
- Network interruptions.

Preserve useful DuckDB error information while removing sensitive internal details where appropriate.

### Structured Logging

Include:

- Timestamp.
- Log level.
- Request ID.
- Query ID.
- Operation.
- Duration.
- Error code.
- Error message.

Provide:

- Log rotation.
- Configurable retention.
- Application log viewer.
- Log-level filters.
- Download authorized logs.

Do not log passwords, session tokens, sensitive result values, or complete SQL statements by default.

---

## 35. Settings and Preferences

Create an application settings dialog.

### Appearance

- Light theme.
- Dark theme.
- System theme.
- Grid density.
- Editor font size.
- Interface font size where practical.

### Workspace

- Default schema.
- Default page size.
- Restore workspace.
- Restore SQL drafts.
- Confirm tab closure.
- Show system schemas.
- Show row numbers.
- Default sidebar width.

### SQL Editor

- Word wrapping.
- Autocomplete.
- SQL formatting preferences.
- Default execution mode.
- Query history preferences.
- Result page size.

### Data Display

- Date format.
- Timestamp display timezone.
- NULL display.
- Boolean display.
- Decimal display.
- Complex value preview length.
- ARRAY and LIST preview element count.

Persist non-sensitive preferences locally.

Database-level configuration must use validated administrative APIs.

Do not allow direct frontend modification of the environment file.

---

## 36. Testing Requirements

Provide meaningful automated tests.

### 36.1 Unit Tests

Test:

- Environment validation.
- SQL identifier quoting.
- Result serialization.
- Pagination.
- Filter generation.
- Query statement extraction.
- Checkpoint scheduling.
- Query scheduling.
- Authentication.
- Error normalization.
- Type validation.
- Nested type generation.
- ARRAY dimension validation.
- LIST element validation.
- STRUCT field validation.
- MAP validation.
- Precision preservation.

### 36.2 Integration Tests

Test:

- Database initialization.
- Kysely integration.
- Schema creation.
- Table creation.
- Table browsing.
- Table modification.
- Record insertion.
- Record modification.
- Record deletion.
- Multiple SQL statements.
- Explicit transactions.
- Query cancellation where supported.
- CSV import.
- Data export.
- Manual checkpoint.
- Automatic checkpoint.
- Graceful shutdown.
- Backup creation.
- Backup verification.

### 36.3 Complex Data Type Tests

Create test tables containing:

- Fixed-length ARRAY.
- Multidimensional ARRAY.
- Variable-length LIST.
- Nested LIST.
- STRUCT.
- Nested STRUCT.
- MAP.
- ENUM.
- UNION.
- JSON.
- BLOB.
- Large integers.
- High-precision decimals.

Verify:

- Table creation.
- Metadata retrieval.
- DDL generation.
- Record insertion.
- Record editing.
- Nested value inspection.
- Serialization.
- Import.
- Export.
- NULL handling.
- Empty collection handling.
- Invalid array length rejection.
- Numerical precision preservation.

### 36.4 Reliability Tests

Use disposable test databases only.

Test:

- Restart after committed writes.
- Restart after uncommitted writes.
- Recovery with an existing WAL.
- Repeated graceful restarts.
- Forced process termination.
- Concurrent read and write workloads.
- Checkpoint during active queries.
- Checkpoint during transactions.
- Checkpoint failure and retry.
- Low disk space scenarios where practical.
- Invalid database paths.
- Database lock conflicts.
- Backup failure.
- Session expiration during an active transaction.

Verify behavior against DuckDB's documented durability guarantees.

Never run destructive reliability tests against the user's actual database.

### 36.5 Performance Tests

Test using datasets containing:

- 100,000 records.
- 1 million records.
- 2 million records.
- Larger datasets where resources permit.

Measure:

- Table browsing latency.
- Pagination latency.
- Filter execution time.
- Sort execution time.
- Query execution time.
- Import throughput.
- Export throughput.
- Node.js memory usage.
- Browser rendering performance.
- Checkpoint duration.

Report measured results rather than invented performance claims.

### 36.6 End-to-End Tests

Test:

- Login.
- Logout.
- Session expiration.
- Schema switching.
- Schema creation.
- Explorer refresh.
- Multiple table tabs.
- Multiple SQL tabs.
- Tab reordering.
- Filtering.
- Sorting.
- Pagination.
- Table creation.
- ARRAY and LIST type configuration.
- Nested type configuration.
- Record editing.
- Query execution.
- Multiple result sections.
- Query cancellation.
- Theme switching.
- Workspace restoration.
- Import and export.
- Manual checkpoint.

---

## 37. Deployment

Support:

- Local development.
- Production Node.js deployment.
- PM2 deployment.
- Docker deployment.
- Docker Compose deployment.
- Nginx reverse proxy deployment.

### NPM Commands

```bash
npm install
npm run dev
npm run build
npm start
npm run test
npm run lint
npm run typecheck
```

Provide additional scripts where appropriate:

```bash
npm run test:unit
npm run test:integration
npm run test:reliability
npm run test:performance
npm run test:e2e
npm run generate-password-hash
```

### PM2 Requirements

- Use fork mode.
- Use exactly one instance per writable database file.
- Configure sufficient kill timeout.
- Disable production watch mode.
- Exclude database files.
- Exclude WAL files.
- Exclude temporary files.
- Exclude backup files.
- Exclude log files.
- Document safe restart procedures.

Suggested initial configuration:

```javascript
module.exports = {
    apps: [
        {
            name: 'duckdb-studio',
            script: './dist/server.js',
            exec_mode: 'fork',
            instances: 1,
            watch: false,
            autorestart: true,
            kill_timeout: 45000,
            env: {
                NODE_ENV: 'production'
            }
        }
    ]
};
```

Ensure the PM2 kill timeout exceeds the configured application shutdown timeout.

### Docker Requirements

- Use persistent database volumes.
- Use persistent backup volumes.
- Use persistent metadata volumes.
- Run as a non-root user.
- Configure sufficient stop grace period.
- Provide a health check.
- Avoid multiple replicas accessing the same writable database.
- Do not embed secrets in the Docker image.
- Document appropriate filesystem requirements.

### Nginx Requirements

Provide an example reverse proxy configuration supporting:

- HTTPS.
- Appropriate upload limits.
- Long-running query requests.
- Server-Sent Events.
- Disabled proxy buffering for event streams.
- Appropriate timeouts.
- Secure headers.

---

## 38. Implementation Rules

Follow these rules throughout development:

1. Do not create placeholder buttons.
2. Do not create non-functional UI elements.
3. Do not use mock database data in the completed application.
4. Do not hardcode schema names.
5. Do not hardcode table names.
6. Do not hardcode column definitions.
7. Do not create unnecessary database instances.
8. Do not create unnecessary database connections.
9. Do not load complete large tables into application memory.
10. Do not silently ignore database errors.
11. Do not automatically delete WAL files.
12. Do not silently recreate corrupted databases.
13. Do not introduce unsupported DuckDB syntax.
14. Do not use deprecated database APIs.
15. Do not compromise numeric precision.
16. Do not flatten complex data types unnecessarily.
17. Do not treat ARRAY and LIST as identical data types.
18. Do not execute destructive operations without appropriate confirmation.
19. Do not expose sensitive configuration values.
20. Do not assume checkpointing replaces transactions or backups.
21. Do not fabricate operation progress.
22. Do not fabricate database metrics.
23. Do not simulate query cancellation.
24. Do not use simple semicolon splitting for SQL statements.
25. Do not use displayed row numbers as permanent record identifiers.
26. Do not introduce frontend frameworks.
27. Do not introduce rounded UI components.
28. Do not store sensitive query results in local storage.
29. Do not silently install database extensions.
30. Verify actual DuckDB and Kysely capabilities before implementation.
31. Explain unsupported operations clearly.
32. Keep major components modular and testable.
33. Prioritize reliability, correctness, security, and performance.
34. Maintain consistent enterprise-grade UI quality.
35. Do not claim production readiness without appropriate verification.

---

## 39. Implementation Strategy

Before writing application code:

1. Inspect the existing project directory.
2. Read existing project instructions.
3. Verify available runtime versions.
4. Verify supported DuckDB versions.
5. Verify Kysely compatibility.
6. Inspect the DuckDB dialect implementation.
7. Verify native connection lifecycle APIs.
8. Verify statement extraction APIs.
9. Verify streaming capabilities.
10. Verify cancellation capabilities.
11. Verify transaction behavior.
12. Verify checkpoint behavior.
13. Verify supported data types.
14. Identify technical limitations.
15. Prepare an architecture document.
16. Prepare a phased implementation plan.

Do not make assumptions about undocumented driver behavior.

### Phase 1 — Foundation

Implement:

- Project setup.
- Environment configuration.
- Authentication.
- Database manager.
- Kysely integration.
- Native driver adapter.
- Connection management.
- Query scheduler.
- Checkpoint manager.
- Graceful shutdown.

### Phase 2 — Enterprise UI Foundation

Implement:

- Login page.
- Application shell.
- Design system.
- Light and dark themes.
- Reusable UI components.
- Database explorer.
- Schema management.
- Multi-tab workspace.
- Resizable panels.
- Status bar.

### Phase 3 — Database Browsing

Implement:

- Table metadata.
- Data grid.
- Server-side pagination.
- WHERE filtering.
- ORDER BY sorting.
- Visual filter builder.
- Table structure.
- CREATE TABLE SQL.
- Complex value inspector.

### Phase 4 — Table Designer and Data Editing

Implement:

- Visual table designer.
- Comprehensive DuckDB data type selector.
- ARRAY configuration.
- LIST configuration.
- Recursive STRUCT designer.
- MAP designer.
- ENUM designer.
- UNION designer.
- Custom data type expressions.
- Table modification.
- Record editing.
- Complex value editing.

### Phase 5 — SQL Development

Implement:

- Monaco Editor.
- SQL autocomplete.
- Multiple SQL tabs.
- Multiple statement execution.
- Independent query result sections.
- Client-side result pagination.
- Query cancellation.
- Transaction controls.
- Query history.
- Saved queries.

### Phase 6 — Database Operations

Implement:

- Import wizard.
- Export manager.
- Large file processing.
- Duplicate handling.
- Rejected-record reporting.
- Backup management.
- Administration workspace.
- Storage inspection.
- Extension management.

### Phase 7 — Production Hardening

Implement and verify:

- Security review.
- Performance optimization.
- Reliability tests.
- Automated tests.
- Complex data type tests.
- Large dataset tests.
- PM2 configuration.
- Docker configuration.
- Nginx configuration.
- Documentation.

Complete and verify each phase before moving to the next.

Maintain an implementation checklist showing:

- Completed.
- In progress.
- Pending.
- Blocked.
- Unsupported.

Do not mark a feature completed unless it is implemented and verified.

---

## 40. Acceptance Criteria

The application is considered complete only when the following workflows function correctly.

### Workflow 1 — Database Browsing

- User logs in.
- Available schemas appear.
- User selects a schema.
- Tables appear in the sidebar.
- User refreshes the table list.
- User opens multiple tables.
- Each table opens in its own tab.
- Each table maintains independent state.
- Server-side pagination works.
- Page size changes work.
- WHERE filtering works.
- ORDER BY sorting works.
- CREATE TABLE SQL is available.

### Workflow 2 — SQL Execution

- User opens multiple SQL query tabs.
- Each editor maintains independent SQL.
- User executes selected SQL.
- User executes multiple statements.
- Each statement displays an independent result.
- Earlier results remain visible.
- Client-side pagination works.
- Query cancellation works where supported.
- Errors are displayed accurately.

### Workflow 3 — Complex Table Creation

- User creates a table visually.
- User adds primitive columns.
- User adds a fixed-length ARRAY.
- User adds a variable-length LIST.
- User adds nested STRUCT values.
- User adds MAP and JSON values.
- User previews generated SQL.
- User creates the table.
- Explorer refreshes.
- Table metadata displays correct nested data types.

### Workflow 4 — Complex Record Editing

- User opens a table containing ARRAY and LIST columns.
- User inspects collection values.
- User edits nested elements.
- Invalid fixed-length arrays are rejected.
- Valid values are saved.
- NULL and empty collections remain distinguishable.
- Numeric precision is preserved.

### Workflow 5 — Large Dataset Handling

- User opens a table containing at least 2 million records.
- Only the requested page is retrieved.
- Filtering and sorting execute inside DuckDB.
- Node.js does not load the entire table.
- Browser remains responsive.
- Large query results are bounded.
- Import and export use efficient native or streaming mechanisms.

### Workflow 6 — Database Reliability

- User executes committed writes.
- Automatic checkpoint scheduling operates correctly.
- Manual checkpoint works.
- Active transactions are handled safely.
- Graceful shutdown completes.
- Database reopens successfully.
- Committed data remains available.
- Backup creation and verification work.
- WAL files are never manually deleted.

### Workflow 7 — UI Quality

- All default inputs, buttons, and selects are 36px high.
- All UI components have zero border radius.
- All scrollbars are thin.
- Light and dark themes work.
- Sidebar and panels are resizable.
- Multiple tabs work.
- Dialogs and context menus work.
- Keyboard shortcuts work.
- No placeholder buttons remain.
- No major visual inconsistencies remain.

---

## 41. Final Deliverables

Deliver:

- Complete working source code.
- Fully functional frontend.
- Fully functional backend.
- Kysely and DuckDB integration.
- Centralized database manager.
- Connection manager.
- Query execution manager.
- Transaction management.
- Automatic checkpoint manager.
- Authentication system.
- Schema management.
- Database explorer.
- Multi-tab workspace.
- Advanced data grid.
- Visual table designer.
- Comprehensive DuckDB data type support.
- ARRAY and LIST configuration.
- Recursive nested type designer.
- Complex value editors.
- SQL editor.
- Multiple query result sections.
- Query history.
- Saved queries.
- Import functionality.
- Export functionality.
- Backup functionality.
- Administration workspace.
- Environment configuration template.
- Automated tests.
- Reliability tests.
- Performance tests.
- PM2 configuration.
- Docker configuration.
- Docker Compose configuration.
- Nginx configuration.
- Detailed README.
- API documentation.
- Architecture documentation.
- Database safety documentation.
- Troubleshooting guide.
- Project-specific AGENTS.md.

The README must explain:

- Installation.
- Environment configuration.
- Authentication setup.
- Database initialization.
- Application startup.
- Production deployment.
- Safe restart procedures.
- Checkpoint management.
- Database ownership restrictions.
- Backup procedures.
- Recovery procedures.
- Supported data types.
- Known limitations.
- Troubleshooting.

---

## 42. Final Development Instructions

Build the actual working application.

Do not stop after producing:

- Architecture diagrams.
- Implementation plans.
- Static HTML mockups.
- Placeholder APIs.
- Sample components.
- Mock database responses.

Implement the complete functionality using real DuckDB operations.

Run available tests.

Fix discovered issues.

Verify critical workflows.

Report:

- Implemented features.
- Test results.
- Performance measurements.
- Security considerations.
- Unsupported features.
- Remaining limitations.
- Any architectural decisions that differ from this specification.

The final application should look and behave like a polished, professional, enterprise-grade DuckDB management studio that developers can use as their primary database administration and SQL development tool.
