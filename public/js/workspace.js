import { byId, element } from './dom.js';
import { renameTab, tabMenu } from './tab-menu.js';

export class Workspace {
  tabs = new Map();
  active = null;

  constructor(onSelect) {
    this.onSelect = onSelect;
  }

  open(key, label, content, { close, kind, object, dispose, snapshot, duplicate, pinned, unload } = {}) {
    if (this.tabs.has(key)) return this.activate(key);
    const id = `tab-${crypto.randomUUID()}`;
    const button = element(
      'button',
      {
        id,
        type: 'button',
        role: 'tab',
        'aria-controls': `${id}-panel`,
        onclick: () => this.activate(key),
        onkeydown: (event) => this.onKey(event, key),
      },
      label,
    );
    const closeButton = element(
      'button',
      {
        class: 'tab-close',
        type: 'button',
        'aria-label': `Close ${label}`,
        onclick: () => void this.close(key),
      },
      '×',
    );
    const item = element(
      'div',
      { class: 'tab-item', role: 'presentation', draggable: true },
      button,
      closeButton,
    );
    const panel = element(
      'section',
      { class: 'tab-panel', id: `${id}-panel`, role: 'tabpanel', 'aria-labelledby': id },
      content,
    );
    this.tabs.set(key, {
      button,
      item,
      panel,
      closeButton,
      close,
      kind,
      object,
      dispose,
      snapshot,
      duplicate,
      pinned,
      label,
      unload,
    });
    byId('tabs').append(item);
    byId('panels').append(panel);
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.menu(key, event.clientX, event.clientY);
    });
    item.addEventListener('dragstart', (event) =>
      event.dataTransfer.setData('application/x-duckdb-tab', key),
    );
    item.addEventListener('dragover', (event) => {
      if (event.dataTransfer.types.includes('application/x-duckdb-tab')) event.preventDefault();
    });
    item.addEventListener('drop', (event) => {
      event.preventDefault();
      this.move(event.dataTransfer.getData('application/x-duckdb-tab'), key);
    });
    if (pinned) this.order();
    return this.activate(key);
  }

  activate(key, focus = false) {
    this.active = key;
    for (const [current, tab] of this.tabs) {
      const active = current === key;
      tab.item.classList.toggle('active', active);
      tab.button.setAttribute('aria-selected', String(active));
      tab.button.tabIndex = active ? 0 : -1;
      tab.panel.hidden = !active;
      if (active && focus) tab.button.focus();
    }
    byId('empty-workspace').hidden = this.tabs.size > 0;
    this.onSelect?.(this.tabs.get(key));
    document.dispatchEvent(new Event('studio:workspace'));
    return this.tabs.get(key);
  }

  async close(key) {
    const tab = this.tabs.get(key);
    if (!tab || tab.closing) return;
    tab.closing = true;
    try {
      if ((await tab.close?.()) === false) return false;
      const keys = [...this.tabs.keys()];
      const position = keys.indexOf(key);
      tab.item.remove();
      tab.panel.remove();
      this.tabs.delete(key);
      if (this.active === key) this.activate(keys[position + 1] ?? keys[position - 1] ?? null, true);
      else document.dispatchEvent(new Event('studio:workspace'));
      return true;
    } finally {
      tab.closing = false;
    }
  }

  move(from, to) {
    if (from === to || !this.tabs.has(from) || !this.tabs.has(to)) return;
    const entries = [...this.tabs];
    const source = entries.findIndex(([key]) => key === from);
    const target = entries.findIndex(([key]) => key === to);
    const [entry] = entries.splice(source, 1);
    entries.splice(target, 0, entry);
    this.tabs = new Map(entries);
    this.order();
  }

  order() {
    const ordered = [...this.tabs].sort(
      (left, right) => Number(Boolean(right[1].pinned)) - Number(Boolean(left[1].pinned)),
    );
    this.tabs = new Map(ordered);
    for (const [, tab] of ordered) {
      tab.item.classList.toggle('pinned', Boolean(tab.pinned));
      byId('tabs').append(tab.item);
    }
    document.dispatchEvent(new Event('studio:workspace'));
  }

  menu(key, x, y) {
    const tab = this.tabs.get(key);
    if (!tab) return;
    const keys = [...this.tabs.keys()];
    const close = async (list) => {
      for (const current of list) if ((await this.close(current)) === false) break;
    };
    tabMenu(x, y, [
      {
        title: tab.pinned ? 'Unpin tab' : 'Pin tab',
        action: () => {
          tab.pinned = !tab.pinned;
          this.order();
        },
      },
      {
        title: 'Rename tab',
        disabled: tab.kind !== 'query',
        action: async () => {
          const name = await renameTab(tab.label);
          if (!name) return;
          tab.label = tab.button.textContent = name;
          tab.closeButton.setAttribute('aria-label', `Close ${name}`);
          document.dispatchEvent(new Event('studio:workspace'));
        },
      },
      { title: 'Duplicate tab', disabled: !tab.duplicate, action: () => tab.duplicate?.() },
      { title: 'Close tab', action: () => this.close(key) },
      { title: 'Close other tabs', action: () => close(keys.filter((candidate) => candidate !== key)) },
      { title: 'Close tabs to the right', action: () => close(keys.slice(keys.indexOf(key) + 1)) },
      { title: 'Close all tabs', action: () => close(keys) },
    ]);
  }

  reset() {
    for (const tab of this.tabs.values()) {
      tab.dispose?.();
      tab.item.remove();
      tab.panel.remove();
    }
    this.tabs.clear();
    this.activate(null);
  }

  onKey(event, key) {
    const keys = [...this.tabs.keys()];
    const index = keys.indexOf(key);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const move = event.key === 'ArrowRight' ? 1 : -1;
      this.activate(keys[(index + move + keys.length) % keys.length], true);
    } else if (event.key === 'Home' || event.key === 'End') {
      this.activate(event.key === 'Home' ? keys[0] : keys.at(-1), true);
    } else if (event.key === 'Delete') {
      void this.close(key);
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      const item = this.tabs.get(key).button.getBoundingClientRect();
      this.menu(key, item.left, item.bottom);
    } else {
      return;
    }
    event.preventDefault();
  }
}
