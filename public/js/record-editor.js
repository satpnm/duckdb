import { api } from './api.js';
import { element, showDialog } from './dom.js';

export function editRecord(path, columns, metadata, record, notify, duplicate = false) {
  const editing = Boolean(record) && !duplicate;
  const result = { saved: false };
  const rows = columns.filter(
    ({ name }) => !metadata.columns.find((column) => column.name === name)?.expression,
  );
  const state = rows.map((column) => ({
    column,
    value: record && Object.hasOwn(record, column.name) ? structuredClone(record[column.name]) : null,
    included:
      duplicate ||
      (!editing &&
        metadata.primaryKey.includes(column.name) &&
        !metadata.columns.find((item) => item.name === column.name)?.default),
  }));
  const form = element('form', { class: 'dialog-body record-form' });
  const title = editing ? 'Edit Record' : duplicate ? 'Duplicate Record' : 'Insert Record';
  const dialog = element('dialog', { class: 'wide-dialog', 'aria-label': title }, form);
  const message = element('p', { role: 'alert' });
  const submit = element('button', { type: 'submit', class: 'primary' }, 'Save Record');
  form.append(
    element('h2', {}, title),
    element('p', {}, 'Select the columns to write.'),
    ...state.map((field) => {
      const { column } = field;
      const include = element('input', {
        type: 'checkbox',
        checked: field.included,
        onchange: () => {
          field.included = include.checked;
        },
      });
      return element(
        'fieldset',
        { class: 'record-field' },
        element('legend', {}, column.name),
        element('code', {}, column.type),
        element('label', { class: 'checkbox' }, include, editing ? 'Update This Value' : 'Supply a Value'),
        valueControl(
          column.logicalType,
          field.value,
          (value) => {
            field.value = value;
            field.included = include.checked = true;
          },
          column.name,
        ),
      );
    }),
    message,
    element(
      'div',
      { class: 'actions' },
      element('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      submit,
    ),
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(
      state.filter((field) => field.included).map((field) => [field.column.name, field.value]),
    );
    const change = editing
      ? { operation: 'update', values, original: record }
      : { operation: 'insert', values };
    submit.disabled = true;
    try {
      await api(path, { method: 'POST', body: { changes: [change] } });
      result.saved = true;
      dialog.close();
      notify(editing ? 'Record updated' : 'Record inserted');
    } catch (error) {
      message.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
  return show(dialog, result);
}

export function deleteRecords(path, table, keys, notify) {
  const result = { saved: false };
  const form = element('form', { class: 'dialog-body' });
  const dialog = element('dialog', { 'aria-label': 'Delete Record' }, form);
  const name = element('input', { required: true, autocomplete: 'off' });
  const error = element('p', { role: 'alert' });
  const submit = element('button', { type: 'submit', class: 'danger' }, 'Delete Record');
  form.append(
    element('h2', {}, keys.length === 1 ? 'Delete Record' : `Delete ${keys.length} Records`),
    element('p', {}, `Type ${table} to confirm.`),
    element('pre', { class: 'preview value-preview' }, JSON.stringify(keys, null, 2)),
    element('label', {}, 'Table Name', name),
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
    try {
      await api(path, {
        method: 'POST',
        body: {
          changes: keys.map((original) => ({ operation: 'delete', original })),
          confirmation: name.value,
        },
      });
      result.saved = true;
      dialog.close();
      notify(keys.length === 1 ? 'Record deleted' : `${keys.length} records deleted`);
    } catch (cause) {
      error.textContent = cause.message;
    } finally {
      submit.disabled = false;
    }
  });
  return show(dialog, result);
}

async function show(dialog, result) {
  document.body.append(dialog);
  const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  showDialog(dialog);
  await closed;
  dialog.remove();
  return result.saved;
}

function valueControl(type, initial, change, label, depth = 0) {
  let value = initial;
  const body = element('div', { class: 'value-control' });
  const editor = element('div', { class: 'value-editor' });
  const nullCheck = element('input', {
    type: 'checkbox',
    checked: value === null,
    onchange: () => {
      value = nullCheck.checked ? null : defaultValue(type);
      change(value);
      draw();
    },
  });
  body.append(element('label', { class: 'checkbox' }, nullCheck, 'NULL'), editor);
  const set = (next) => {
    value = next;
    change(next);
  };

  function draw() {
    editor.replaceChildren();
    if (value === null) return;
    if (depth >= 9 || type.length > 100 || (Array.isArray(value) && value.length > 100)) {
      const raw = element(
        'textarea',
        {
          'aria-label': label,
          rows: 4,
          oninput: (event) => {
            try {
              const parsed = JSON.parse(event.currentTarget.value);
              raw.setCustomValidity('');
              set(parsed);
            } catch {
              raw.setCustomValidity('Enter valid JSON');
            }
          },
        },
        JSON.stringify(value, null, 2),
      );
      editor.append(raw);
      return;
    }
    if (type.entryNames) {
      editor.append(
        ...type.entryNames.map((name, index) =>
          child(name, type.entryTypes[index], value[name], (next) => {
            set(Object.fromEntries(type.entryNames.map((key) => [key, key === name ? next : value[key]])));
          }),
        ),
      );
    } else if (type.memberTags) {
      const tag = element(
        'select',
        {
          'aria-label': 'Union Member',
          onchange: (event) => {
            set({ tag: event.currentTarget.value, value: null });
            draw();
          },
        },
        ...type.memberTags.map((name) =>
          element('option', { value: name, selected: name === value.tag }, name),
        ),
      );
      const index = type.memberTags.indexOf(value.tag);
      editor.append(
        tag,
        child('Member Value', type.memberTypes[index], value.value, (next) =>
          set({ tag: value.tag, value: next }),
        ),
      );
    } else if (type.keyType || type.valueType) {
      const map = Boolean(type.keyType);
      const fixed = Number.isInteger(type.length);
      editor.append(
        ...value.map((item, index) => {
          const children = map
            ? [
                child('Key', type.keyType, item.key, (key) => replace(index, { ...value[index], key })),
                child('Value', type.valueType, item.value, (next) =>
                  replace(index, { ...value[index], value: next }),
                ),
              ]
            : [child(`Element ${index + 1}`, type.valueType, item, (next) => replace(index, next))];
          if (!fixed)
            children.push(
              element(
                'button',
                {
                  type: 'button',
                  onclick: () => {
                    set(value.filter((_, pos) => pos !== index));
                    draw();
                  },
                },
                'Remove',
              ),
            );
          return element('div', { class: 'value-element' }, ...children);
        }),
      );
      if (!fixed)
        editor.append(
          element(
            'button',
            {
              type: 'button',
              onclick: () => {
                set([...value, map ? { key: defaultValue(type.keyType), value: null } : null]);
                draw();
              },
            },
            map ? 'Add Entry' : 'Add Element',
          ),
        );
    } else if (type.values || type.typeId === 1) {
      const choices = type.values ?? [false, true];
      editor.append(
        element(
          'select',
          { 'aria-label': label, onchange: (event) => set(choices[Number(event.currentTarget.value)]) },
          ...choices.map((option, index) =>
            element('option', { value: index, selected: value === option }, String(option)),
          ),
        ),
      );
    } else {
      const multiline = type.alias === 'JSON' || (typeof value === 'string' && value.includes('\n'));
      const changeValue = (event) => set(event.currentTarget.value);
      const display = typeof value === 'object' ? JSON.stringify(value) : String(value);
      editor.append(
        multiline
          ? element('textarea', { 'aria-label': label, rows: 3, oninput: changeValue }, display)
          : element('input', { 'aria-label': label, value: display, oninput: changeValue }),
      );
    }
  }

  function child(name, schema, current, update) {
    return element(
      'div',
      { class: 'value-element' },
      element('span', {}, name),
      valueControl(schema, current, update, name, depth + 1),
    );
  }

  function replace(index, next) {
    const items = [...value];
    items[index] = next;
    set(items);
  }

  draw();
  return body;
}

function defaultValue(type) {
  if (type.entryNames) return Object.fromEntries(type.entryNames.map((name) => [name, null]));
  if (type.memberTags) return { tag: type.memberTags[0], value: null };
  if (type.valueType) return Array.from({ length: Math.min(100, type.length ?? 0) }, () => null);
  if (type.values) return type.values[0] ?? '';
  if (type.typeId === 1) return false;
  return '';
}
