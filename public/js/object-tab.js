import { api } from './api.js';
import { element, dataGrid, iconAction, inspectValue, downloadText, legendLabel, showDialog } from './dom.js';
import { editVisualFilter } from './visual-filter.js';
import { deleteRecords, editRecord } from './record-editor.js';
import { showExport } from './transfers.js';
import { alterTable, removeTable } from './alter-table.js';
import { adminDataPane } from './admin-pane.js';
import { sqlWithParameters } from './sql-statements.js';

const moneyless = (value) => new Intl.NumberFormat().format(value);

export function objectTab(
  schema,
  object,
  { pageSize: defaultSize = 100, maxPageSize = 1000, readOnly = false } = {},
  notify = () => {},
  onIdentityChanged = () => {},
  onOpenQuery = () => {},
) {
  const schemaPath = `/schemas/${encodeURIComponent(schema)}`;
  const name = encodeURIComponent(object.name);
  const dataPath = `${schemaPath}/tables/${name}`;
  const metadataPath = `${schemaPath}/objects/${object.kind}/${name}`;
  const pageable = ['table', 'view'].includes(object.kind);
  const views = pageable ? ['Data', 'Structure', 'Constraints', 'Indexes', 'DDL', 'Statistics'] : ['DDL'];
  let selected = views[0];
  let metadata;
  let offset = 0;
  let limit = defaultSize;
  let total = null;
  let hasNext = false;
  const filters = { where: '', order: '', filter: null };
  const hiddenColumns = new Set();
  const frozenColumns = new Set();
  const widths = new Map();
  let columnOrder = [];
  let controller;
  let ddlEditor;
  let ddlTheme;
  const content = element('div', { class: 'object-tab' });
  const tabs = element('div', { class: 'object-views', 'aria-label': 'Object Views' });
  const body = element('div', { class: 'object-body' });
  const error = element('p', { role: 'alert', class: 'pane-message' });
  const buttons = new Map();
  for (const view of views) {
    const button = element('button', { type: 'button', onclick: () => void select(view) }, view);
    tabs.append(button);
    buttons.set(view, button);
  }
  content.append(tabs, error, body);
  void select(selected);

  async function select(view) {
    controller?.abort();
    disposeDdl();
    selected = view;
    error.textContent = '';
    for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(key === view));
    body.replaceChildren(element('p', { class: 'empty', role: 'status' }, 'Loading…'));
    try {
      metadata ??= await api(metadataPath);
      if (view !== selected) return;
      if (view === 'Data') return renderData();
      body.replaceChildren(renderMetadata(view));
    } catch (cause) {
      if (view === selected) {
        error.textContent = cause.message;
        body.replaceChildren();
      }
    }
  }

  function renderMetadata(view) {
    if (view === 'DDL') return ddlView();
    if (view === 'Statistics')
      return element(
        'div',
        { class: 'pane-body' },
        element(
          'p',
          {},
          metadata.estimate === undefined
            ? 'Estimated row count is unavailable.'
            : `Estimated rows: ${moneyless(BigInt(metadata.estimate))}`,
        ),
        element('p', {}, `Columns: ${metadata.columns.length}`),
        object.kind === 'table' &&
          adminDataPane(`${dataPath}/storage`, 'Column Segments', { note: 'Showing up to 1,000 segments' }),
      );
    const source =
      view === 'Structure'
        ? metadata.columns
        : view === 'Constraints'
          ? metadata.constraints
          : metadata.indexes;
    if (!source.length) return element('p', { class: 'empty' }, `No ${view.toLowerCase()} to display.`);
    const keys = Object.keys(source[0]);
    const grid = dataGrid(
      keys.map((key) => ({ name: key, type: '' })),
      source.map((row) => keys.map((key) => row[key] ?? null)),
    );
    if (view !== 'Structure' || readOnly || object.kind !== 'table') return grid;
    return element(
      'div',
      {},
      element(
        'div',
        { class: 'pane-toolbar' },
        element('button', { type: 'button', onclick: () => void alter() }, 'Alter Table'),
        element('button', { type: 'button', onclick: () => void remove(true) }, 'Truncate'),
        element(
          'button',
          { type: 'button', class: 'danger', onclick: () => void remove(false) },
          'Drop Table',
        ),
      ),
      grid,
    );
  }

  function ddlView() {
    const definition = metadata.sql ?? metadata.definition;
    if (!definition) return element('p', { class: 'empty' }, 'DDL is unavailable for this object.');
    const fallback = element('pre', { class: 'pane-body' }, definition);
    const editorHost = element('div', { class: 'ddl-editor', hidden: true });
    const copy = element(
      'button',
      {
        type: 'button',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(definition);
            notify('DDL copied');
          } catch {
            notify('Clipboard access is unavailable');
          }
        },
      },
      'Copy DDL',
    );
    const panel = element(
      'div',
      { class: 'ddl-panel' },
      element(
        'div',
        { class: 'pane-toolbar' },
        copy,
        element(
          'button',
          { type: 'button', onclick: () => downloadText(`${object.name}.sql`, definition) },
          'Download',
        ),
        element('button', { type: 'button', onclick: () => onOpenQuery(definition) }, 'Open in SQL Tab'),
      ),
      editorHost,
      fallback,
    );
    void import('/generated/monaco.js')
      .then((monaco) => {
        if (!editorHost.isConnected || selected !== 'DDL') return;
        ddlTheme = () => monaco.applyEditorTheme(document.documentElement.dataset.theme === 'dark');
        ddlTheme();
        document.addEventListener('studio:theme', ddlTheme);
        editorHost.hidden = false;
        ddlEditor = monaco.createReadOnlyEditor(editorHost, definition);
        fallback.hidden = true;
      })
      .catch(() => {
        editorHost.hidden = true;
      });
    return panel;
  }

  function disposeDdl() {
    if (ddlTheme) document.removeEventListener('studio:theme', ddlTheme);
    const model = ddlEditor?.getModel();
    ddlEditor?.dispose();
    model?.dispose();
    ddlEditor = ddlTheme = undefined;
  }

  async function alter() {
    try {
      const change = await alterTable(dataPath, object.name, metadata);
      if (!change) return;
      notify('Table updated');
      if (change.operation === 'renameTable') onIdentityChanged();
      else {
        metadata = undefined;
        await select('Structure');
      }
    } catch (cause) {
      error.textContent = cause.message;
    }
  }

  async function remove(truncate) {
    if (!(await removeTable(dataPath, schema, object.name, truncate))) return;
    if (truncate) {
      total = null;
      await select('Data');
    } else {
      onIdentityChanged();
    }
  }

  function renderData() {
    const grid = element('div', { class: 'data-scroll' });
    const showQuery = element(
      'button',
      { type: 'button', disabled: true, 'aria-haspopup': 'dialog', onclick: openQueryPreview },
      'Show Query',
    );
    const status = element('span', { class: 'page-status', role: 'status' });
    const where = element('input', {
      value: filters.where,
      placeholder: 'Example: is_active = TRUE',
      'aria-label': 'WHERE Expression',
    });
    const order = element('input', {
      value: filters.order,
      placeholder: 'Example: id DESC',
      'aria-label': 'ORDER BY Expression',
    });
    const sizes = [...new Set([25, 50, 100, 250, 500, 1000, limit])]
      .filter((size) => size <= maxPageSize)
      .sort((a, b) => a - b);
    const pageSize = element(
      'select',
      {
        'aria-label': 'Page Size',
        onchange: () => {
          limit = Number(pageSize.value);
          offset = 0;
          void load();
        },
      },
      ...sizes.map((size) => element('option', { value: size, selected: size === limit }, String(size))),
    );
    const first = element(
      'button',
      { type: 'button', 'aria-label': 'First Page', onclick: () => goto(0) },
      '«',
    );
    const prev = element(
      'button',
      { type: 'button', 'aria-label': 'Previous Page', onclick: () => goto(Math.max(0, offset - limit)) },
      '‹',
    );
    const next = element(
      'button',
      { type: 'button', 'aria-label': 'Next Page', onclick: () => goto(offset + limit) },
      '›',
    );
    const last = element(
      'button',
      {
        type: 'button',
        'aria-label': 'Last Page',
        onclick: () => {
          if (total !== null) goto(Math.max(0, Math.ceil(Number(total) / limit) - 1) * limit);
        },
      },
      '»',
    );
    const countButton = element('button', { type: 'button', onclick: () => void count() }, 'Count Rows');
    const writable = !readOnly && object.kind === 'table';
    const selection = new Map();
    const keyNames = metadata.rowKey ?? metadata.primaryKey;
    const bulkDelete =
      writable &&
      keyNames.length > 0 &&
      element(
        'button',
        { type: 'button', disabled: true, onclick: () => void removeSelected([...selection.values()]) },
        'Delete Selected',
      );
    const insert =
      writable && element('button', { type: 'button', onclick: () => void edit(null) }, '+ Insert');
    let columns = [];
    let lastPage;
    const pageLabel = element('input', {
      class: 'page-number',
      type: 'number',
      min: 1,
      'aria-label': 'Jump to Page',
      onchange: (event) => {
        const number = Number(event.currentTarget.value);
        if (
          !Number.isSafeInteger(number) ||
          number < 1 ||
          (number - 1) * limit > Number.MAX_SAFE_INTEGER - 1000
        ) {
          controls(false);
          return;
        }
        goto((number - 1) * limit);
      },
    });
    const apply = (event) => {
      event.preventDefault();
      filters.where = where.value.trim();
      filters.order = order.value.trim();
      total = null;
      goto(0);
    };
    const orderField = legendLabel('ORDER BY', order);
    orderField.classList.add('order-filter');
    const filterForm = element(
      'form',
      { class: 'filter-form', onsubmit: apply },
      legendLabel('WHERE', where),
      orderField,
      element('button', { type: 'submit' }, 'Apply'),
      element(
        'button',
        {
          type: 'button',
          onclick: () => {
            where.value = '';
            order.value = '';
            filters.where = '';
            filters.order = '';
            total = null;
            goto(0);
          },
        },
        'Clear',
      ),
    );
    body.replaceChildren(
      element(
        'div',
        { class: 'data-browser' },
        element(
          'div',
          { class: 'pane-toolbar' },
          element(
            'button',
            {
              type: 'button',
              'aria-label': 'Refresh Data',
              title: 'Refresh Data',
              onclick: () => {
                total = null;
                void load();
              },
            },
            '↻',
          ),
          insert,
          bulkDelete,
          element('button', { type: 'button', onclick: () => configureColumns() }, 'Columns'),
          element(
            'button',
            {
              type: 'button',
              onclick: () => showExport(schema, object.name, filters, [...selection.values()]),
            },
            'Export',
          ),
          element('button', { type: 'button', onclick: () => void visualFilter() }, 'Visual Filters'),
          showQuery,
          element('button', { type: 'button', onclick: () => void select('DDL') }, 'Show DDL'),
        ),
        filterForm,
        grid,
        element(
          'div',
          { class: 'pager' },
          status,
          countButton,
          element('span', { class: 'spacer' }),
          pageSize,
          first,
          prev,
          pageLabel,
          next,
          last,
        ),
      ),
    );
    void load();

    function goto(start) {
      offset = start;
      void load();
    }

    function controls(loading) {
      first.disabled = prev.disabled = loading || offset === 0;
      next.disabled = loading || !hasNext;
      last.disabled = loading || total === null || !hasNext;
      pageLabel.value = String(Math.floor(offset / limit) + 1);
      pageLabel.disabled = loading;
      showQuery.disabled = loading || !lastPage;
    }

    function openQueryPreview() {
      if (!lastPage) return;
      const query = lastPage.query;
      let sql = null;
      let unavailable = 'Query details are unavailable. Restart the server and refresh the table.';
      if (query) {
        try {
          sql = sqlWithParameters(query.sql, query.parameters);
        } catch {
          unavailable = 'The executed query could not be rendered with its parameter values.';
        }
      }
      const preview = sql === null ? null : element('pre', { class: 'preview', tabindex: '0' }, sql);
      const dialog = element(
        'dialog',
        { class: 'sql-preview-dialog', 'aria-label': 'Executed SQL' },
        element(
          'div',
          { class: 'dialog-body' },
          preview ?? element('p', {}, unavailable),
          element(
            'div',
            { class: 'actions' },
            preview &&
              element(
                'button',
                { type: 'button', onclick: (event) => void copySql(event.currentTarget) },
                'Copy SQL',
              ),
            element('button', { type: 'button', onclick: () => dialog.close() }, 'Close'),
          ),
        ),
      );
      document.body.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      showDialog(dialog);

      async function copySql(button) {
        try {
          await navigator.clipboard.writeText(sql);
          button.textContent = 'Copied';
        } catch {
          const range = document.createRange();
          range.selectNodeContents(preview);
          const selection = document.getSelection();
          if (selection) {
            selection.removeAllRanges();
            selection.addRange(range);
            try {
              if (document.execCommand('copy')) {
                selection.removeAllRanges();
                button.textContent = 'Copied';
                return;
              }
            } catch {
              // Keep the query selected for manual copying when clipboard access is unavailable.
            }
          }
          button.textContent = 'Copy Unavailable';
        }
      }
    }

    async function visualFilter() {
      const filter = await editVisualFilter(metadata.columns, filters.filter);
      if (filter === undefined) return;
      filters.filter = filter;
      total = null;
      goto(0);
    }

    async function edit(record, duplicate = false) {
      if (await editRecord(`${dataPath}/records`, columns, metadata, record, notify, duplicate)) {
        total = null;
        await load();
      }
    }

    function recordFromRow(row) {
      return Object.fromEntries(columns.map((column, index) => [column.name, row[index]]));
    }

    function recordKey(record) {
      return Object.fromEntries(keyNames.map((name) => [name, record[name]]));
    }

    function selectRow(row) {
      const key = recordKey(recordFromRow(row));
      const keyId = JSON.stringify(key);
      return element('input', {
        type: 'checkbox',
        checked: selection.has(keyId),
        'aria-label': `Select record ${Object.values(key).join(', ')}`,
        onchange: (event) => {
          if (event.currentTarget.checked) selection.set(keyId, key);
          else selection.delete(keyId);
          event.currentTarget.closest('tr').classList.toggle('selected-row', event.currentTarget.checked);
          bulkDelete.disabled = selection.size === 0 || selection.size > 100;
        },
      });
    }

    function actions(row) {
      const record = recordFromRow(row);
      const duplicate = iconAction('fa-copy', 'Duplicate', () => void edit(record, true));
      if (!keyNames.length) return [duplicate];
      return [
        iconAction('fa-pen-to-square', 'Edit', () => void edit(record)),
        duplicate,
        iconAction('fa-trash-can', 'Delete', () => void removeSelected([recordKey(record)])),
      ];
    }

    function configureColumns() {
      if (!columns.length) return;
      const form = element('form', { method: 'dialog', class: 'dialog-body' });
      const dialog = element('dialog', { 'aria-label': 'Table Columns' }, form);
      form.append(
        element('h2', {}, 'Table Columns'),
        ...columns.map(({ name }) =>
          element(
            'div',
            { class: 'filter-group-actions' },
            element(
              'label',
              { class: 'checkbox' },
              element('input', {
                type: 'checkbox',
                checked: !hiddenColumns.has(name),
                onchange: (event) => {
                  if (event.currentTarget.checked) hiddenColumns.delete(name);
                  else if (hiddenColumns.size < columns.length - 1) hiddenColumns.add(name);
                  else event.currentTarget.checked = true;
                  renderGrid();
                },
              }),
              name,
            ),
            element(
              'label',
              { class: 'checkbox' },
              element('input', {
                type: 'checkbox',
                checked: frozenColumns.has(name),
                onchange: (event) => {
                  if (event.currentTarget.checked) frozenColumns.add(name);
                  else frozenColumns.delete(name);
                  renderGrid();
                },
              }),
              'Freeze',
            ),
          ),
        ),
        element('div', { class: 'actions' }, element('button', {}, 'Done')),
      );
      document.body.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      showDialog(dialog);
    }

    function renderGrid() {
      if (!lastPage) return;
      columnOrder = [...new Set([...columnOrder, ...columns.map(({ name }) => name)])];
      const visible = columnOrder.filter(
        (name) => !hiddenColumns.has(name) && columns.some((column) => column.name === name),
      );
      visible.sort((left, right) => Number(frozenColumns.has(right)) - Number(frozenColumns.has(left)));
      const indexes = visible.map((name) => columns.findIndex((column) => column.name === name));
      grid.replaceChildren(
        dataGrid(
          indexes.map((index) => columns[index]),
          lastPage.rows.map((row) => indexes.map((index) => row[index])),
          {
            showTypes: false,
            inspect: inspectValue,
            rowSelection:
              writable && keyNames.length ? (_row, index) => selectRow(lastPage.rows[index]) : undefined,
            rowActions: writable ? (_row, index) => actions(lastPage.rows[index]) : undefined,
            sort: (column) => {
              const identifier = `"${column.replaceAll('"', '""')}"`;
              filters.order =
                filters.order === `${identifier} ASC` ? `${identifier} DESC` : `${identifier} ASC`;
              order.value = filters.order;
              goto(0);
            },
            layout: {
              widths,
              frozen: frozenColumns,
              changeWidth: (name, width) => {
                const focus = grid.contains(document.activeElement);
                widths.set(name, width);
                renderGrid();
                if (focus)
                  [...grid.querySelectorAll('.column-resize')]
                    .find((handle) => handle.getAttribute('aria-label') === `Resize column ${name}`)
                    ?.focus();
              },
              move: (from, to) => {
                if (!from || from === to || !columnOrder.includes(from) || !columnOrder.includes(to)) return;
                const start = columnOrder.indexOf(from);
                const end = columnOrder.indexOf(to);
                columnOrder.splice(start, 1);
                columnOrder.splice(end, 0, from);
                renderGrid();
              },
            },
          },
        ),
      );
    }

    async function removeSelected(keys) {
      if (await deleteRecords(`${dataPath}/records`, object.name, keys, notify)) {
        total = null;
        await load();
      }
    }

    async function count() {
      const appliedWhere = filters.where;
      const appliedFilter = filters.filter;
      countButton.disabled = true;
      try {
        const response = await api(`${dataPath}/count`, {
          method: 'POST',
          body: { where: appliedWhere, filter: appliedFilter },
        });
        if (
          selected === 'Data' &&
          appliedWhere === filters.where &&
          appliedFilter === filters.filter &&
          countButton.isConnected
        ) {
          total = response.count;
          await load();
        }
      } catch (cause) {
        error.textContent = cause.message;
      } finally {
        countButton.disabled = false;
      }
    }

    async function load() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      error.textContent = '';
      status.textContent = 'Loading…';
      controls(true);
      if (insert) insert.disabled = true;
      try {
        const page = await api(`${dataPath}/data`, {
          method: 'POST',
          body: {
            ...filters,
            order:
              filters.order ||
              metadata.primaryKey.map((column) => `"${column.replaceAll('"', '""')}"`).join(', '),
            offset,
            limit,
          },
          signal: request.signal,
        });
        if (request.signal.aborted) return;
        hasNext = page.hasNext;
        selection.clear();
        if (bulkDelete) bulkDelete.disabled = true;
        columns = page.columns;
        if (insert) insert.disabled = !columns.length;
        lastPage = page;
        renderGrid();
        const range = page.rows.length
          ? `Showing ${moneyless(offset + 1)}–${moneyless(offset + page.rows.length)}`
          : 'No rows on this page';
        status.textContent = total === null ? range : `${range} of ${moneyless(BigInt(total))}`;
        if (!metadata.primaryKey.length && !filters.order)
          status.title = 'No unique sort key. Rows may shift between pages.';
        if (page.truncated) status.textContent += ' · Result size limit reached';
      } catch (cause) {
        if (!request.signal.aborted) {
          error.textContent = cause.message;
          status.textContent = 'Page unavailable';
          hasNext = false;
        }
      } finally {
        if (!request.signal.aborted) controls(false);
      }
    }
  }

  function close() {
    controller?.abort();
    disposeDdl();
  }
  return { content, close, select };
}
