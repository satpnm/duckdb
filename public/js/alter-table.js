import { api } from './api.js';
import { element, showDialog } from './dom.js';
import { simpleType, typeControl } from './type-control.js';

const operations = [
  ['renameTable', 'Rename table'],
  ['renameColumn', 'Rename column'],
  ['addColumn', 'Add column'],
  ['dropColumn', 'Drop column'],
  ['changeType', 'Change column type'],
  ['setDefault', 'Set default'],
  ['dropDefault', 'Drop default'],
  ['setNotNull', 'Set NOT NULL'],
  ['dropNotNull', 'Drop NOT NULL'],
  ['comment', 'Edit table comment'],
];

export async function alterTable(path, table, metadata) {
  const { primitive } = await api('/types');
  const form = element('form', { class: 'dialog-body' });
  const dialog = element('dialog', { class: 'wide-dialog', 'aria-label': 'Alter table' }, form);
  const operation = element(
    'select',
    { onchange: draw },
    ...operations.map(([value, label]) => element('option', { value }, label)),
  );
  const fields = element('div', { class: 'operation-form' });
  const output = element('pre', { class: 'preview', tabindex: '0' });
  const error = element('p', { role: 'alert' });
  const submit = element('button', { type: 'submit', disabled: true, class: 'primary' }, 'Apply change');
  const show = element('button', { type: 'button', onclick: () => void preview() }, 'Preview SQL');
  form.append(
    element('h2', {}, `Alter ${table}`),
    element('label', {}, 'Operation', operation),
    fields,
    output,
    error,
    element(
      'div',
      { class: 'actions' },
      element('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      show,
      submit,
    ),
  );
  let fieldsState;
  let revision = 0;
  let previewed;
  let applied;
  draw();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!previewed) return;
    submit.disabled = true;
    try {
      await api(path, {
        method: 'PATCH',
        body: { change: previewed, confirmation: fieldsState.confirmation },
      });
      applied = previewed;
      dialog.close();
    } catch (cause) {
      error.textContent = cause.message;
      submit.disabled = false;
    }
  });
  await modal(dialog);
  return applied;

  function dirty() {
    revision++;
    previewed = null;
    submit.disabled = true;
    output.textContent = '';
    error.textContent = '';
  }
  function draw() {
    dirty();
    const mode = operation.value;
    fieldsState = {
      column: metadata.columns[0]?.name ?? '',
      name: '',
      expression: '',
      comment: metadata.comment ?? '',
      confirmation: '',
      type: simpleType(),
    };
    const choose = element(
      'select',
      {
        onchange: (event) => {
          fieldsState.column = event.currentTarget.value;
          dirty();
        },
      },
      ...metadata.columns.map(({ name }) => element('option', { value: name }, name)),
    );
    const field = (key, label) =>
      element(
        'label',
        {},
        label,
        element('input', {
          value: fieldsState[key],
          required: key !== 'comment' && key !== 'confirmation',
          oninput: (event) => {
            fieldsState[key] = event.currentTarget.value;
            if (key !== 'confirmation') dirty();
          },
        }),
      );
    fields.replaceChildren();
    if (!['renameTable', 'addColumn', 'comment'].includes(mode))
      fields.append(element('label', {}, 'Column', choose));
    if (['renameTable', 'renameColumn', 'addColumn'].includes(mode)) fields.append(field('name', 'New name'));
    if (['addColumn', 'changeType'].includes(mode))
      fields.append(
        typeControl(
          fieldsState.type,
          primitive,
          (type) => {
            fieldsState.type = type;
          },
          dirty,
        ),
      );
    if (mode === 'setDefault') fields.append(field('expression', 'Default expression'));
    if (mode === 'comment') fields.append(field('comment', 'Comment'));
    if (['dropColumn', 'changeType'].includes(mode))
      fields.append(field('confirmation', 'Type the table name to confirm'));
  }
  async function preview() {
    if (!form.reportValidity()) return;
    const { column, name, type, expression, comment } = fieldsState;
    const change = { operation: operation.value, column, name, type, expression, comment };
    if (operation.value === 'addColumn') change.column = { name, type, nullable: true };
    if (operation.value === 'comment') delete change.column;
    const expected = revision;
    show.disabled = true;
    try {
      const result = await api(path, { method: 'PATCH', body: { change, preview: true } });
      if (expected === revision) {
        output.textContent = result.sql;
        previewed = change;
        submit.disabled = false;
      }
    } catch (cause) {
      error.textContent = cause.message;
    } finally {
      show.disabled = false;
    }
  }
}

export async function removeTable(path, schema, table, truncate) {
  const operation = truncate ? 'Truncate table' : 'Drop table';
  const form = element('form', { class: 'dialog-body' });
  const confirm = element('input', { required: true, autocomplete: 'off' });
  const error = element('p', { role: 'alert' });
  const submit = element('button', { type: 'submit', class: 'danger' }, operation);
  const dialog = element('dialog', { 'aria-label': operation }, form);
  const quote = (value) => `"${value.replaceAll('"', '""')}"`;
  form.append(
    element('h2', {}, operation),
    element('pre', { class: 'preview' }, `${operation.toUpperCase()} ${quote(schema)}.${quote(table)}`),
    element('label', {}, 'Type the table name to confirm', confirm),
    error,
    element(
      'div',
      { class: 'actions' },
      element('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      submit,
    ),
  );
  let done = false;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await api(truncate ? `${path}/truncate` : path, {
        method: truncate ? 'POST' : 'DELETE',
        body: { confirmation: confirm.value },
      });
      done = true;
      dialog.close();
    } catch (cause) {
      error.textContent = cause.message;
    } finally {
      submit.disabled = false;
    }
  });
  await modal(dialog);
  return done;
}

async function modal(dialog) {
  document.body.append(dialog);
  const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  showDialog(dialog);
  await closed;
  dialog.remove();
}
