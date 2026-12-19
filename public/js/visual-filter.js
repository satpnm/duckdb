import { element, showDialog } from './dom.js';

const operators = {
  equal: 'Equals',
  notEqual: 'Does Not Equal',
  greater: 'Greater Than',
  greaterOrEqual: 'At Least',
  less: 'Less Than',
  lessOrEqual: 'At Most',
  contains: 'Contains',
  notContains: 'Does Not Contain',
  startsWith: 'Starts With',
  endsWith: 'Ends With',
  between: 'Between',
  in: 'In List',
  notIn: 'Not in List',
  isNull: 'Is NULL',
  isNotNull: 'Is Not NULL',
};

export async function editVisualFilter(columns, current) {
  const model = structuredClone(current ?? { join: 'AND', children: [] });
  const body = element('form', { class: 'dialog-body' });
  const tree = element('div', { class: 'visual-filter-tree' });
  const notice = element('p', { role: 'alert' });
  const dialog = element('dialog', { class: 'wide-dialog', 'aria-label': 'Visual Filters' }, body);
  let outcome;
  body.append(
    element('h2', {}, 'Visual Filters'),
    tree,
    notice,
    element(
      'div',
      { class: 'actions' },
      element('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      element(
        'button',
        {
          type: 'button',
          onclick: () => {
            outcome = null;
            dialog.close();
          },
        },
        'Clear Filters',
      ),
      element('button', { type: 'submit', class: 'primary' }, 'Apply Filters'),
    ),
  );
  body.addEventListener('submit', (event) => {
    event.preventDefault();
    if (model.children.some(emptyGroup)) {
      notice.textContent = 'Add a condition to each group or remove the empty group.';
      return;
    }
    outcome = model.children.length ? model : null;
    dialog.close();
  });
  draw();
  document.body.append(dialog);
  const close = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  showDialog(dialog);
  await close;
  dialog.remove();
  return outcome;

  function draw() {
    tree.replaceChildren(group(model, 0));
  }

  function group(item, depth, remove) {
    const join = selector(
      ['AND', 'OR'].map((value) => [value, value]),
      item.join,
      'Combine Conditions',
      (value) => {
        item.join = value;
      },
    );
    const add = element(
      'button',
      {
        type: 'button',
        onclick: () => {
          item.children.push({ column: columns[0]?.name ?? '', operator: 'equal', value: '' });
          draw();
        },
      },
      'Add Condition',
    );
    const nested =
      depth < 3
        ? element(
            'button',
            {
              type: 'button',
              onclick: () => {
                item.children.push({ join: 'AND', children: [] });
                draw();
              },
            },
            'Add Group',
          )
        : null;
    const header = element(
      'div',
      { class: 'filter-group-actions' },
      join,
      add,
      nested,
      remove && element('button', { type: 'button', onclick: remove }, 'Remove Group'),
    );
    const fields = item.children.map((child, index) => {
      const del = () => {
        item.children.splice(index, 1);
        draw();
      };
      return Array.isArray(child.children) ? group(child, depth + 1, del) : condition(child, del);
    });
    return element('fieldset', { class: 'filter-group' }, header, ...fields);
  }

  function condition(item, remove) {
    const column = selector(
      columns.map(({ name }) => [name, name]),
      item.column,
      'Column',
      (value) => {
        item.column = value;
      },
    );
    const operator = selector(Object.entries(operators), item.operator, 'Operator', (value) => {
      item.operator = value;
      item.value = value === 'between' ? ['', ''] : '';
      draw();
    });
    let valueFields = [];
    const field = (placeholder, value, update) =>
      element('input', {
        'aria-label': placeholder,
        placeholder,
        value,
        oninput: (event) => update(event.currentTarget.value),
      });
    if (item.operator === 'between') {
      valueFields = ['Minimum', 'Maximum'].map((label, index) =>
        field(label, item.value[index], (value) => {
          item.value[index] = value;
        }),
      );
    } else if (item.operator === 'in' || item.operator === 'notIn') {
      valueFields = [
        field(
          'Comma-separated values',
          Array.isArray(item.value) ? item.value.join(', ') : item.value,
          (value) => {
            item.value = value.split(',').map((part) => part.trim());
          },
        ),
      ];
    } else if (item.operator !== 'isNull' && item.operator !== 'isNotNull') {
      valueFields = [
        field('Value', item.value, (value) => {
          item.value = value;
        }),
      ];
    }
    return element(
      'div',
      { class: 'filter-condition' },
      column,
      operator,
      ...valueFields,
      element('button', { type: 'button', 'aria-label': 'Remove Condition', onclick: remove }, '×'),
    );
  }
}

function selector(options, active, label, change) {
  return element(
    'select',
    { 'aria-label': label, onchange: (event) => change(event.currentTarget.value) },
    ...options.map(([value, text]) => element('option', { value, selected: value === active }, text)),
  );
}

function emptyGroup(node) {
  return Array.isArray(node.children) && (node.children.length === 0 || node.children.some(emptyGroup));
}
