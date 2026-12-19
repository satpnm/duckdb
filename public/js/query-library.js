import { api } from './api.js';
import { downloadText, element, showDialog } from './dom.js';

export async function saveQuery(sql, notify, entry = {}) {
  const form = element('form', { class: 'dialog-body' });
  const dialog = element('dialog', { 'aria-label': 'Save SQL query' }, form);
  const input = (name, label, value = '', required = false) =>
    element('label', {}, label, element('input', { name, value, maxlength: 200, required }));
  const error = element('p', { role: 'alert' });
  const submit = element('button', { type: 'submit', class: 'primary' }, 'Save query');
  form.append(
    element('h2', {}, 'Save SQL query'),
    input('name', 'Name', entry.name, true),
    input('folder', 'Folder', entry.folder),
    input('tags', 'Tags, comma separated', entry.tags?.join(', ')),
    element(
      'label',
      {},
      'Description',
      element('textarea', { name: 'description', rows: 2, maxlength: 2000 }, entry.description ?? ''),
    ),
    error,
    element(
      'div',
      { class: 'actions' },
      element('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      submit,
    ),
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    const fields = Object.fromEntries(new FormData(form));
    const body = {
      ...fields,
      tags: fields.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      sql,
    };
    try {
      await api(entry.id ? `/saved-queries/${entry.id}` : '/saved-queries', {
        method: entry.id ? 'PATCH' : 'POST',
        body,
      });
      notify('Query saved');
      dialog.close('saved');
    } catch (cause) {
      error.textContent = cause.message;
    } finally {
      submit.disabled = false;
    }
  });
  return openDialog(dialog);
}

export function queryLibraryView({ saved, openQuery, notify }) {
  const path = saved ? '/saved-queries' : '/query/history';
  const output = element('div', { class: 'library-items' });
  let current = [];
  const file = element('input', {
    type: 'file',
    hidden: true,
    accept: '.json,application/json',
    onchange: async () => {
      const item = file.files[0];
      if (!item) return;
      try {
        if (item.size > 248000) throw new Error('Choose a saved-query JSON file under 248 KB');
        const values = JSON.parse(await item.text());
        const imported = await api('/saved-queries/import', { method: 'POST', body: values });
        notify(`Imported ${imported.ids.length} saved queries`);
        await load();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        file.value = '';
      }
    },
  });
  const search = element('input', {
    type: 'search',
    placeholder: 'Search…',
    'aria-label': saved ? 'Search saved queries' : 'Search query history',
  });
  const status = element('p', { class: 'pane-message', role: 'status' });
  const filter = saved
    ? null
    : element(
        'select',
        { 'aria-label': 'Query status' },
        ...[
          ['', 'All statuses'],
          ['completed', 'Completed'],
          ['failed', 'Failed'],
        ].map(([value, name]) => element('option', { value }, name)),
      );
  const toolbar = element(
    'div',
    { class: 'pane-toolbar' },
    search,
    filter,
    element('button', { type: 'button', onclick: () => void load() }, 'Refresh'),
    !saved && element('button', { type: 'button', onclick: () => void remove() }, 'Clear history'),
    saved && element('button', { type: 'button', onclick: () => file.click() }, 'Import JSON'),
    saved &&
      element(
        'button',
        {
          type: 'button',
          onclick: () => {
            downloadText('saved-queries.json', JSON.stringify(current, null, 2), 'application/json');
          },
        },
        'Export matching',
      ),
    file,
  );
  const view = element('div', {}, toolbar, status, output);
  let timer;
  let pending;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void load(), 180);
  });
  filter?.addEventListener('change', () => void load());
  void load();
  return view;

  async function load() {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    try {
      const parameters = new URLSearchParams({ search: search.value });
      if (filter?.value) parameters.set('status', filter.value);
      const entries = await api(`${path}?${parameters}`, { signal: controller.signal });
      current = entries;
      status.textContent = entries.length ? '' : 'No queries match.';
      output.replaceChildren(
        ...entries.map((entry) => {
          const label = saved
            ? [entry.folder, entry.name].filter(Boolean).join(' / ')
            : `${new Date(entry.executedAt).toLocaleString()} · ${entry.status} · ${entry.durationMs} ms`;
          return element(
            'article',
            { class: 'library-entry' },
            element('strong', {}, label),
            entry.description && element('p', {}, entry.description),
            element('pre', { class: 'preview' }, entry.sql.slice(0, 500)),
            element(
              'div',
              { class: 'filter-group-actions' },
              element('button', { type: 'button', onclick: () => openQuery(entry.sql) }, 'Open in query tab'),
              saved &&
                element(
                  'button',
                  {
                    type: 'button',
                    onclick: async () => {
                      if ((await saveQuery(entry.sql, notify, entry)) === 'saved') await load();
                    },
                  },
                  'Edit details',
                ),
              element('button', { type: 'button', onclick: () => void remove(entry.id) }, 'Delete'),
            ),
          );
        }),
      );
    } catch (cause) {
      if (cause.name !== 'AbortError') status.textContent = cause.message;
    }
  }

  async function remove(id) {
    const title = id ? 'Delete query' : 'Clear query history';
    const dialog = element(
      'dialog',
      { 'aria-label': title },
      element(
        'form',
        { method: 'dialog', class: 'dialog-body' },
        element(
          'p',
          {},
          id ? 'Remove this entry from the query library?' : 'Remove all query history for this account?',
        ),
        element(
          'div',
          { class: 'actions' },
          element('button', { value: 'cancel' }, 'Cancel'),
          element('button', { value: 'confirm', class: 'danger' }, title),
        ),
      ),
    );
    if ((await openDialog(dialog)) !== 'confirm') return;
    try {
      await api(id ? `${path}/${id}` : path, { method: 'DELETE' });
      await load();
    } catch (error) {
      notify(error.message);
    }
  }
}

async function openDialog(dialog) {
  document.body.append(dialog);
  const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  showDialog(dialog);
  await closed;
  const answer = dialog.returnValue;
  dialog.remove();
  return answer;
}
