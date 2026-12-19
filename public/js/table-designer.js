import { api } from './api.js';
import { element, legendLabel, showDialog } from './dom.js';
import { simpleType, typeControl } from './type-control.js';

const defaultIdExpression = "nextval('id_seq')";

export async function designTable(schema, onCreated) {
  const { primitive } = await api('/types');
  const path = `/schemas/${encodeURIComponent(schema)}/tables`;
  const state = {
    name: '',
    columns: [
      {
        ...newColumn('id', simpleType('BIGINT')),
        nullable: false,
        primary: true,
        defaultExpression: defaultIdExpression,
      },
    ],
    ifNotExists: false,
    unique: '',
    checks: '',
    foreign: '',
  };
  const form = element('form', { class: 'dialog-body table-designer' });
  const dialog = element('dialog', { class: 'table-designer-dialog', 'aria-label': 'Create Table' }, form);
  const fields = element('div', { class: 'designer-columns' });
  const status = element('p', { role: 'alert' });
  const submit = element('button', { type: 'submit', class: 'primary', disabled: true }, 'Create Table');
  let revision = 0;
  let checked = -1;

  function dirty() {
    revision++;
    submit.disabled = true;
    status.textContent = '';
  }

  function payload() {
    return {
      name: state.name,
      ifNotExists: state.ifNotExists,
      ensureIdSequence: state.columns.some(
        ({ defaultExpression }) => defaultExpression.trim() === defaultIdExpression,
      ),
      primaryKey: state.columns.filter(({ primary }) => primary).map(({ name }) => name),
      uniqueKeys: state.unique.trim() ? JSON.parse(state.unique) : undefined,
      checks: state.checks
        .split('\n')
        .map((check) => check.trim())
        .filter(Boolean),
      foreignKeys: state.foreign.trim() ? JSON.parse(state.foreign) : undefined,
      columns: state.columns.map(({ primary, defaultExpression, generated, ...column }) => ({
        ...column,
        defaultExpression: defaultExpression || undefined,
        generated: generated || undefined,
      })),
    };
  }

  function draw() {
    fields.replaceChildren(
      ...state.columns.map((column, index) => {
        const name = element('input', {
          value: column.name,
          required: true,
          maxlength: 256,
          oninput: (event) => {
            column.name = event.currentTarget.value;
            dirty();
          },
        });
        const expressionButton = element(
          'button',
          {
            type: 'button',
            'aria-label': 'Default and Generated Expressions',
            'aria-haspopup': 'dialog',
            'aria-expanded': 'false',
            onclick: () => editExpressions(column, expressionButton, updateExpressionButton),
          },
          'ƒx',
        );
        const updateExpressionButton = () => {
          const configured = Boolean(column.defaultExpression.trim() || column.generated.trim());
          expressionButton.classList.toggle('configured', configured);
          expressionButton.title = configured
            ? 'Default and Generated Expressions (Configured)'
            : 'Default and Generated Expressions';
        };
        updateExpressionButton();
        const options = element(
          'div',
          { class: 'designer-options', role: 'group', 'aria-label': 'Column Options' },
          toggle('NULL', 'Nullable', column, 'nullable'),
          toggle('PK', 'Primary Key', column, 'primary'),
          toggle('UQ', 'Unique', column, 'unique'),
          expressionButton,
        );
        return element(
          'div',
          { class: 'designer-column', role: 'group', 'aria-label': `Column ${index + 1}` },
          legendLabel(`${index + 1}. Column Name`, name),
          typeControl(
            column.type,
            primitive,
            (value) => {
              column.type = value;
            },
            dirty,
            { columnLayout: true },
          ),
          options,
          element(
            'div',
            { class: 'designer-actions', role: 'group', 'aria-label': 'Column Actions' },
            iconAction('fa-arrow-up', 'Move Up', () => move(index, -1), index === 0),
            iconAction(
              'fa-arrow-down',
              'Move Down',
              () => move(index, 1),
              index === state.columns.length - 1,
            ),
            iconAction('fa-copy', 'Duplicate', () => {
              state.columns.push(structuredClone(column));
              draw();
              dirty();
            }),
            iconAction(
              'fa-trash-can',
              'Remove',
              () => {
                state.columns.splice(index, 1);
                draw();
                dirty();
              },
              state.columns.length <= 1,
            ),
          ),
        );
      }),
    );
  }

  function move(index, step) {
    const [moved] = state.columns.splice(index, 1);
    state.columns.splice(index + step, 0, moved);
    draw();
    dirty();
  }

  function check(label, object, key) {
    return element(
      'label',
      { class: 'checkbox' },
      element('input', {
        type: 'checkbox',
        checked: object[key],
        onchange: (event) => {
          object[key] = event.currentTarget.checked;
          dirty();
        },
      }),
      label,
    );
  }

  function toggle(text, label, column, key) {
    return element(
      'button',
      {
        type: 'button',
        title: label,
        'aria-label': label,
        'aria-pressed': String(column[key]),
        onclick: (event) => {
          column[key] = !column[key];
          event.currentTarget.setAttribute('aria-pressed', String(column[key]));
          dirty();
        },
      },
      text,
    );
  }

  function textOption(label, object, key, required = false) {
    return legendLabel(
      label,
      element('input', {
        value: object[key],
        required,
        oninput: (event) => {
          object[key] = event.currentTarget.value;
          dirty();
        },
      }),
    );
  }

  const prepare = element(
    'button',
    { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => void previewSql() },
    'Preview SQL',
  );
  const advanced = element(
    'details',
    {},
    element('summary', {}, 'Table Constraints'),
    ...[
      ['unique', 'Composite Unique Keys (JSON)', '[["region", "code"]]'],
      ['checks', 'CHECK Expressions, One per Line', 'price >= 0'],
      [
        'foreign',
        'Foreign Keys (JSON)',
        '[{"columns":["customer_id"],"table":"customers","targetColumns":["id"]}]',
      ],
    ].map(([key, label, placeholder]) =>
      element(
        'label',
        {},
        label,
        element('textarea', {
          rows: 2,
          placeholder,
          oninput: (event) => {
            state[key] = event.currentTarget.value;
            dirty();
          },
        }),
      ),
    ),
  );
  form.append(
    element('h2', {}, `Create Table in ${schema}`),
    element(
      'div',
      { class: 'designer-table-options' },
      textOption('Table Name', state, 'name', true),
      check('If Not Exists', state, 'ifNotExists'),
    ),
    fields,
    advanced,
    element(
      'button',
      {
        type: 'button',
        onclick: () => {
          state.columns.push(newColumn());
          draw();
          dirty();
        },
      },
      'Add Column',
    ),
    status,
    element(
      'div',
      { class: 'actions' },
      element('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      prepare,
      submit,
    ),
  );
  draw();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (revision !== checked) return;
    submit.disabled = true;
    try {
      const result = await api(path, { method: 'POST', body: payload() });
      dialog.close();
      onCreated(result.name);
    } catch (error) {
      status.textContent = error.message;
      submit.disabled = false;
    }
  });
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  showDialog(dialog);

  async function previewSql() {
    if (!form.reportValidity()) return;
    const expected = revision;
    prepare.disabled = true;
    submit.disabled = true;
    checked = -1;
    try {
      const result = await api(`${path}/preview`, { method: 'POST', body: payload() });
      if (expected !== revision || !dialog.open) return;
      checked = revision;
      status.textContent = '';
      submit.disabled = false;
      showSqlPreview(result.sql);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      prepare.disabled = false;
    }
  }

  function showSqlPreview(sql) {
    const popup = element(
      'dialog',
      { class: 'sql-preview-dialog', 'aria-label': 'SQL Preview' },
      element(
        'div',
        { class: 'dialog-body' },
        element('pre', { class: 'preview', tabindex: '0' }, sql),
        element(
          'div',
          { class: 'actions' },
          element('button', { type: 'button', onclick: () => popup.close() }, 'Close'),
        ),
      ),
    );
    showDesignerPopup(popup, prepare);
  }

  function editExpressions(column, trigger, updateButton) {
    const body = element(
      'div',
      { class: 'dialog-body' },
      textOption('Default Expression', column, 'defaultExpression'),
      textOption('Generated Expression', column, 'generated'),
      element(
        'div',
        { class: 'actions' },
        element('button', { type: 'button', onclick: () => popup.close() }, 'Done'),
      ),
    );
    const popup = element('dialog', { class: 'expression-dialog', 'aria-label': 'Column Expressions' }, body);
    body.addEventListener('input', updateButton);
    showDesignerPopup(popup, trigger);
  }

  function showDesignerPopup(popup, trigger) {
    dialog.append(popup);
    trigger.setAttribute('aria-expanded', 'true');
    popup.addEventListener(
      'close',
      () => {
        popup.remove();
        trigger.setAttribute('aria-expanded', 'false');
        if (dialog.open) trigger.focus();
      },
      { once: true },
    );
    showDialog(popup);
  }
}

function iconAction(icon, label, onclick, disabled = false) {
  return element(
    'button',
    { type: 'button', title: label, 'aria-label': label, onclick, disabled },
    element('span', { class: `fa-solid ${icon}`, 'aria-hidden': 'true' }),
  );
}

function newColumn(name = '', type = simpleType()) {
  return { name, type, nullable: true, primary: false, unique: false, defaultExpression: '', generated: '' };
}
