import { editor, languages, KeyCode, KeyMod } from 'monaco-editor/editor/editor.api.js';
import { conf, language } from 'monaco-editor/languages/definitions/sql/sql.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';

globalThis.MonacoEnvironment = {
  getWorker: () => new Worker('/generated/monaco-worker.js', { type: 'module' }),
};

languages.register({ id: 'duckdb-sql', aliases: ['DuckDB SQL'] });
languages.setLanguageConfiguration('duckdb-sql', conf);
languages.setMonarchTokensProvider('duckdb-sql', {
  ...language,
  keywords: [
    ...(language.keywords ?? []),
    'ARRAY',
    'LIST',
    'STRUCT',
    'MAP',
    'UNION',
    'PIVOT',
    'UNPIVOT',
    'QUALIFY',
    'CHECKPOINT',
    'EXCLUDE',
    'REPLACE',
    'SUMMARIZE',
    'INSTALL',
    'LOAD',
    'COPY',
    'SAMPLE',
  ],
});

let completions = [];
export function setSuggestions(values) {
  completions = values;
}
languages.registerCompletionItemProvider('duckdb-sql', {
  triggerCharacters: ['.'],
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const range = {
      startLineNumber: position.lineNumber,
      endLineNumber: position.lineNumber,
      startColumn: word.startColumn,
      endColumn: word.endColumn,
    };
    const suggestions = completions.slice(0, 1500).map(({ name, kind }) => ({
      label: name,
      detail: kind,
      kind: kind === 'function' ? languages.CompletionItemKind.Function : languages.CompletionItemKind.Field,
      insertText:
        kind === 'function' ? name : /^[A-Za-z_][\w]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`,
      range,
    }));
    return { suggestions };
  },
});

export function createEditor(node, value, onRun, onFormat) {
  const instance = editor.create(node, {
    value,
    language: 'duckdb-sql',
    ariaLabel: 'SQL editor',
    automaticLayout: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    fontSize: 13,
    tabSize: 2,
    wordWrap: 'off',
    padding: { top: 8 },
    fixedOverflowWidgets: true,
  });
  instance.addCommand(KeyMod.CtrlCmd | KeyCode.Enter, () => onRun('statement'));
  instance.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter, () => onRun('all'));
  instance.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyF, onFormat);
  return instance;
}

export function applyEditorTheme(dark) {
  editor.setTheme(dark ? 'vs-dark' : 'vs');
}

export function createReadOnlyEditor(node, value) {
  return editor.create(node, {
    value,
    language: 'duckdb-sql',
    readOnly: true,
    ariaLabel: 'Object DDL',
    automaticLayout: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    fontSize: 13,
    wordWrap: 'on',
  });
}
