import { api, setSession } from './api.js';
import { byId, element, savePreference, storageValue } from './dom.js';
import { Workspace } from './workspace.js';
import { queryTab } from './query-tab.js';
import { objectTab } from './object-tab.js';
import { designTable } from './table-designer.js';
import { queryLibraryView } from './query-library.js';
import { importView } from './transfers.js';
import { backupPane } from './backup-pane.js';
import { adminDataPane, logsPane } from './admin-pane.js';
import { removeSchema } from './schema-actions.js';
import { tabMenu } from './tab-menu.js';

const studio = byId('studio');
const login = byId('login');
const schemaSelect = byId('schema-select');
const objectSearch = byId('object-search');
const toast = byId('toast');
const groupLabels = {
  table: 'Tables',
  view: 'Views',
  index: 'Indexes',
  sequence: 'Sequences',
  macro: 'Macros',
  type: 'Types',
};
const collapsedGroups = new Set();
const expandedObjects = new Set();
const objectColumns = new Map();
const preferredTheme = matchMedia('(prefers-color-scheme: dark)');
const workspace = new Workspace(highlightActiveObject);
let schemas = [];
let objects = [];
let schema;
let info;
let streams;
let poll;
let toastTimer;
let explorerRequest;
let queryNumber = 0;
let sessionVersion = 0;
let catalogVersion = 0;
let workspaceKey;
let restoring = false;
let saveTimer;

function notify(text) {
  clearTimeout(toastTimer);
  toast.textContent = text;
  toast.hidden = false;
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 5000);
}

function report(error) {
  if (error.name !== 'AbortError' && error.status !== 401) notify(error.message);
}

function showLogin(message = '') {
  if (workspaceKey) saveWorkspace();
  sessionVersion++;
  setSession(null);
  streams?.close();
  clearInterval(poll);
  explorerRequest?.abort();
  clearTimeout(saveTimer);
  workspaceKey = undefined;
  workspace.reset();
  schema = undefined;
  info = undefined;
  login.hidden = false;
  studio.hidden = true;
  byId('login-error').textContent = message;
  byId('login-form').reset();
  byId('show-password').dispatchEvent(new Event('change'));
  byId('login-form').elements.username.focus();
}

async function showStudio(session) {
  const version = ++sessionVersion;
  setSession(session);
  login.hidden = true;
  studio.hidden = false;
  byId('account').textContent = session.username;
  byId('connection').textContent = 'Connecting';
  const fetched = await api('/database/info');
  if (version !== sessionVersion) return;
  info = fetched;
  showMetrics(info);
  workspaceKey = `workspace:${info.catalog}:${info.filename}`;
  const stored = restoreWorkspace();
  restoring = true;
  try {
    await refreshExplorer(stored?.schema);
    if (version !== sessionVersion) return;
    for (const tab of stored?.tabs ?? []) {
      if (tab.kind === 'query') {
        newQuery(byId('save-drafts').checked ? tab.sql : '', {
          label: tab.label,
          pinned: tab.pinned,
          focus: false,
        });
      } else if (tab.object && tab.schema) {
        openObject(tab.object, tab.schema, { pinned: tab.pinned });
      }
    }
    const active = [...workspace.tabs.keys()][stored?.active];
    if (active) workspace.activate(active);
  } finally {
    restoring = false;
  }
  if (version !== sessionVersion) return;
  streams?.close();
  streams = new EventSource('/api/v1/events');
  streams.addEventListener('catalog.changed', () => void refreshExplorer().catch(report));
  streams.addEventListener('checkpoint.completed', () => void refreshMetrics());
  streams.addEventListener('application.shutdown', () => {
    streams.close();
    byId('connection').textContent = 'Shutting down';
  });
  clearInterval(poll);
  poll = setInterval(() => void refreshMetrics(), 5000);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  let size = bytes;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let unit = -1;
  do {
    size /= 1024;
    unit++;
  } while (size >= 1024 && unit < units.length - 1);
  return `${size.toFixed(size < 10 ? 2 : 1)} ${units[unit]}`;
}

function checkpointText(checkpoint) {
  if (!checkpoint?.lastSuccess)
    return checkpoint?.state === 'disabled' ? 'Checkpoint disabled' : 'No checkpoint yet';
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(checkpoint.lastSuccess)) / 1000));
  return seconds < 60 ? `Checkpoint: ${seconds}s ago` : `Checkpoint: ${Math.floor(seconds / 60)}m ago`;
}

function showMetrics(metrics) {
  byId('app-name').textContent = metrics.appName;
  document.title = metrics.appName;
  byId('filename').textContent = metrics.filename;
  byId('connection').textContent = metrics.readOnly ? 'Connected · Read only' : 'Connected';
  byId('new-schema').disabled = metrics.readOnly;
  byId('drop-schema').disabled = metrics.readOnly || !schema;
  byId('new-table').disabled = metrics.readOnly || !schema;
  byId('import-data').disabled = metrics.readOnly || !schema;
  byId('ready-status').textContent = metrics.accepting ? 'Ready' : 'Shutting down';
  byId('size-status').textContent =
    `DB: ${formatBytes(metrics.fileBytes)} · WAL: ${formatBytes(metrics.walBytes)}`;
  byId('memory-status').textContent = `Memory limit: ${metrics.memoryLimit}`;
  byId('query-status').textContent = `${metrics.active} running · ${metrics.queued} queued`;
  byId('checkpoint-status').textContent = checkpointText(metrics.checkpoint);
}

async function refreshMetrics() {
  const version = sessionVersion;
  try {
    const result = await api('/database/info');
    if (version !== sessionVersion) return;
    info = result;
    showMetrics(info);
  } catch (error) {
    if (version === sessionVersion && error.status !== 401)
      byId('connection').textContent = 'Connection interrupted';
  }
}

async function refreshExplorer(preferred = schema) {
  const version = ++catalogVersion;
  const requestVersion = sessionVersion;
  const received = await api('/schemas');
  if (version !== catalogVersion || requestVersion !== sessionVersion) return;
  schemas = received;
  objectColumns.clear();
  const choices = schemas.filter((item) => byId('system-schemas').checked || !item.internal);
  schema =
    choices.find((item) => item.name === preferred)?.name ??
    choices.find((item) => item.name === info?.defaultSchema)?.name ??
    choices[0]?.name;
  schemaSelect.replaceChildren(
    ...choices.map(({ name }) => element('option', { value: name, selected: name === schema }, name)),
  );
  schemaSelect.disabled = choices.length === 0;
  byId('new-table').disabled = Boolean(info?.readOnly) || !schema;
  byId('drop-schema').disabled = Boolean(info?.readOnly) || !schema;
  byId('import-data').disabled = Boolean(info?.readOnly) || !schema;
  await loadObjects();
}

async function loadObjects() {
  explorerRequest?.abort();
  const request = new AbortController();
  const current = schema;
  explorerRequest = request;
  if (!current) {
    objects = [];
    return renderObjects();
  }
  byId('objects').setAttribute('aria-busy', 'true');
  try {
    const received = await api(`/schemas/${encodeURIComponent(current)}/objects`, { signal: request.signal });
    if (request.signal.aborted) return;
    objects = received;
    renderObjects();
  } finally {
    if (!request.signal.aborted) byId('objects').removeAttribute('aria-busy');
  }
}

function renderObjects() {
  const root = byId('objects');
  const filter = objectSearch.value.trim().toLocaleLowerCase();
  const visible = objects.filter(({ name }) => name.toLocaleLowerCase().includes(filter));
  const groups = Object.entries(groupLabels).flatMap(([kind, label]) => {
    const matches = visible.filter((object) => object.kind === kind);
    if (!matches.length) return [];
    const group = element(
      'details',
      { open: !collapsedGroups.has(kind) },
      element('summary', {}, `${label} (${matches.length})`),
      ...matches.map((object) => explorerObject(schema, object)),
    );
    group.addEventListener('toggle', () =>
      group.open ? collapsedGroups.delete(kind) : collapsedGroups.add(kind),
    );
    return [group];
  });
  root.replaceChildren(
    ...(groups.length
      ? groups
      : [element('p', { class: 'empty' }, filter ? 'No matching objects.' : 'No objects in this schema.')]),
  );
  highlightActiveObject();
}

function explorerObject(schemaName, object) {
  const key = objectKey(schemaName, object);
  const pageable = ['table', 'view'].includes(object.kind);
  const toggle = pageable
    ? element('button', {
        class: 'explorer-expand',
        type: 'button',
        onclick: () => {
          if (expandedObjects.has(key)) expandedObjects.delete(key);
          else expandedObjects.add(key);
          draw();
        },
      })
    : null;
  const button = element(
    'button',
    {
      class: 'object',
      'data-object-key': key,
      type: 'button',
      title: object.name,
      'aria-label': object.name,
      onclick: () => openObject(object, schemaName),
    },
    object.name,
  );
  const columns = element('ul', {
    class: 'explorer-columns',
    hidden: true,
    'aria-label': `Columns in ${object.name}`,
  });
  const item = element('div', {}, element('div', { class: 'explorer-object' }, toggle, button), columns);
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    menu(event.clientX, event.clientY);
  });
  button.addEventListener('keydown', (event) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const box = button.getBoundingClientRect();
      menu(box.left, box.bottom);
    }
  });
  draw();
  return item;

  function draw() {
    if (!toggle) return;
    const open = expandedObjects.has(key);
    toggle.textContent = open ? '▾' : '▸';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} columns for ${object.name}`);
    columns.hidden = !open;
    if (!open) return;
    let loading = objectColumns.get(key);
    if (!loading) {
      const path = `/schemas/${encodeURIComponent(schemaName)}/objects/${object.kind}/${encodeURIComponent(object.name)}`;
      loading = api(path).then(({ columns: details, primaryKey }) =>
        details.map(({ name, type }) => ({ name, type, primary: primaryKey.includes(name) })),
      );
      objectColumns.set(key, loading);
    }
    columns.replaceChildren(element('li', {}, 'Loading columns…'));
    void loading
      .then((details) =>
        columns.replaceChildren(
          ...details.map(({ name, type, primary }) =>
            element(
              'li',
              { title: primary ? 'Primary key' : type },
              primary ? '⌑ ' + name : name,
              element('code', {}, type),
            ),
          ),
        ),
      )
      .catch((error) => {
        objectColumns.delete(key);
        columns.replaceChildren(element('li', {}, error.message));
      });
  }

  function menu(x, y) {
    const quote = (part) => `"${part.replaceAll('"', '""')}"`;
    const name = [schemaName, object.name].map(quote).join('.');
    tabMenu(x, y, [
      { title: 'Open', action: () => openObject(object, schemaName) },
      { title: 'Open in new tab', action: () => openObject(object, schemaName, { duplicate: true }) },
      { title: 'Show DDL', action: () => openObject(object, schemaName, { view: 'DDL' }) },
      {
        title: 'Generate SELECT',
        disabled: !pageable,
        action: () => newQuery(`SELECT * FROM ${name}\nLIMIT 100;`),
      },
      {
        title: 'Copy qualified name',
        action: async () => {
          try {
            await navigator.clipboard.writeText(name);
            notify('Copied qualified name');
          } catch {
            notify('Clipboard access is unavailable');
          }
        },
      },
    ]);
  }
}

function objectKey(schemaName, { kind, name }) {
  return JSON.stringify([schemaName, kind, name]);
}

function highlightActiveObject() {
  for (const button of byId('objects').querySelectorAll('button[data-object-key]')) {
    const active = button.dataset.objectKey === workspace.active;
    button.classList.toggle('selected', active);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function openObject(object, schemaName = schema, { duplicate = false, pinned = false, view } = {}) {
  const originalKey = objectKey(schemaName, object);
  const key = duplicate ? `${originalKey}:${crypto.randomUUID()}` : originalKey;
  if (workspace.tabs.has(key)) {
    const tab = workspace.activate(key);
    if (view) void tab.select?.(view);
    return tab;
  }
  const { content, close, select } = objectTab(
    schemaName,
    object,
    info,
    notify,
    () => {
      void workspace.close(key);
      void refreshExplorer().catch(report);
    },
    (sql) => newQuery(sql),
  );
  const opened = workspace.open(key, object.name, content, {
    kind: object.kind,
    object,
    close,
    dispose: close,
    pinned,
    snapshot: () => ({ kind: object.kind, object, schema: schemaName }),
    duplicate: () => openObject(object, schemaName, { duplicate: true }),
  });
  opened.select = select;
  if (view) void select(view);
  return opened;
}

function newQuery(sql = '', { label, pinned, focus = true } = {}) {
  const index = ++queryNumber;
  const tab = queryTab(notify, () => void refreshExplorer().catch(report), schema, sql);
  workspace.open(`query-${index}`, label || `Query ${index}`, tab.content, {
    kind: 'query',
    close: tab.close,
    dispose: tab.dispose,
    pinned,
    unload: tab.unload,
    snapshot: () => ({
      kind: 'query',
      ...(byId('save-drafts').checked && tab.source().length <= 64000 ? { sql: tab.source() } : {}),
    }),
    duplicate: () => newQuery(tab.source()),
  });
  if (focus) tab.content.querySelector('textarea').focus();
}

function restoreWorkspace() {
  if (!byId('restore-workspace').checked) return undefined;
  try {
    const state = JSON.parse(storageValue(workspaceKey, '{}'));
    if (Array.isArray(state?.tabs)) state.tabs = state.tabs.slice(0, 32);
    return state;
  } catch {
    return undefined;
  }
}

function saveWorkspace() {
  if (!workspaceKey || restoring) return;
  if (!byId('restore-workspace').checked) {
    savePreference(workspaceKey, '{}');
    return;
  }
  const entries = [...workspace.tabs].filter(([, tab]) => tab.snapshot);
  const active = entries.findIndex(([key]) => key === workspace.active);
  const tabs = entries
    .slice(0, 32)
    .map(([, tab]) => ({ ...tab.snapshot(), label: tab.label, pinned: Boolean(tab.pinned) }));
  savePreference(workspaceKey, JSON.stringify({ schema, active, tabs }));
}

document.addEventListener('studio:workspace', () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWorkspace, 180);
});
window.addEventListener('pagehide', (event) => {
  saveWorkspace();
  if (!event.persisted) for (const tab of workspace.tabs.values()) tab.unload?.();
});
for (const id of ['restore-workspace', 'save-drafts']) {
  const control = byId(id);
  control.checked = storageValue(id, id === 'restore-workspace' ? 'true' : 'false') === 'true';
  control.addEventListener('change', () => {
    savePreference(id, String(control.checked));
    saveWorkspace();
  });
}

function openAdministration() {
  if (workspace.tabs.has('admin')) {
    workspace.activate('admin');
    return;
  }
  const metrics = element('dl', { class: 'metrics' });
  const feedback = element('span', { role: 'status' });
  const refresh = element('button', { type: 'button', onclick: () => void load() }, 'Refresh');
  const checkpoint = element(
    'button',
    { type: 'button', disabled: info?.readOnly, onclick: () => void runCheckpoint() },
    'Run checkpoint',
  );
  const backup = element(
    'button',
    {
      type: 'button',
      onclick: () => {
        if (workspace.tabs.has('backups')) workspace.activate('backups');
        else workspace.open('backups', 'Backups', backupPane(info?.readOnly));
      },
    },
    'Backups',
  );
  const inspections = [
    ['Storage', () => adminDataPane('/database/storage', 'Storage')],
    [
      'DuckDB settings',
      () =>
        adminDataPane('/database/settings', 'DuckDB settings', {
          settings: true,
          note: 'Runtime changes last until the database instance reopens.',
        }),
    ],
    ['Checkpoints', () => adminDataPane('/checkpoint/history', 'Checkpoint history')],
    ['Extensions', () => adminDataPane('/extensions', 'Extensions', { extensions: info?.extensionsEnabled })],
    ['Active queries', () => adminDataPane('/query/active', 'Active queries')],
    ['Logs', logsPane],
  ].map(([title, pane]) =>
    element(
      'button',
      {
        type: 'button',
        onclick: () => {
          if (workspace.tabs.has(title)) workspace.activate(title);
          else workspace.open(title, title, pane());
        },
      },
      title,
    ),
  );
  const content = element(
    'div',
    {},
    element('div', { class: 'pane-toolbar' }, refresh, checkpoint, backup, ...inspections, feedback),
    element('div', { class: 'pane-body' }, metrics),
  );
  workspace.open('admin', 'Administration', content);
  void load();

  async function load() {
    try {
      const result = await api('/database/info');
      const entries = [
        ['Database', result.filename],
        ['Catalog', result.catalog],
        ['DuckDB version', result.version],
        ['File size', formatBytes(result.fileBytes)],
        ['WAL size', formatBytes(result.walBytes)],
        ['Configured memory limit', result.memoryLimit],
        ['Mode', result.readOnly ? 'Read only' : 'Read / write'],
        ['Connections', result.connections],
        ['Active transactions', result.openTransactions],
        ['Active queries', result.active],
        ['Queued queries', result.queued],
        ['Checkpoint state', result.checkpoint.state],
        ['Last successful checkpoint', result.checkpoint.lastSuccess ?? 'Unavailable'],
      ];
      metrics.replaceChildren(
        ...entries.flatMap(([label, value]) => [element('dt', {}, label), element('dd', {}, String(value))]),
      );
    } catch (error) {
      feedback.textContent = error.message;
    }
  }

  async function runCheckpoint() {
    checkpoint.disabled = true;
    feedback.textContent = 'Running checkpoint…';
    try {
      const { outcome } = await api('/checkpoint', { method: 'POST' });
      feedback.textContent = `Checkpoint ${outcome}`;
      await Promise.all([load(), refreshMetrics()]);
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      checkpoint.disabled = info?.readOnly ?? false;
    }
  }
}

const theme = byId('theme');
theme.value = storageValue('theme', 'system');
if (!theme.value) theme.value = 'system';
function applyTheme() {
  document.documentElement.dataset.theme =
    theme.value === 'system' ? (preferredTheme.matches ? 'dark' : 'light') : theme.value;
  document.dispatchEvent(new Event('studio:theme'));
}
theme.addEventListener('change', () => {
  savePreference('theme', theme.value);
  applyTheme();
});
preferredTheme.addEventListener('change', applyTheme);
applyTheme();

const explorer = byId('explorer');
const splitter = byId('splitter');
const toggleExplorer = byId('toggle-explorer');
let sidebarWidth = Number(storageValue('explorer-width', '235')) || 235;
function setWidth(value, save = false) {
  sidebarWidth = Math.min(520, Math.max(160, Math.round(value)));
  byId('workspace').style.setProperty('--sidebar', `${sidebarWidth}px`);
  splitter.setAttribute('aria-valuenow', String(sidebarWidth));
  if (save) savePreference('explorer-width', String(sidebarWidth));
}
setWidth(sidebarWidth);
splitter.addEventListener('pointerdown', (event) => splitter.setPointerCapture(event.pointerId));
splitter.addEventListener('pointermove', (event) => {
  if (splitter.hasPointerCapture(event.pointerId))
    setWidth(event.clientX - explorer.getBoundingClientRect().left);
});
splitter.addEventListener('lostpointercapture', () => setWidth(sidebarWidth, true));
splitter.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    setWidth(sidebarWidth + (event.key === 'ArrowLeft' ? -10 : 10), true);
  }
});
toggleExplorer.addEventListener('click', () => {
  const collapsed = byId('workspace').classList.toggle('collapsed');
  explorer.inert = collapsed;
  splitter.inert = collapsed;
  toggleExplorer.setAttribute('aria-expanded', String(!collapsed));
});

byId('preferences').addEventListener('click', () => byId('settings').showModal());
byId('drop-schema').addEventListener('click', () => {
  if (!schema) return;
  byId('settings').close();
  removeSchema(schema, () => void refreshExplorer().catch(report));
});
byId('system-schemas').checked = storageValue('system-schemas') === 'true';
byId('system-schemas').addEventListener('change', (event) => {
  savePreference('system-schemas', String(event.target.checked));
  void refreshExplorer().catch(report);
});
byId('show-password').addEventListener('change', (event) => {
  byId('login-form').elements.password.type = event.target.checked ? 'text' : 'password';
});
byId('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  byId('login-error').textContent = '';
  try {
    await showStudio(
      await api('/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(form)) }),
    );
    form.reset();
  } catch (error) {
    if (studio.hidden) byId('login-error').textContent = error.message;
    else report(error);
  } finally {
    button.disabled = false;
  }
});
byId('logout').addEventListener('click', async () => {
  try {
    await api('/auth/logout', { method: 'POST' });
    showLogin();
  } catch (error) {
    report(error);
  }
});
document.addEventListener('studio:expired', () => showLogin('Your session expired. Sign in to reconnect.'));
schemaSelect.addEventListener('change', () => {
  schema = schemaSelect.value;
  byId('drop-schema').disabled = Boolean(info?.readOnly) || !schema;
  void loadObjects().catch(report);
});
objectSearch.addEventListener('input', renderObjects);
byId('refresh').addEventListener('click', () => void refreshExplorer().catch(report));
byId('new-query').addEventListener('click', () => newQuery());
for (const [id, title, saved] of [
  ['query-history', 'Query history', false],
  ['saved-queries', 'Saved queries', true],
]) {
  byId(id).addEventListener('click', () => {
    if (workspace.tabs.has(id)) workspace.activate(id);
    else workspace.open(id, title, queryLibraryView({ saved, openQuery: newQuery, notify }));
  });
}
byId('new-table').addEventListener('click', () => {
  const current = schema;
  if (current)
    void designTable(current, (name) => {
      notify(`Created table ${name}`);
      void refreshExplorer(current).catch(report);
    }).catch(report);
});
byId('administration').addEventListener('click', openAdministration);
byId('import-data').addEventListener('click', () => {
  const current = schema;
  if (!current) return;
  const key = `import:${current}`;
  if (workspace.tabs.has(key)) workspace.activate(key);
  else
    workspace.open(
      key,
      'Import',
      importView(current, notify, () => void refreshExplorer(current).catch(report)),
    );
});
const schemaDialog = byId('schema-dialog');
const schemaName = byId('schema-name');
const schemaIfNotExists = byId('schema-if-not-exists');
byId('new-schema').addEventListener('click', () => {
  schemaName.value = '';
  schemaIfNotExists.checked = false;
  byId('schema-error').textContent = '';
  byId('schema-preview').textContent = '';
  schemaDialog.showModal();
  schemaName.focus();
});
byId('cancel-schema').addEventListener('click', () => schemaDialog.close());
function previewSchema() {
  byId('schema-preview').textContent = schemaName.value
    ? `CREATE SCHEMA ${schemaIfNotExists.checked ? 'IF NOT EXISTS ' : ''}"${schemaName.value.replaceAll('"', '""')}"`
    : '';
}
schemaName.addEventListener('input', previewSchema);
schemaIfNotExists.addEventListener('change', previewSchema);
byId('schema-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const { name } = await api('/schemas', {
      method: 'POST',
      body: { name: schemaName.value, ifNotExists: schemaIfNotExists.checked },
    });
    schemaDialog.close();
    await refreshExplorer(name);
    notify(`Created schema ${name}`);
  } catch (error) {
    byId('schema-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

try {
  await showStudio(await api('/auth/session'));
} catch (error) {
  showLogin(error.status === 401 ? '' : error.message);
}
