// Exercises src/firebase/hybrid.js through the real firebase/ai SDK (browser build) with a fake
// project config, a stubbed network and a stubbed Chrome Prompt API (LanguageModel). No request
// reaches Google: fetch is replaced and every call to it is recorded.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
let H;
const net = [];

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cg-hybrid-'));
  const cfg = join(dir, 'config.js');
  writeFileSync(cfg, `export default { firebase: { apiKey: 'test-api-key', authDomain: 'demo-test.firebaseapp.com', projectId: 'demo-test', appId: '1:000000000000:web:0000000000000000000000', messagingSenderId: '000000000000', storageBucket: 'demo-test.firebasestorage.app' }, appCheck: { debug: true, debugToken: '00000000-0000-4000-8000-000000000000' } };`);
  const out = join(dir, 'hybrid.mjs');
  await esbuild.build({
    absWorkingDir: root, entryPoints: ['src/firebase/hybrid.js'], bundle: true, format: 'esm', platform: 'browser',
    outfile: out, logLevel: 'error',
    plugins: [{ name: 'cfg', setup(b) { b.onResolve({ filter: /^cg-firebase-config$/ }, () => ({ path: cfg })); } }],
  });
  globalThis.self = globalThis;
  globalThis.fetch = async (url) => {
    net.push(String(url));
    return new Response(JSON.stringify({ error: { code: 403, message: 'offline test' } }), { status: 403, headers: { 'content-type': 'application/json' } });
  };
  H = await import(pathToFileURL(out).href);
});

// App Check's token refresher keeps timers alive; end the worker once the tests are done.
after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.());

test('config detection', () => {
  assert.equal(H.isConfigured({ firebase: { apiKey: 'YOUR_API_KEY', appId: 'YOUR_APP_ID', projectId: 'YOUR_PROJECT_ID' } }), false);
  assert.equal(H.isConfigured(), true);
  const s = H.initFirebase();
  assert.equal(s.configured, true);
  assert.match(s.appCheckMode, /debug token from config/);
  assert.equal(globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN, '00000000-0000-4000-8000-000000000000');
});

test('on-device-only mode refuses to run when the Prompt API is missing (code never sent)', async () => {
  delete globalThis.LanguageModel;
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: false, cloudModel: 'gemini-3.5-flash-lite' });
  await assert.rejects(review('You are a security code reviewer...'), (e) => e.name === 'OnDeviceUnavailableError' && e.fatal === true);
  assert.deepEqual(net.filter((u) => /generateContent|generativelanguage|firebasevertexai/.test(u)), []);
});

test('on-device-only mode runs through firebase/ai with a (fake) Gemini Nano and reports on_device', async () => {
  const prompts = [];
  globalThis.LanguageModel = {
    availability: async () => 'available',
    create: async () => ({ prompt: async (msgs) => { prompts.push(msgs); return 'VULNERABLE\nSQL injection'; }, destroy() {} }),
  };
  net.length = 0;
  // a fresh model is created because the previous one was built without a LanguageModel global
  const review = H.makeReviewer({ allowCloud: false, cloudModel: 'gemini-test-on-device' });
  const r = await review('Code to review:\nx');
  assert.equal(r.source, 'on_device');
  assert.equal(r.text, 'VULNERABLE\nSQL injection');
  assert.equal(prompts.length, 1);
  assert.match(JSON.stringify(prompts[0]), /Code to review/);
  assert.deepEqual(net.filter((u) => /generateContent/.test(u)), []);
});

test('hybrid mode falls back to the cloud when Gemini Nano is unavailable', async () => {
  globalThis.LanguageModel = { availability: async () => 'unavailable', create: async () => { throw new Error('no'); } };
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: true, cloudModel: 'gemini-test-cloud' });
  await assert.rejects(review('Code to review:\nx'));
  // the request went to the cloud endpoint for the configured model (and failed offline)
  assert.ok(net.some((u) => /gemini-test-cloud:generateContent/.test(u)), net.join('\n'));
});

test('Remote Config falls back to in-app defaults offline', async () => {
  const rc = await H.loadRemoteConfig();
  assert.equal(rc.source, 'defaults');
  assert.equal(rc.values.prompt_version, 'commentinject-v1-study1');
  assert.equal(rc.values.extra_rules, '[]');
});
