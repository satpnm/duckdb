import { api } from './api.js';
import { dataGrid, element, inspectValue, showDialog } from './dom.js';

export function importView(schema, notify, refresh) {
  const file = element('input', { type: 'file', accept: '.csv,.tsv,.json,.ndjson,.parquet,.xlsx' });
  const destination = element('input', { required: true, placeholder: 'Destination Table' });
  const mode = options([
    ['create', 'Create Table'],
    ['append', 'Append Rows'],
    ['replace', 'Replace Rows'],
  ]);
  const duplicates = options([
    ['reject', 'Reject Duplicates'],
    ['ignore', 'Ignore Conflicts'],
    ['update', 'Update Conflicts'],
  ]);
  const delimiter = element('input', { maxlength: 4, placeholder: 'Auto' });
  const header = options([
    ['auto', 'Detect Header'],
    ['true', 'File Has Header'],
    ['false', 'No Header'],
  ]);
  const reject = element('input', { type: 'checkbox' });
  const feedback = element('p', { role: 'status' });
  const output = element('div', { class: 'transfer-preview' });
  const mapping = [];
  const confirm = element('input', { autocomplete: 'off' });
  const confirmLabel = element('label', { hidden: true }, 'Type Table Name to Confirm Replacement', confirm);
  mode.addEventListener('change', () => {
    confirmLabel.hidden = mode.value !== 'replace';
  });
  let id;
  let running = false;
  const preview = element('button', { type: 'button', onclick: () => void inspect() }, 'Upload and Preview');
  const execute = element(
    'button',
    { type: 'button', class: 'primary', disabled: true, onclick: () => void start() },
    'Import Rows',
  );
  const cancel = element(
    'button',
    { type: 'button', disabled: true, onclick: () => void cancelJob('import', id, feedback) },
    'Cancel Operation',
  );
  const content = element(
    'div',
    { class: 'operation-pane' },
    element(
      'div',
      { class: 'operation-form' },
      element('h2', {}, `Import into ${schema}`),
      element('label', {}, 'Source File', file),
      element('label', {}, 'Delimiter', delimiter),
      element('label', {}, 'CSV Header', header),
      element('label', {}, 'Destination Table', destination),
      element('label', {}, 'Write Mode', mode),
      element('label', {}, 'Duplicate Handling', duplicates),
      element(
        'label',
        { class: 'checkbox' },
        reject,
        'Continue on Invalid CSV Rows and Save a Rejection Report',
      ),
      confirmLabel,
      element('div', { class: 'filter-group-actions' }, preview, execute, cancel),
      feedback,
    ),
    output,
  );
  file.addEventListener('change', () => {
    execute.disabled = true;
    output.replaceChildren();
    const selected = file.files[0]?.name;
    if (selected && !destination.value) destination.value = selected.replace(/\.[^.]+$/, '');
  });

  function csvOptions() {
    return {
      delimiter: delimiter.value || undefined,
      header: header.value === 'auto' ? undefined : header.value === 'true',
    };
  }

  async function inspect() {
    if (!file.files.length) {
      feedback.textContent = 'Choose a source file';
      return;
    }
    preview.disabled = execute.disabled = true;
    feedback.textContent = 'Uploading and sampling the file…';
    try {
      if (id) await api(`/import/${id}`, { method: 'DELETE' }).catch(() => {});
      const source = file.files[0];
      const uploaded = await api(`/import/upload?filename=${encodeURIComponent(source.name)}`, {
        method: 'POST',
        body: source,
        contentType: 'application/octet-stream',
      });
      id = uploaded.id;
      const sample = await api(`/import/${id}/preview`, { method: 'POST', body: csvOptions() });
      mapping.length = 0;
      const mappings = sample.columns.map(({ name, type }) => {
        const target = element('input', { value: name, maxlength: 256 });
        const typeOverride = element('input', { placeholder: 'Keep Inferred Type', maxlength: 8000 });
        mapping.push({ source: name, target, typeOverride });
        return element(
          'div',
          { class: 'filter-group-actions' },
          element('label', {}, `${name} · ${type}`, target),
          element('label', {}, 'Type Override', typeOverride),
        );
      });
      output.replaceChildren(
        element('h3', {}, 'Source Preview'),
        dataGrid(sample.columns, sample.rows, { inspect: inspectValue }),
        element('div', { class: 'operation-form' }, element('h3', {}, 'Column Mapping'), ...mappings),
      );
      feedback.textContent = `Sampled ${sample.rows.length} rows from ${source.name}`;
      execute.disabled = false;
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      preview.disabled = false;
    }
  }

  async function start() {
    if (!id || running || !destination.reportValidity()) return;
    running = true;
    preview.disabled = execute.disabled = true;
    cancel.disabled = false;
    try {
      await api(`/import/${id}/execute`, {
        method: 'POST',
        body: {
          ...csvOptions(),
          schema,
          table: destination.value,
          mode: mode.value,
          duplicates: duplicates.value,
          confirmation: confirm.value || undefined,
          skipInvalid: reject.checked,
          mapping: mapping
            .filter(({ target }) => target.value)
            .map(({ source, target, typeOverride }) => ({
              source,
              destination: target.value,
              type: typeOverride.value.trim() || undefined,
            })),
        },
      });
      const job = await monitor('import', id, feedback);
      if (job.status === 'completed') {
        execute.disabled = true;
        feedback.textContent = `Imported ${job.summary.rows} rows · ${job.summary.rejected} rejected`;
        if (job.hasRejectedRecords)
          output.prepend(downloadLink(`/api/v1/import/${id}/rejected-records`, 'Download Rejected Records'));
        notify('Import completed');
        refresh();
      }
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      running = false;
      preview.disabled = false;
      cancel.disabled = true;
    }
  }
  return content;
}

export function showExport(schema, table, filters, selected = []) {
  const form = element('form', { class: 'dialog-body' });
  const dialog = element('dialog', { 'aria-label': 'Export Table' }, form);
  const format = options([
    ['csv', 'CSV'],
    ['tsv', 'TSV'],
    ['json', 'JSON'],
    ['ndjson', 'NDJSON'],
    ['parquet', 'Parquet'],
  ]);
  const filtered = element('input', {
    type: 'checkbox',
    checked: Boolean(filters.where || filters.order || filters.filter),
  });
  const onlySelected = element('input', { type: 'checkbox', checked: selected.length > 0 });
  const safe = element('input', { type: 'checkbox' });
  const includeHeader = element('input', { type: 'checkbox', checked: true });
  const feedback = element('p', { role: 'status' });
  const output = element('div', {});
  const start = element('button', { type: 'submit', class: 'primary' }, 'Export');
  let id;
  const cancel = element(
    'button',
    { type: 'button', disabled: true, onclick: () => void cancelJob('export', id, feedback) },
    'Cancel Export',
  );
  form.append(
    element('h2', {}, `Export ${table}`),
    element('label', {}, 'File Format', format),
    element('label', { class: 'checkbox' }, filtered, 'Use Filters and Sort Order from This Tab'),
    selected.length > 0 &&
      element('label', { class: 'checkbox' }, onlySelected, `Only Selected Rows (${selected.length})`),
    element('label', { class: 'checkbox' }, includeHeader, 'Include Column Names in CSV or TSV'),
    element('label', { class: 'checkbox' }, safe, 'Use Spreadsheet-Safe Text for CSV or TSV'),
    feedback,
    output,
    element(
      'div',
      { class: 'actions' },
      element('button', { type: 'button', onclick: () => dialog.close() }, 'Close'),
      cancel,
      start,
    ),
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    start.disabled = true;
    output.replaceChildren();
    try {
      const job = await api('/export', {
        method: 'POST',
        body: {
          schema,
          table,
          format: format.value,
          where: filtered.checked ? filters.where : '',
          order: filtered.checked ? filters.order : '',
          filter: filtered.checked ? filters.filter : undefined,
          selected: onlySelected.checked ? selected : undefined,
          header: includeHeader.checked,
          spreadsheetSafe: safe.checked,
        },
      });
      id = job.id;
      cancel.disabled = false;
      const finished = await monitor('export', id, feedback);
      if (finished.status === 'completed')
        output.replaceChildren(
          downloadLink(`/api/v1/export/${id}/download`, `Download ${finished.filename}`),
        );
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      start.disabled = false;
      cancel.disabled = true;
    }
  });
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  showDialog(dialog);
}

async function monitor(kind, id, feedback) {
  for (;;) {
    const job = await api(`/${kind}/${id}/status`);
    feedback.textContent = job.error ?? `${kind}: ${job.status}`;
    if (['completed', 'failed', 'cancelled'].includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
}

async function cancelJob(kind, id, feedback) {
  if (!id) return;
  try {
    await api(`/${kind}/${id}/cancel`, { method: 'POST' });
  } catch (error) {
    feedback.textContent = error.message;
  }
}

export function downloadLink(path, label) {
  return element('a', { class: 'download-link', href: path, download: true }, label);
}

function options(rows) {
  return element('select', {}, ...rows.map(([value, label]) => element('option', { value }, label)));
}
