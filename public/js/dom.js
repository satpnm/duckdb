export const byId = (id) => document.getElementById(id);

export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2), value);
    else if (value !== null && value !== undefined && value !== false)
      node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export function legendLabel(label, control) {
  return element('label', { class: 'legend-label' }, element('span', {}, label), control);
}

export function iconAction(icon, label, onclick, disabled = false) {
  return element(
    'button',
    { type: 'button', title: label, 'aria-label': label, onclick, disabled },
    element('span', { class: `fa-solid ${icon}`, 'aria-hidden': 'true' }),
  );
}

export function showDialog(dialog) {
  if (!dialog.querySelector(':scope > .dialog-header')) {
    const heading =
      dialog.querySelector('.dialog-body > h2') ?? element('h2', {}, dialog.getAttribute('aria-label'));
    const close = element(
      'button',
      {
        type: 'button',
        class: 'dialog-close',
        'aria-label': 'Close Dialog',
        title: 'Close Dialog',
        onclick: () => dialog.close('cancel'),
      },
      element('span', { class: 'fa-solid fa-xmark', 'aria-hidden': 'true' }),
    );
    dialog.prepend(element('header', { class: 'dialog-header' }, heading, close));
  }
  dialog.showModal();
}

export function dataGrid(
  columns,
  rows,
  { rowOffset, sort, inspect, rowSelection, rowActions, layout, showTypes = true } = {},
) {
  const numbers = rowOffset !== undefined;
  const widths =
    layout &&
    columns.map(
      ({ name, type }) =>
        layout.widths.get(name) ??
        Math.max(112, Math.min(260, 30 + 7 * Math.max(name.length, showTypes ? type.length : 0))),
    );
  const countWidth = numbers ? 60 : 0;
  const selectionWidth = rowSelection ? 28 : 0;
  const actionWidth = rowActions ? 96 : 0;
  const leadingWidth = countWidth + selectionWidth;
  const styles =
    widths &&
    columns.map(({ name }, index) => {
      if (!layout.frozen.has(name)) return {};
      let left = leadingWidth;
      for (let previous = 0; previous < index; previous++) {
        if (layout.frozen.has(columns[previous].name)) left += widths[previous];
      }
      return { class: 'frozen-column', style: `left:${left}px` };
    });
  const header = element(
    'tr',
    { role: 'row' },
    rowSelection && element('th', { scope: 'col', class: 'row-selection', 'aria-label': 'Record Selection' }),
    numbers && element('th', { scope: 'col', class: 'row-number', 'aria-label': 'Row Number' }, '#'),
    ...columns.map(({ name, type }, index) =>
      element(
        'th',
        {
          scope: 'col',
          ...styles?.[index],
          draggable: Boolean(layout),
          ondragstart: layout && ((event) => event.dataTransfer.setData('application/x-duckdb-column', name)),
          ondragover:
            layout &&
            ((event) => {
              if (event.dataTransfer.types.includes('application/x-duckdb-column')) event.preventDefault();
            }),
          ondrop:
            layout &&
            ((event) => {
              event.preventDefault();
              layout.move(event.dataTransfer.getData('application/x-duckdb-column'), name);
            }),
        },
        sort
          ? element(
              'button',
              { class: 'column-sort', onclick: () => sort(name), title: `Sort by ${name}` },
              name,
            )
          : name,
        showTypes && type ? element('br') : null,
        showTypes && type ? element('code', {}, type) : null,
        widths &&
          element('span', {
            class: 'column-resize',
            role: 'separator',
            tabindex: 0,
            'aria-orientation': 'vertical',
            'aria-label': `Resize column ${name}`,
            'aria-valuemin': 75,
            'aria-valuemax': 620,
            'aria-valuenow': widths[index],
            onkeydown: (event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault();
                layout.changeWidth(name, clampWidth(widths[index] + (event.key === 'ArrowLeft' ? -12 : 12)));
              }
            },
            onpointerdown: (event) => {
              event.preventDefault();
              event.stopPropagation();
              const handle = event.currentTarget;
              const start = event.clientX;
              const origin = widths[index];
              handle.setPointerCapture(event.pointerId);
              const move = (pointer) => {
                widths[index] = clampWidth(origin + pointer.clientX - start);
                columnGroup.children[index + Number(numbers) + Number(Boolean(rowSelection))].style.width =
                  `${widths[index]}px`;
                table.style.width = `${totalWidth()}px`;
              };
              handle.addEventListener('pointermove', move);
              handle.addEventListener(
                'lostpointercapture',
                () => {
                  handle.removeEventListener('pointermove', move);
                  layout.changeWidth(name, widths[index]);
                },
                { once: true },
              );
            },
          }),
      ),
    ),
    rowActions && element('th', { scope: 'col', 'aria-label': 'Record Actions' }),
  );
  const body = rows.map((row, index) => {
    const selection = rowSelection?.(row, index);
    return element(
      'tr',
      { class: selection?.checked ? 'selected-row' : undefined },
      rowSelection && element('td', { class: 'row-selection' }, selection),
      numbers && element('td', { class: 'row-number' }, String(index + 1 + rowOffset)),
      ...row.map((value, column) => {
        const text =
          value === null ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value);
        const expandable = inspect && ((value !== null && typeof value === 'object') || text.length > 80);
        return element(
          'td',
          { title: text.slice(0, 250), ...styles?.[column] },
          expandable
            ? element('button', { class: 'cell-value', onclick: () => inspect(columns[column], value) }, text)
            : text,
        );
      }),
      rowActions && element('td', { class: 'row-actions' }, ...rowActions(row, index)),
    );
  });
  const columnGroup =
    widths &&
    element(
      'colgroup',
      {},
      ...[
        ...(rowSelection ? [selectionWidth] : []),
        ...(numbers ? [countWidth] : []),
        ...widths,
        ...(rowActions ? [actionWidth] : []),
      ].map((width) => element('col', { style: `width:${width}px` })),
    );
  const table = element(
    'table',
    { class: widths ? 'data-grid fixed-columns' : 'data-grid' },
    columnGroup,
    element('thead', {}, header),
    element('tbody', {}, ...body),
  );
  const totalWidth = () => leadingWidth + actionWidth + widths.reduce((sum, width) => sum + width, 0);
  if (widths) table.style.width = `${totalWidth()}px`;
  return table;
}

const clampWidth = (width) => Math.round(Math.min(620, Math.max(75, width)));

export function inspectValue(column, value) {
  const type = column.type;
  const complex = value !== null && typeof value === 'object';
  const formatted = () => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  const raw = element(
    'pre',
    { class: 'preview value-preview', tabindex: '0', hidden: complex },
    complex ? '' : formatted(),
  );
  const tree =
    complex &&
    element('div', { class: 'preview value-preview', tabindex: '0' }, valueNode(column.name, value, true));
  const body = element(
    'form',
    { method: 'dialog', class: 'dialog-body' },
    element('h2', {}, column.name),
    element('code', {}, type),
    tree,
    raw,
    element(
      'div',
      { class: 'actions' },
      complex &&
        element(
          'button',
          {
            type: 'button',
            onclick: (event) => {
              raw.hidden = !raw.hidden;
              tree.hidden = !raw.hidden;
              if (!raw.hidden && !raw.textContent) raw.textContent = formatted();
              event.currentTarget.textContent = raw.hidden ? 'Raw Value' : 'Tree View';
            },
          },
          'Raw Value',
        ),
      element('button', { type: 'button', onclick: (event) => void copy(event.currentTarget) }, 'Copy Value'),
      element('button', {}, 'Close'),
    ),
  );
  const dialog = element('dialog', { class: 'wide-dialog', 'aria-label': `Inspect ${column.name}` }, body);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  showDialog(dialog);
  async function copy(button) {
    try {
      await navigator.clipboard.writeText(formatted());
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy unavailable';
    }
  }
}

function valueNode(label, value, open = false) {
  if (value === null || typeof value !== 'object')
    return element(
      'div',
      {},
      element('strong', {}, label + ' '),
      element('code', {}, value === null ? 'NULL' : String(value)),
    );
  const keys = Object.keys(value);
  const kind = Array.isArray(value) ? 'elements' : 'fields';
  const contents = element('div', { class: 'value-tree-children' });
  const branch = element(
    'details',
    { open },
    element('summary', {}, `${label} · ${keys.length} ${kind}`),
    contents,
  );
  let offset = 0;
  function more() {
    contents.querySelector(':scope > button')?.remove();
    const batch = keys.slice(offset, offset + 60);
    for (const key of batch) contents.append(valueNode(key, value[key]));
    offset += batch.length;
    if (offset < keys.length)
      contents.append(element('button', { type: 'button', onclick: more }, 'Show More'));
  }
  branch.addEventListener('toggle', () => {
    if (branch.open && !offset) more();
  });
  if (open) more();
  return branch;
}

export function storageValue(key, fallback = '') {
  try {
    return localStorage.getItem(`duckdb-studio.${key}`) ?? fallback;
  } catch {
    return fallback;
  }
}

export function savePreference(key, value) {
  try {
    localStorage.setItem(`duckdb-studio.${key}`, value);
  } catch {
    // The preference remains applied in this document.
  }
}

export function removePreference(key) {
  try {
    localStorage.removeItem(`duckdb-studio.${key}`);
  } catch {
    // Storage may be unavailable in this document.
  }
}

export function downloadText(name, value, contentType = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([value], { type: contentType }));
  const link = element('a', { href: url, download: name, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
