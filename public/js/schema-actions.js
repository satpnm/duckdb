import { api } from './api.js';
import { element, showDialog } from './dom.js';

export function removeSchema(name, onDrop) {
  const form = element('form', { class: 'dialog-body' });
  const dialog = element('dialog', { 'aria-label': 'Drop Schema' }, form);
  const confirm = element('input', { required: true, autocomplete: 'off' });
  const cascade = element('input', { type: 'checkbox' });
  const error = element('p', { role: 'alert' });
  const submit = element('button', { type: 'submit', class: 'danger' }, 'Drop Schema');
  const statement = () =>
    `DROP SCHEMA "${name.replaceAll('"', '""')}" ${cascade.checked ? 'CASCADE' : 'RESTRICT'}`;
  const preview = element('pre', { class: 'preview' }, statement());
  cascade.addEventListener('change', () => {
    preview.textContent = statement();
  });
  form.append(
    element('h2', {}, `Drop Schema ${name}`),
    preview,
    element('label', { class: 'checkbox' }, cascade, 'Cascade to Objects in This Schema'),
    element('label', {}, 'Type the Schema Name to Confirm', confirm),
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
      await api(`/schemas/${encodeURIComponent(name)}`, {
        method: 'DELETE',
        body: { confirmation: confirm.value, cascade: cascade.checked },
      });
      dialog.close();
      onDrop();
    } catch (cause) {
      error.textContent = cause.message;
    } finally {
      submit.disabled = false;
    }
  });
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  showDialog(dialog);
}
