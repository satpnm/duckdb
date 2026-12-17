import { api } from './api.js';
import { dataGrid, element } from './dom.js';
import { downloadLink } from './transfers.js';

export function adminDataPane(path, title, options = {}) {
  const body = element('div', { class: 'pane-body' });
  const status = element('span', { role: 'status' });
  const view = element(
    'div',
    {},
    element(
      'div',
      { class: 'pane-toolbar' },
      element('strong', {}, title),
      element('button', { type: 'button', onclick: () => void load() }, 'Refresh'),
      status,
    ),
    body,
  );
  if (options.extensions) {
    const name = element('input', { 'aria-label': 'Extension name', placeholder: 'Extension name' });
    view.firstChild.append(
      name,
      ...['install', 'load'].map((action) =>
        element(
          'button',
          {
            type: 'button',
            onclick: async () => {
              try {
                await api(`/extensions/${action}`, { method: 'POST', body: { name: name.value.trim() } });
                await load();
              } catch (error) {
                status.textContent = error.message;
              }
            },
          },
          action === 'install' ? 'Install' : 'Load',
        ),
      ),
    );
  }
  if (options.settings) {
    const setting = element(
      'select',
      { 'aria-label': 'Runtime setting' },
      ...['threads', 'memory_limit', 'max_temp_directory_size'].map((name) =>
        element('option', { value: name }, name),
      ),
    );
    const value = element('input', { 'aria-label': 'Runtime setting value', placeholder: 'Value' });
    view.firstChild.append(
      setting,
      value,
      element(
        'button',
        {
          type: 'button',
          onclick: async () => {
            try {
              const name = setting.value;
              await api('/database/settings', {
                method: 'PATCH',
                body: { name, value: name === 'threads' ? Number(value.value) : value.value },
              });
              await load();
            } catch (error) {
              status.textContent = error.message;
            }
          },
        },
        'Apply runtime setting',
      ),
    );
  }
  void load();
  return view;
  async function load() {
    status.textContent = 'Loading…';
    try {
      const rows = await api(path);
      const keys = Object.keys(rows[0] ?? {});
      body.replaceChildren(
        rows.length
          ? dataGrid(
              keys.map((name) => ({ name, type: '' })),
              rows.map((row) => keys.map((name) => row[name] ?? null)),
            )
          : element('p', {}, 'No entries'),
      );
      status.textContent = options.note ?? '';
    } catch (error) {
      status.textContent = error.message;
    }
  }
}

export function logsPane() {
  const files = element('select', { 'aria-label': 'Log file', onchange: () => void show() });
  const level = element(
    'select',
    { 'aria-label': 'Log level', onchange: render },
    ...[
      ['', 'Any level'],
      ['10', 'Trace'],
      ['20', 'Debug'],
      ['30', 'Info'],
      ['40', 'Warn'],
      ['50', 'Error'],
      ['60', 'Fatal'],
    ].map(([value, label]) => element('option', { value }, label)),
  );
  const status = element('span', { role: 'status' });
  const download = element('span', {});
  const output = element('pre', { class: 'pane-body' });
  const pane = element(
    'div',
    {},
    element(
      'div',
      { class: 'pane-toolbar' },
      files,
      level,
      element('button', { type: 'button', onclick: () => void list() }, 'Refresh logs'),
      download,
      status,
    ),
    output,
  );
  let contents = '';
  void list();
  return pane;

  async function list() {
    try {
      const current = files.value;
      const names = await api('/logs');
      files.replaceChildren(
        ...names.map((name) => element('option', { value: name, selected: name === current }, name)),
      );
      await show();
    } catch (error) {
      status.textContent = error.message;
    }
  }
  async function show() {
    download.replaceChildren();
    contents = '';
    if (files.value) {
      try {
        const path = `/logs/${encodeURIComponent(files.value)}`;
        contents = (await api(path)).text;
        download.append(downloadLink(`/api/v1${path}/download`, 'Download log'));
        status.textContent = 'Recent entries';
      } catch (error) {
        status.textContent = error.message;
      }
    } else {
      status.textContent = 'No log files';
    }
    render();
  }
  function render() {
    output.textContent = level.value
      ? contents
          .split('\n')
          .filter((line) => {
            try {
              return String(JSON.parse(line).level) === level.value;
            } catch {
              return false;
            }
          })
          .join('\n')
      : contents;
  }
}
