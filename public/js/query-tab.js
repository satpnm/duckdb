import { api } from './api.js';
import { dataGrid, downloadText, element, inspectValue, showDialog } from './dom.js';
import { sqlStatementSpans } from './sql-statements.js';
import { saveQuery } from './query-library.js';

let editorImport;
const richEditor = () => (editorImport ??= import('/generated/monaco.js').catch(() => null));

export function queryTab(notify, catalogChanged, schema, initial = '') {
  const text = element('textarea', { class: 'sql', rows: 8, spellcheck: 'false', 'aria-label': 'SQL' });
  text.value = initial;
  const rich = element('div', { class: 'monaco-host', hidden: true });
  const results = element('div', { class: 'results' });
  const status = element('span', { role: 'status' }, 'Idle');
  const begin = element('button', { type: 'button', onclick: () => void execute('BEGIN') }, 'Begin');
  const commit = element('button', { type: 'button', onclick: () => void execute('COMMIT') }, 'Commit');
  const rollback = element('button', { type: 'button', onclick: () => void execute('ROLLBACK') }, 'Rollback');
  const run = element(
    'button',
    { type: 'button', class: 'primary', onclick: () => void execute(selection() || source()) },
    'Run SQL',
  );
  const current = element(
    'button',
    { type: 'button', onclick: () => void execute(statement()) },
    'Run Statement',
  );
  const format = element('button', { type: 'button', onclick: () => void formatSql() }, 'Format');
  const executionMode = element(
    'select',
    { 'aria-label': 'Execution Mode' },
    element('option', { value: 'stop' }, 'Stop on Error'),
    element('option', { value: 'continue' }, 'Continue on Error'),
    element('option', { value: 'atomic' }, 'Atomic Batch'),
  );
  const explain = element(
    'button',
    { type: 'button', onclick: () => void execute(statement(), 'plan') },
    'Explain',
  );
  const analyze = element(
    'button',
    { type: 'button', onclick: () => void explainAnalyze() },
    'Explain Analyze',
  );
  const save = element(
    'button',
    {
      type: 'button',
      onclick: () => {
        if (source().trim()) void saveQuery(source(), notify);
        else status.textContent = 'Enter a query before saving';
      },
    },
    'Save',
  );
  const file = element('input', {
    type: 'file',
    accept: '.sql,text/plain',
    hidden: true,
    onchange: async () => {
      const candidate = file.files[0];
      if (candidate && candidate.size <= 200000) {
        if (
          !source().trim() ||
          (await confirmation(
            'Open SQL file',
            'Replace the SQL in this tab with the selected file?',
            'Open File',
          ))
        ) {
          replace(await candidate.text(), 'studio-file');
        }
      } else if (candidate) status.textContent = 'Choose a SQL file of at most 200 KB';
      file.value = '';
    },
  });
  const open = element('button', { type: 'button', onclick: () => file.click() }, 'Open File');
  const download = element(
    'button',
    {
      type: 'button',
      onclick: () => {
        if (source().trim()) downloadText('query.sql', source());
      },
    },
    'Download SQL',
  );
  const templates = element(
    'select',
    {
      'aria-label': 'SQL Templates',
      onchange: async (event) => {
        const node = event.currentTarget;
        const value = node.value;
        node.value = '';
        if (
          value &&
          (!source().trim() ||
            (await confirmation(
              'Insert Template',
              'Replace the SQL in this tab with a template?',
              'Insert Template',
            )))
        ) {
          replace(value, 'studio-template');
        }
      },
    },
    element('option', { value: '' }, 'SQL Templates'),
    ...[
      ['Select Rows', 'SELECT *\nFROM schema_name.table_name\nLIMIT 100;'],
      ['Create Table', 'CREATE TABLE schema_name.table_name (id BIGINT PRIMARY KEY, tags VARCHAR[]);'],
      ['Group Rows', 'SELECT category, count(*) AS total\nFROM schema_name.table_name\nGROUP BY category;'],
      ['Explain Plan', 'EXPLAIN SELECT * FROM schema_name.table_name;'],
    ].map(([label, sql]) => element('option', { value: sql }, label)),
  );
  const stop = element('button', { type: 'button', disabled: true, onclick: () => void cancel() }, 'Cancel');
  const content = element(
    'div',
    { class: 'query-body' },
    element(
      'div',
      { class: 'pane-toolbar' },
      run,
      current,
      stop,
      format,
      save,
      open,
      download,
      file,
      templates,
      executionMode,
      explain,
      analyze,
      begin,
      commit,
      rollback,
      status,
    ),
    element('div', { class: 'editor-pane' }, text, rich),
    results,
  );
  let sessionId;
  let running = false;
  let transaction = 'idle';
  let editor;
  let disposed = false;
  let themeListener;
  let monaco;

  void richEditor().then((loaded) => {
    if (!loaded || disposed) return;
    monaco = loaded;
    const focused = document.activeElement === text;
    rich.hidden = false;
    try {
      themeListener = () => monaco.applyEditorTheme(document.documentElement.dataset.theme === 'dark');
      themeListener();
      document.addEventListener('studio:theme', themeListener);
      editor = monaco.createEditor(
        rich,
        text.value,
        (mode) => void execute(mode === 'statement' ? statement() : source()),
        () => void formatSql(),
      );
      editor.onDidChangeModelContent(() => document.dispatchEvent(new Event('studio:workspace')));
      rich.dataset.ready = 'true';
      text.hidden = true;
      if (focused) editor.focus();
      void refreshSuggestions();
    } catch (error) {
      rich.hidden = true;
      notify(error.message);
    }
  });
  updateActions();

  function source() {
    return editor?.getValue() ?? text.value;
  }

  function position() {
    if (!editor) return [text.selectionStart, text.selectionEnd];
    const selection = editor.getSelection();
    const model = editor.getModel();
    return [model.getOffsetAt(selection.getStartPosition()), model.getOffsetAt(selection.getEndPosition())];
  }

  function selection() {
    const [start, end] = position();
    return source().slice(start, end).trim();
  }

  function statement() {
    const sql = source();
    const selected = selection();
    if (selected) return selected;
    const [point] = position();
    const spans = sqlStatementSpans(sql);
    const span = spans.find(({ start, end }) => start <= point && end >= point) ?? spans.at(-1);
    return span ? sql.slice(span.start, span.end).trim() : '';
  }

  async function refreshSuggestions() {
    if (!schema || !monaco) return;
    try {
      monaco.setSuggestions(await api(`/schemas/${encodeURIComponent(schema)}/suggestions`));
    } catch (error) {
      if (error.status !== 401) status.title = error.message;
    }
  }

  function updateActions() {
    stop.disabled = !running || !sessionId;
    for (const button of [run, current, format, explain, analyze]) button.disabled = running;
    begin.disabled = running || transaction !== 'idle';
    commit.disabled = running || transaction !== 'active';
    rollback.disabled = running || transaction === 'idle';
  }

  async function execute(sql, mode) {
    if (running || !sql) return;
    running = true;
    status.textContent = 'Running';
    updateActions();
    try {
      if (!sessionId) sessionId = (await api('/query-sessions', { method: 'POST' })).id;
      updateActions();
      const reply = await api(mode ? '/query/explain' : '/query/execute', {
        method: 'POST',
        body: {
          sessionId,
          sql,
          ...(mode
            ? { analyze: mode === 'analyze' }
            : {
                stopOnError: executionMode.value !== 'continue',
                atomic: executionMode.value === 'atomic' && !/^(?:BEGIN|COMMIT|ROLLBACK)$/i.test(sql),
              }),
        },
      });
      transaction = reply.transaction;
      results.replaceChildren(...reply.results.map(renderResult));
      status.textContent = transaction === 'idle' ? reply.status : `Transaction: ${transaction}`;
      if (
        reply.results.some(
          (result) => !result.error && /^\s*(CREATE|ALTER|DROP|COMMENT)\b/i.test(result.sql ?? ''),
        )
      ) {
        catalogChanged();
        void refreshSuggestions();
      }
    } catch (error) {
      if (error.status === 404) {
        sessionId = undefined;
        transaction = 'idle';
      }
      status.textContent = error.message;
      if (sessionId) {
        try {
          transaction = (await api(`/query-sessions/${sessionId}`)).transaction;
        } catch {
          // The error from execution is retained in the status area.
        }
      }
    } finally {
      running = false;
      updateActions();
    }
  }

  async function formatSql() {
    if (running || !source().trim()) return;
    try {
      const { sql } = await api('/query/format', { method: 'POST', body: { sql: source() } });
      replace(sql, 'studio-format');
    } catch (error) {
      status.textContent = error.message;
    }
  }

  function replace(sql, origin) {
    if (editor) {
      editor.pushUndoStop();
      editor.executeEdits(origin, [{ range: editor.getModel().getFullModelRange(), text: sql }]);
      editor.pushUndoStop();
    } else {
      text.value = sql;
      document.dispatchEvent(new Event('studio:workspace'));
    }
  }

  async function explainAnalyze() {
    const sql = statement();
    if (
      sql &&
      (await confirmation(
        'Explain Analyze',
        'DuckDB will execute this statement to measure the query plan.',
        'Execute and Explain',
      ))
    ) {
      await execute(sql, 'analyze');
    }
  }

  async function cancel() {
    try {
      await api(`/query-sessions/${sessionId}/cancel`, { method: 'POST' });
    } catch (error) {
      notify(error.message);
    }
  }

  text.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void execute(event.shiftKey ? source() : statement());
    }
  });
  text.addEventListener('input', () => document.dispatchEvent(new Event('studio:workspace')));

  return {
    content,
    close: async () => {
      if (running || transaction !== 'idle') {
        const confirmed = await confirmation(
          'Close Query Tab',
          'Closing this tab cancels its query and rolls back any unfinished transaction.',
          'Close Tab',
        );
        if (!confirmed) return false;
      }
      if (sessionId) {
        try {
          await api(`/query-sessions/${sessionId}`, { method: 'DELETE' });
        } catch (error) {
          if (error.status !== 404 && error.status !== 401) {
            notify(error.message);
            return false;
          }
        }
      }
      dispose();
      return true;
    },
    dispose,
    source,
    unload: () => {
      if (sessionId)
        void api(`/query-sessions/${sessionId}`, { method: 'DELETE', keepalive: true }).catch(() => {});
    },
  };

  function dispose() {
    disposed = true;
    if (themeListener) document.removeEventListener('studio:theme', themeListener);
    const model = editor?.getModel();
    editor?.dispose();
    model?.dispose();
  }
}

function renderResult(result) {
  const timing = Math.round(result.durationMs);
  const label = result.error
    ? 'Failed'
    : result.affectedRows !== null
      ? `${result.affectedRows} rows affected`
      : result.columns.length
        ? `${result.rows.length} rows`
        : 'Completed';
  const section = element(
    'details',
    { class: 'result', open: true },
    element('summary', {}, `Statement ${result.index + 1} · ${label} · ${timing} ms`),
  );
  if (result.sql) section.append(element('pre', {}, result.sql));
  if (result.error) section.append(element('p', { role: 'alert' }, result.error));
  else if (result.columns.length) section.append(resultPage(result.columns, result.rows));
  if (result.truncated) section.append(element('p', {}, 'Results reached the configured limit.'));
  return section;
}

function resultPage(columns, rows) {
  let size = 100;
  let page = 0;
  const grid = element('div', { class: 'result-grid' });
  const status = element('span', { role: 'status' });
  const previous = element(
    'button',
    {
      type: 'button',
      onclick: () => {
        page--;
        render();
      },
    },
    'Previous',
  );
  const next = element(
    'button',
    {
      type: 'button',
      onclick: () => {
        page++;
        render();
      },
    },
    'Next',
  );
  const choose = element(
    'select',
    {
      'aria-label': 'Result Page Size',
      onchange: (event) => {
        size = Number(event.currentTarget.value);
        page = 0;
        render();
      },
    },
    ...[25, 50, 100, 250, 500].map((value) =>
      element('option', { value, selected: value === size }, String(value)),
    ),
  );
  const exportJson = element(
    'button',
    {
      type: 'button',
      onclick: () => downloadText('result.json', JSON.stringify({ columns, rows }), 'application/json'),
    },
    'Download JSON',
  );
  const exportCsv = element(
    'button',
    {
      type: 'button',
      onclick: () => {
        const csv = [columns.map(({ name }) => name), ...rows]
          .map((row) =>
            row
              .map((value) => {
                if (value === null) return '';
                let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
                if (typeof value === 'string' && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
                return '"' + text.replaceAll('"', '""') + '"';
              })
              .join(','),
          )
          .join('\r\n');
        downloadText('result.csv', csv + '\r\n', 'text/csv;charset=utf-8');
      },
    },
    'Download CSV',
  );
  const container = element(
    'div',
    {},
    grid,
    element(
      'div',
      { class: 'pager' },
      status,
      element('span', { class: 'spacer' }),
      exportJson,
      exportCsv,
      choose,
      previous,
      next,
    ),
  );
  function render() {
    const start = page * size;
    grid.replaceChildren(
      dataGrid(columns, rows.slice(start, start + size), { rowOffset: start, inspect: inspectValue }),
    );
    status.textContent = rows.length
      ? `Rows ${start + 1}–${Math.min(start + size, rows.length)} of ${rows.length}`
      : 'No rows';
    previous.disabled = page === 0;
    next.disabled = start + size >= rows.length;
  }
  render();
  return container;
}

async function confirmation(title, message, action) {
  const dialog = element(
    'dialog',
    { 'aria-label': title },
    element(
      'form',
      { method: 'dialog', class: 'dialog-body' },
      element('p', {}, message),
      element(
        'div',
        { class: 'actions' },
        element('button', { value: 'cancel' }, 'Cancel'),
        element('button', { value: 'accept', class: 'primary' }, action),
      ),
    ),
  );
  document.body.append(dialog);
  const closed = new Promise((resolve) =>
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'accept'), { once: true }),
  );
  showDialog(dialog);
  const result = await closed;
  dialog.remove();
  return result;
}
