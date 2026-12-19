# DuckDB Studio UI design

![Supplied DuckDB Studio table workspace mockup](reference/workspace.png)

Use the mockup as the visual direction. Keep its compact proportions, subdued borders, and clear active states. Use a white header in the light theme, a dark purple surface in the dark theme, and a purple status bar. The shown schema, rows, and status values are examples. Load their equivalents from the application's live state.

## Workspace

| Area | Design |
| --- | --- |
| Header | 32px boxed D app mark, schema selector, schema and SQL query creation, history, saved queries, import, and administration. Use neutral header controls, including the SQL query action. Display the account as a borderless Sign Out (username) text action beside the 32px bordered settings icon button on the right. Use one compact row on desktop with wrapping on narrower screens, a themed surface, and a bottom border. |
| Left explorer | Resizable sidebar with search, active-object selection, and always-visible object lists under 11px uppercase accent-colored headings. Put the collapse action in the explorer heading and keep it accessible in a narrow sidebar rail when collapsed. Align the group headings and objects to the same left margin. Column details are available in Structure. |
| Workspace | Horizontal table, SQL, and operation tabs. Preserve each tab's object identity, scroll position, filters, editor state, and results. Indicate unsaved, running, and error states. |
| Table view | Context actions and Data, Structure, Constraints, Indexes, DDL, and Statistics views. Keep legend-labeled WHERE and ORDER BY on a single row when space permits, with a wider WHERE field. Show the executed statement with its parameters safely rendered as SQL literals in a compact Show Query dialog with a Copy SQL button. Put page controls below the grid. Center cells vertically, put checkboxes in a narrow first column when selection is available, and leave the trailing icon-action heading blank. Use column names alone in Data grid headings and expandable typed value previews. |
| SQL view | Tab-local Monaco editor, execution and transaction controls, and a resizable results pane. Show each executed statement in a separate ordered section, with independent pagination for returned rows. |
| Status bar | Show readiness, connection interruptions, read-only state, active/queued queries, database/WAL size, configured memory limit, last checkpoint, and relevant operation state. |

Keep panel scrolling local to the explorer, grid, editor, and results. Use keyboard-accessible splitters, tab overflow, panel collapse, and focused full-screen views where appropriate.

## Components and tokens

- Use 32px default button, input, select, and toolbar controls with 2px corner radius. Keep rows roughly 28–32px at default grid density and scrollbars thin. Use CSS custom properties for dimensions, colors, borders, and focus styling.
- Use locally served Inter for interface text, and monospace fonts for SQL and code.
- Give the Create table dialog nearly the full viewport width. Keep each column's name, type selector, constraints, expression toggle, and actions on one line when space permits, with nested type fields expanding below.
- Start new table definitions with a non-null `id` BIGINT primary key and `nextval('id_seq')` as its default expression. Keep the preset editable.
- Use compact grouped column options labeled NULL, PK, UQ, and ƒx, with visible selection states and descriptive accessible labels. Open the default and generated expression inputs in a compact ƒx dialog.
- Use square icon buttons with descriptive accessible labels and titles for column reordering, duplication, and removal. Keep numeric type parameters and scalar collection element selectors inline when space permits.
- Reserve two aligned parameter fields on every column row. Use Array Length and Element Type for arrays and lists, Precision, Scale (a comma-separated pair) for DECIMAL, Key Type and Value Type for MAP, and the appropriate fields for named and custom types. Leave unavailable fields blank and disabled, with recursive and multiline type parameters shown beneath that row.
- Use an unboxed column row with the row number in the Column Name legend (for example, `1. Column Name`). Keep expanded type parameters aligned beneath the row's fields.
- Place compact legend-style labels on input and select borders in the table designer. Keep the table name and If not exists option on a shared row.
- Show generated CREATE TABLE SQL in a compact preview dialog opened by Preview SQL.
- Use title case for interface labels and short headings, and medium font weight (500) for legend-style labels. Preserve the original casing of identifiers, SQL, and values.
- Position application dialogs 10px from the top of the viewport. Use the theme surface for the header (white in the light theme) with a bottom border. Keep each heading and right-aligned close icon visible while the dialog body scrolls.
- Use a purple theme for active tabs, primary actions, selection, and dark surfaces. Use a 1px focus outline on controls. Give row action icons purple (Edit), blue (Duplicate), and red (Delete) colors with theme-appropriate contrast. Support light, dark, and system themes across Monaco, scrollbars, dialogs, menus, and grids.
- Use reusable HTML and vanilla JavaScript components with Tailwind CSS and Font Awesome. Serve the pinned frontend dependencies and generated assets locally for offline deployments.
- Provide accessible labels, visible focus, keyboard navigation, dialog focus trapping and restoration, Escape dismissal, and assistive-technology announcements for errors and status updates.
- Keep loading, empty, disabled, and error states actionable. Use indeterminate progress when measurements are unavailable. Confirm destructive operations in accessible application dialogs with the affected object and generated SQL where applicable.
- Confirm record deletion with the affected table name, record count, Cancel and Delete actions. Submit the selected record keys only when the user confirms.
- Persist non-sensitive preferences such as theme, pane widths, and grid density. Restore workspace tabs and optional SQL drafts within the active authenticated session. Clear the cached workspace on sign-out or session expiry. Keep credentials and sensitive result sets out of local storage.

See the [original brief](reference/product-brief.md) for the full interaction inventory, shortcuts, editor workflows, and UI acceptance criteria.
