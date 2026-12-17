import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const sanitizer = fileURLToPath(import.meta.resolve('dompurify'));
const patchedSanitizer = {
  name: 'patched-monaco-sanitizer',
  setup(builder) {
    builder.onResolve({ filter: /dompurify\/dompurify\.js$/ }, (args) => {
      if (!args.importer.includes('monaco-editor')) return;
      return { path: sanitizer };
    });
  },
};

const result = await build({
  entryPoints: {
    monaco: 'public/js/editor-entry.js',
    'monaco-worker': fileURLToPath(import.meta.resolve('monaco-editor/editor/editor.worker.js')),
  },
  outdir: 'public/generated',
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  loader: { '.ttf': 'file' },
  plugins: [patchedSanitizer],
  entryNames: '[name]',
  assetNames: '[name]-[hash]',
  metafile: true,
  minify: true,
  legalComments: 'linked',
  logLevel: 'info',
});
const paths = Object.keys(result.metafile.inputs);
if (
  !paths.some((path) => path.includes('node_modules/dompurify/dist/')) ||
  paths.some((path) => path.includes('/dompurify/dompurify.js'))
) {
  throw new Error('Generated editor bundle must use the patched DOMPurify dependency');
}
