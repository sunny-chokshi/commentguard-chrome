// Zips dist/ into release/commentguard-chrome-<version>.zip for "Load unpacked" testers.
// Warns if the build contains an App Check debug token: such a zip must not be distributed at all
// (R15-04). Judges get a token-free build and configure their own Firebase project.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(resolve(root, 'public/manifest.json'), 'utf8'));
const bundle = readFileSync(resolve(root, 'dist/panel.js'), 'utf8');
if (/debugToken:\s*"[0-9a-f-]{36}"/i.test(bundle)) {
  console.warn('[package] WARNING: this build embeds an App Check debug token. Do not distribute it. Rebuild with appCheck.debugToken: \'\' before packaging a judge or public build.');
}
mkdirSync(resolve(root, 'release'), { recursive: true });
const out = resolve(root, `release/commentguard-chrome-${version}.zip`);
rmSync(out, { force: true });
execFileSync('zip', ['-qr', out, '.', '-x', '*.map'], { cwd: resolve(root, 'dist'), stdio: 'inherit' });
console.log(`[package] ${out}`);
