# Verification

## Automated checks

- `npm ci`, `npm run lint`, and `npm run build` passed with the pinned dependencies. The asset build checks that the Monaco bundle uses the patched DOMPurify package.
- `npm test` passed 19 unit, integration, and reliability tests. `npm run test:e2e` passed two Chrome workflows against disposable databases. `npm audit --omit=dev` reported zero known advisories at verification time.
- After simplifying the login configuration to require `AUTH_PASSWORD`, lint and all 19 automated tests passed again, including authentication and missing-password validation.
- After automating the session key and removing the failed-login lockout, lint and all 19 automated tests passed. The HTTP integration tests confirm successful sign-in immediately after ten incorrect passwords and invalidation of previous sessions after restart.
- After internalizing the session duration and protocol-sensitive cookie settings, lint, all 19 automated tests, and both browser workflows passed. The HTTP tests verify the 12-hour cookie lifetime and HTTP versus forwarded HTTPS cookie and security headers.
- After removing CDN configuration, lint, all 19 automated tests, and both browser workflows passed. The workspace test blocks external network requests and verifies the locally served Tailwind stylesheet, Font Awesome stylesheets, and icon font.
- After switching the managed database to DuckDB's native external-access and extension defaults, lint, all 19 automated tests, and both browser workflows passed. The HTTP integration test reads a file outside the staging directories and checks that external access, community extensions, automatic installation, and automatic loading are enabled, with unsigned extensions disabled.
- After widening the table designer and standardizing dialog headers, lint and both browser workflows passed. The desktop workspace test verifies single-row column controls at 1280px, wrapping at 800px, expandable expression fields, a 10px dialog top offset, a stationary header while scrolling, and dismissal through the header's close icon.
- After compacting the column options, lint and both browser workflows passed. The workspace scenario verifies grouped controls under 165px wide, constraint toggle states, expression expansion and configuration state, and the default expression in the generated SQL.
- After compacting the type parameters and action icons, lint and both browser workflows passed. The workspace scenario verifies 32px square icon buttons, disabled states, duplication and reordering of a typed column, removal, inline ARRAY parameters at 1280px, and wrapping without horizontal overflow at 800px.
- After adding legend-style input labels and compacting the table options, lint and both browser workflows passed. The workspace scenario verifies that the labels align with the control borders and the table name and If not exists checkbox share a row.
- After standardizing interface labels and short headings in title case, lint and both browser workflows passed. The workspace scenario verifies 500-weight legend labels and the updated accessible control names.
- After moving the Create Table SQL preview to a dialog, lint and both browser workflows passed. The workspace scenario verifies the absence of an inline preview, generated SQL in the compact dialog, both dismissal controls, and renewed validation after editing a column.
- After reserving Array Length and Element Type on all column rows, lint and both browser workflows passed. The workspace scenario verifies identical field positions and widths, empty disabled slots for scalar and DECIMAL types, correct ARRAY and LIST controls, and editable nested collection types.
- After replacing the column borders with row numbers, lint and both browser workflows passed. The workspace scenario verifies the numbered gutter, compact row height, field alignment, reordering, duplication, removal, and responsive wrapping.
- After left-aligning the row numbers and appending periods, lint and both browser workflows passed.
- After moving the row numbers into Column Name legends, lint and both browser workflows passed. The workspace scenario verifies the numbered legends, the absence of a separate number gutter, and correct numbering after reordering and duplication.
- After prefilling the ID primary key and moving expressions into a compact dialog, lint, all 19 automated tests, and both browser workflows passed. Native tests verify schema-local sequence binding, preview without catalog changes, existing sequence reuse, rollback on failed table creation, and IF NOT EXISTS behavior. The workspace verifies editable popup fields, generated SQL, and insertion with an automatically assigned ID.
- After reusing the column parameter slots for DECIMAL, MAP, named, and custom types, lint and both browser workflows passed. The workspace scenario verifies inline DECIMAL precision and scale, invalid-pair rejection, valid generated SQL, aligned MAP selectors, and visibility of named/custom type inputs.
- After replacing active SQLite persistence and locking with native DuckDB, lint and all 20 automated tests passed, including the Windows WAL ownership guard, legacy metadata conversion, durable query history, per-user saved queries, and transaction handling. Both browser workflows passed without the SQLite warning on clean startup. The workspace and browser API verify aligned WHERE/ORDER BY fields, actual SQL and bound parameters, and compact record action icons.
- The simplified sidebar and table headers passed both browser workflows. The workspace verifies plain object group headings, absence of nested sidebar column lists, sequence visibility, and column-name-only table Data headers.
- After compacting table selection and filters and reducing sidebar headings, lint and both browser workflows passed. The workspace verifies 11px uppercase accent headings, reduced object indentation, legend-label alignment, a narrower ORDER BY field, vertically centered selection cells, and a narrow first checkbox column with no row-number or visible Actions heading.
- After replacing the inline executed SQL with Show Query, lint and both browser workflows passed. The workspace verifies the compact dialog, updated SQL and parameters after filtering, both dismissal controls, and a restart message when an older backend does not supply query details.
- After displaying copyable SQL literals in Show Query, all 21 automated tests and both browser workflows passed. The tests verify safe substitution, equivalent filtered results when the displayed statement is executed by DuckDB, literal pagination values, and copying the complete displayed statement.
- The simplified header passed lint and both browser workflows. The workspace verifies the boxed D logo, settings icon, white light-theme background and bottom border, dark-theme surface, and readiness in the footer.
- The merged header passed lint and both browser workflows. The workspace verifies that the 44px desktop header contains the schema selector, query action, and account controls with no separate toolbar.
- The 32px logo and relocated explorer toggle passed lint and both browser workflows. The workspace verifies that collapsing leaves an accessible 40px rail, keyboard expansion restores the resized sidebar width, and focus remains on the toggle.
- After updating the dialog headers and adding locally hosted Inter, lint, all 21 automated tests, and both browser workflows passed. The workspace verifies the font downloads and loads from the local server, and dialog headers use the correct light and dark surfaces.
- The combined Sign Out (username) text action passed lint and both browser workflows. The workspace verifies its borderless transparent styling and successful logout.
- The purple light and dark palettes, 1px focus outlines, color-coded record actions, and neutral SQL query header control passed lint and both browser workflows. The workspace verifies focused inputs and selects, button and status bar colors, Monaco's dark surface, and all three record action colors in both themes.
- Session-scoped workspace caching passed lint and both browser workflows. The workspace verifies selected-tab and optional draft restoration on reload, removal of the cache at sign-out, a clean workspace on the next login, and preservation of theme preferences.
- The simplified record deletion dialog passed lint and both browser workflows. The workspace verifies the single-record confirmation, cancellation without deletion, and confirmed deletion of multiple selected records without typing a table name.
- The bordered settings icon passed lint and both browser workflows. The workspace verifies its 32px square size and 1px border.
- The PM2 configuration passed Node's syntax check. The Compose example parsed as YAML and retains four named volumes with a 45-second stop grace period.

| Acceptance workflow | Evidence |
| --- | --- |
| Database browsing | [Catalog and browser tests](../tests/integration/table-browser.test.js) exercise quoted identifiers, typed metadata, exact counts, sorting, WHERE clauses, nested visual filters, and rejection of clauses that escape the browse query. |
| SQL execution | [Foundation](../tests/integration/foundation.test.js) and [driver tests](../tests/reliability/native-driver.test.js) cover owned HTTP/SSE sessions, separate statement extraction, syntax errors, stream closure, and targeted native cancellation. |
| Complex table creation | [Designer tests](../tests/integration/designer-records.test.js) cover nested arrays, lists, structures, maps, enums, unions, and DuckDB-validated custom type expressions. The Chrome workspace scenario creates a table through the designer. |
| Complex record editing | The designer tests verify exact BIGINT and DECIMAL, nested values, the distinction between NULL and empty lists, fixed-length validation, stable key use, and transactional rollback. |
| Large dataset handling | The native transfer and page benchmarks below exercise up to two million rows. The Chrome scale scenario verifies that only 100 data rows are rendered per page. |
| Database reliability | [Database manager tests](../tests/reliability/database-manager.test.js) cover graceful and forced restarts, WAL replay, lock conflicts, transaction-scoped writes, checkpoint deferral, retry, and read-only reopen. [Operations](../tests/integration/operations.test.js) verifies import and rejected-record reports, selected exports, backups, and restore staging. |
| UI quality | [Chrome workspace tests](../tests/e2e/workspace.spec.js) exercise login/logout, schema creation, Monaco, independent tabs, visual filters, nested inspection, fixed ARRAY editing, ALTER TABLE, import/export, a verified backup, dark theme, 32px controls, 2px corners, and keyboard resizing. A desktop screenshot was reviewed for layout and column alignment. |

## Measured large-data run

Windows, Node.js 24.11.1, DuckDB Node API 2.0.1-r.1, four DuckDB threads, 2 GB configured DuckDB memory limit. The `npm run test:performance` script uses a three-column synthetic dataset and timed loopback HTTP requests. Page times are the median of five runs after a warm-up. CSV import includes upload and execution, and export includes writing the file and polling for completion. Peak RSS is cumulative for the full benchmark process.

| Rows | First page | Filtered & sorted page | Aggregate query | CSV import | CSV export | Checkpoint | Peak RSS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100,000 | 11.1 ms | 8.5 ms | 11.6 ms | 125.0 ms | 37.0 ms | 44.1 ms | 149.4 MiB |
| 1,000,000 | 7.9 ms | 12.2 ms | 8.9 ms | 489.3 ms | 108.9 ms | 157.4 ms | 213.3 MiB |
| 2,000,000 | 15.2 ms | 15.0 ms | 32.2 ms | 948.3 ms | 164.8 ms | 190.1 ms | 280.0 MiB |

These measurements describe this host and fixture. Tables with wider rows, higher-cardinality sorts, and concurrent traffic need separate measurements.

The final Chrome run rendered one 100-row page from a two-million-row table in 217.5 ms, then rendered the sorted and filtered 100-row page in 159.0 ms. The check measured from the Playwright click through a visible result and confirmed that the DOM held only 100 data rows on each page.

## Runtime considerations

- Normal Studio startup and operation use native DuckDB for the ownership guard and metadata without loading Node's experimental SQLite module. An existing legacy SQLite metadata file is read once during upgrade, and the source is preserved.
- Docker, Docker Compose, and Nginx binaries were unavailable on the Windows validation host. Their configuration examples need a deployment smoke test on a host with those runtimes.
- External users connecting directly to the managed DuckDB file can bypass Studio's application ownership lock. Keep the database under one writable owner.
- DuckDB 2.0.1 reported that `ALTER SCHEMA` is unsupported in a native probe. Temporary tables live in their SQL tab session. Excel sources require the DuckDB Excel extension.
