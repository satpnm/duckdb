import { api } from './api.js';
import { element, showDialog } from './dom.js';
import { downloadLink } from './transfers.js';

export function backupPane(readOnly) {
  const output = element('div', { class: 'library-items' });
  const status = element('p', { role: 'status', class: 'pane-message' });
  const refresh = element('button', { type: 'button', onclick: () => void load() }, 'Refresh Backups');
  const create = element(
    'button',
    {
      type: 'button',
      class: 'primary',
      disabled: readOnly,
      onclick: async () => {
        create.disabled = true;
        status.textContent = 'Checkpointing and verifying backup…';
        try {
          const backup = await api('/backups', { method: 'POST' });
          status.textContent = backup.verification ? 'Backup created and verified' : 'Backup created';
          await load();
        } catch (error) {
          status.textContent = error.message;
        } finally {
          create.disabled = false;
        }
      },
    },
    'Create Backup',
  );
  const content = element(
    'div',
    {},
    element('div', { class: 'pane-toolbar' }, create, refresh),
    status,
    output,
  );
  void load();
  return content;

  async function load() {
    try {
      const entries = await api('/backups');
      output.replaceChildren(
        ...(entries.length ? entries.map(render) : [element('p', { class: 'empty' }, 'No backups yet')]),
      );
    } catch (error) {
      status.textContent = error.message;
    }
  }

  function render(entry) {
    const verified = entry.verification
      ? `Verified ${new Date(entry.verification.checkedAt).toLocaleString()}`
      : 'Unverified';
    return element(
      'article',
      { class: 'library-entry' },
      element('strong', {}, entry.filename),
      element(
        'p',
        {},
        `${new Date(entry.createdAt).toLocaleString()} · ${entry.bytes.toLocaleString()} bytes · ${entry.type} · ${verified}`,
      ),
      element(
        'div',
        { class: 'filter-group-actions' },
        downloadLink(`/api/v1/backups/${entry.id}/download`, 'Download'),
        element(
          'button',
          { type: 'button', onclick: (event) => void verify(event.currentTarget, entry.id) },
          'Verify',
        ),
        element(
          'button',
          { type: 'button', onclick: () => void confirmAction(entry, 'restore') },
          'Prepare Restore',
        ),
        element(
          'button',
          { type: 'button', class: 'danger', onclick: () => void confirmAction(entry, 'delete') },
          'Delete',
        ),
      ),
    );
  }

  async function verify(button, id) {
    button.disabled = true;
    status.textContent = 'Verifying backup…';
    try {
      await api(`/backups/${id}/verify`, { method: 'POST' });
      status.textContent = 'Backup verification completed';
      await load();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  function confirmAction(entry, action) {
    const deleting = action === 'delete';
    const label = deleting ? 'Delete Backup' : 'Prepare Restore';
    const form = element('form', { class: 'dialog-body' });
    const dialog = element('dialog', { 'aria-label': label }, form);
    const value = element('input', { required: true, autocomplete: 'off' });
    const message = element('p', { role: 'alert' });
    const submit = element('button', { type: 'submit', class: deleting ? 'danger' : 'primary' }, label);
    form.append(
      element('h2', {}, label),
      element(
        'p',
        {},
        deleting
          ? 'Type the backup ID to delete this copy.'
          : 'Stage a verified database file for a controlled restart.',
      ),
      element('pre', { class: 'preview' }, entry.id),
      element('label', {}, 'Backup ID', value),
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
      submit.disabled = true;
      try {
        const result = await api(`/backups/${entry.id}${deleting ? '' : '/restore'}`, {
          method: deleting ? 'DELETE' : 'POST',
          body: { confirmation: value.value },
        });
        status.textContent = deleting
          ? 'Backup deleted'
          : `Restore file verified: ${result.filename}. See the deployment guide for the restart procedure.`;
        dialog.close();
        await load();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        submit.disabled = false;
      }
    });
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    showDialog(dialog);
  }
}
