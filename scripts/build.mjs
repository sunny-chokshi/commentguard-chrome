// Bundles the extension into dist/ with esbuild. Load dist/ in chrome://extensions (Load unpacked).
import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeIcons } from './icons.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist');
const realConfig = resolve(root, 'firebase.config.js');
const exampleConfig = resolve(root, 'firebase.config.example.js');
const usingExample = !existsSync(realConfig);
if (usingExample) {
  console.warn('[build] firebase.config.js not found: building with the example config. AI review will be disabled (static mode only).');
}

const configPlugin = {
  name: 'cg-firebase-config',
  setup(build) {
    build.onResolve({ filter: /^cg-firebase-config$/ }, () => ({ path: usingExample ? exampleConfig : realConfig }));
  },
};

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await esbuild.build({
  absWorkingDir: root,
  entryPoints: {
    panel: 'src/panel/panel.js',
    sw: 'src/background/sw.js',
  },
  bundle: true,
  format: 'esm',
  target: ['chrome139'],
  outdir: out,
  sourcemap: true,
  minify: process.env.MINIFY === '1',
  legalComments: 'linked',
  logLevel: 'info',
  plugins: [configPlugin],
});
// MV3 content scripts are classic scripts, so this one is bundled as an IIFE
await esbuild.build({
  absWorkingDir: root, entryPoints: ['src/content/content.js'], bundle: true, format: 'iife', target: ['chrome139'],
  outfile: resolve(out, 'content.js'), sourcemap: true, logLevel: 'warning',
});

cpSync(resolve(root, 'public'), out, { recursive: true });
cpSync(resolve(root, 'src/panel/panel.html'), resolve(out, 'panel.html'));
cpSync(resolve(root, 'src/panel/panel.css'), resolve(out, 'panel.css'));
mkdirSync(resolve(out, 'icons'), { recursive: true });
makeIcons(resolve(out, 'icons'));
console.log(`[build] done -> ${out}${usingExample ? ' (example config: static mode only)' : ''}`);
