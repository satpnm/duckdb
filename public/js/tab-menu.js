import { element, showDialog } from './dom.js';

export function tabMenu(x, y, choices) {
  document.querySelector('.tab-menu')?.remove();
  const previous = document.activeElement;
  const menu = element('div', { class: 'tab-menu', role: 'menu', 'aria-label': 'Tab actions' });
  const items = choices.map(({ title, action, disabled }) =>
    element(
      'button',
      {
        type: 'button',
        role: 'menuitem',
        disabled,
        onclick: () => {
          close(false);
          void action();
        },
      },
      title,
    ),
  );
  menu.append(...items);
  document.body.append(menu);
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(0, Math.min(x, innerWidth - bounds.width))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, innerHeight - bounds.height))}px`;
  const available = items.filter((item) => !item.disabled);
  available[0]?.focus();
  document.addEventListener('pointerdown', outside, true);
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      close(true);
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = available.indexOf(document.activeElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? available.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + available.length) % available.length;
    available[next]?.focus();
  });
  function outside(event) {
    if (!menu.contains(event.target)) close(false);
  }
  function close(focus) {
    document.removeEventListener('pointerdown', outside, true);
    menu.remove();
    if (focus && previous?.isConnected) previous.focus();
  }
}

export async function renameTab(current) {
  const input = element('input', { value: current, maxlength: 60, required: true });
  const form = element(
    'form',
    { method: 'dialog', class: 'dialog-body' },
    element('label', {}, 'Tab name', input),
    element(
      'div',
      { class: 'actions' },
      element('button', { value: 'cancel', formnovalidate: true }, 'Cancel'),
      element('button', { value: 'rename', class: 'primary' }, 'Rename'),
    ),
  );
  const dialog = element('dialog', { 'aria-label': 'Rename tab' }, form);
  document.body.append(dialog);
  const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  showDialog(dialog);
  input.select();
  await closed;
  const renamed = dialog.returnValue === 'rename' ? input.value.trim() : '';
  dialog.remove();
  return renamed;
}
