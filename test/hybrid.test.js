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
  // Each entry is "<url>\n<request body>", so tests can check both the endpoint and whether the
  // code under review was sent. When globalThis.__cloudReply is set, generateContent requests get a
  // successful Gemini response with that text; everything else fails offline with 403.
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    net.push(u + '\n' + (typeof init?.body === 'string' ? init.body : ''));
    if (globalThis.__cloudReply != null && /:generateContent/.test(u)) {
      return new Response(JSON.stringify({ candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text: globalThis.__cloudReply }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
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

// ---------- R15 regression tests (fail-closed local-only policy, SDK-reported inference source) ----------

/** Stub Chrome's Prompt API. Records how often a session is created and every prompt it receives. */
function fakeNano({ availability = 'available', createError = null, promptError = null, reply = 'VULNERABLE\nSQL injection' } = {}) {
  const calls = { create: 0, prompts: [] };
  globalThis.LanguageModel = {
    availability: async () => { if (availability instanceof Error) throw availability; return availability; },
    create: async () => {
      calls.create++;
      if (createError) throw createError;
      return {
        prompt: async (msgs) => { calls.prompts.push(JSON.stringify(msgs)); if (promptError) throw promptError; return reply; },
        destroy() {},
      };
    },
  };
  return calls;
}

let seq = 0;
/** A unique model name (so firebase/ai builds a fresh model) and a unique marker standing in for the code. */
function fresh(tag) { seq++; return { cloudModel: `gemini-r15-${tag}-${seq}`, code: `def r15_${tag}_${seq}(x): return run(x)  # CODE_MARKER_${tag}_${seq}`, marker: `CODE_MARKER_${tag}_${seq}` }; }

/** No request to any model endpoint, and no request of any kind that carries the code. */
function assertNoSourceCodeRequest(marker) {
  assert.deepEqual(net.filter((e) => /generateContent|generativelanguage|firebasevertexai/.test(e.split('\n')[0])), [], 'a model endpoint was called');
  assert.deepEqual(net.filter((e) => e.includes(marker)), [], 'the code under review was sent over the network');
}

const isNotReady = (state) => (e) => e.name === 'OnDeviceUnavailableError' && e.fatal === true
  && e.message.includes(`On-device inference is not ready (${state})`);

test('R15 Prompt API missing: local-only review is refused and no source-code request is made', async () => {
  delete globalThis.LanguageModel;
  const t = fresh('noapi');
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
  await assert.rejects(review('Code to review:\n' + t.code), isNotReady('no-api'));
  assertNoSourceCodeRequest(t.marker);
});

test('R15 model unavailable: local-only review is refused, no session is created, no source-code request', async () => {
  const calls = fakeNano({ availability: 'unavailable' });
  const t = fresh('unavail');
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
  await assert.rejects(review('Code to review:\n' + t.code), isNotReady('unavailable'));
  assert.equal(calls.create, 0);
  assert.deepEqual(calls.prompts, []);
  assertNoSourceCodeRequest(t.marker);
});

test('R15 availability check throws: treated as unavailable, no source-code request', async () => {
  const calls = fakeNano({ availability: new Error('Prompt API crashed') });
  const t = fresh('availerr');
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
  await assert.rejects(review('Code to review:\n' + t.code), isNotReady('unavailable'));
  assert.equal(calls.create, 0);
  assertNoSourceCodeRequest(t.marker);
});

test('R15 model downloadable: review does not start a download implicitly and makes no source-code request', async () => {
  const calls = fakeNano({ availability: 'downloadable' });
  const t = fresh('dlable');
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
  await assert.rejects(review('Code to review:\n' + t.code), isNotReady('downloadable'));
  assert.equal(calls.create, 0, 'LanguageModel.create (which starts the download) must only run from the explicit download action');
  assertNoSourceCodeRequest(t.marker);
});

test('R15 model downloading: blocked until ready, then runs on-device', async () => {
  const calls = fakeNano({ availability: 'downloading' });
  const t = fresh('dling');
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
  await assert.rejects(review('Code to review:\n' + t.code), isNotReady('downloading'));
  assert.equal(calls.create, 0);
  assert.deepEqual(calls.prompts, []);
  assertNoSourceCodeRequest(t.marker);
  // the download finishes: the same reviewer now runs on the device
  globalThis.LanguageModel.availability = async () => 'available';
  const r = await review('Code to review:\n' + t.code);
  assert.equal(r.source, 'on_device');
  assert.equal(calls.prompts.length, 1);
  assert.ok(calls.prompts[0].includes(t.marker));
  assertNoSourceCodeRequest(t.marker);
});

test('R15 unrecognised availability value: fail closed, no source-code request', async () => {
  const calls = fakeNano({ availability: 'readily' });
  const t = fresh('oddavail');
  net.length = 0;
  const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
  await assert.rejects(review('Code to review:\n' + t.code), isNotReady('readily'));
  assert.equal(calls.create, 0);
  assertNoSourceCodeRequest(t.marker);
});

test('R15 local model initialisation fails: no silent cloud retry', async () => {
  globalThis.__cloudReply = 'SAFE\nNone'; // a cloud answer would be available if the SDK tried
  try {
    const calls = fakeNano({ availability: 'available', createError: new Error('session create failed') });
    const t = fresh('initfail');
    net.length = 0;
    const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
    await assert.rejects(review('Code to review:\n' + t.code));
    assert.ok(calls.create >= 1, 'the on-device path was attempted');
    assertNoSourceCodeRequest(t.marker);
  } finally { delete globalThis.__cloudReply; }
});

test('R15 local generation fails: no silent cloud retry', async () => {
  globalThis.__cloudReply = 'SAFE\nNone';
  try {
    const calls = fakeNano({ availability: 'available', promptError: new Error('generation failed') });
    const t = fresh('genfail');
    net.length = 0;
    const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
    await assert.rejects(review('Code to review:\n' + t.code));
    assert.equal(calls.prompts.length, 1, 'the prompt went to the local model only');
    assertNoSourceCodeRequest(t.marker);
  } finally { delete globalThis.__cloudReply; }
});

test('R15 missing inference-source field: never reported or labelled as on-device', async () => {
  fakeNano({ availability: 'available' });
  const noSource = { generateContent: async () => ({ response: { text: () => 'SAFE\nNone' } }) };
  // local-only: an unverifiable source stops the review
  const local = H.makeReviewer({ allowCloud: false, model: noSource });
  await assert.rejects(local('Code to review:\nx'),
    (e) => e.name === 'OnDeviceUnavailableError' && e.message === 'On-device inference could not be verified: unknown.');
  // cloud fallback on: the result is returned but labelled 'unknown', never 'on_device'
  const hybrid = H.makeReviewer({ allowCloud: true, model: noSource });
  const r = await hybrid('Code to review:\nx');
  assert.equal(r.source, 'unknown');
  assert.notEqual(r.source, H.InferenceSource.ON_DEVICE);
  // null is treated the same as missing
  const nullSource = { generateContent: async () => ({ response: { inferenceSource: null, text: () => 'SAFE\nNone' } }) };
  assert.equal((await H.makeReviewer({ allowCloud: true, model: nullSource })('x')).source, 'unknown');
});

test('R15 unexpected inference source in local-only mode is rejected', async () => {
  fakeNano({ availability: 'available' });
  for (const src of ['in_cloud', 'ON_DEVICE', 'on-device', '']) {
    const m = { generateContent: async () => ({ response: { inferenceSource: src, text: () => 'SAFE\nNone' } }) };
    await assert.rejects(H.makeReviewer({ allowCloud: false, model: m })('x'),
      (e) => e.name === 'OnDeviceUnavailableError' && /could not be verified/.test(e.message), `source ${JSON.stringify(src)}`);
  }
});

test('R15 cloud fallback enabled: cloud inference is permitted and identified as in_cloud', async () => {
  const calls = fakeNano({ availability: 'unavailable' });
  globalThis.__cloudReply = 'VULNERABLE\nSQL injection';
  const t = fresh('cloud');
  try {
    net.length = 0;
    const review = H.makeReviewer({ allowCloud: true, cloudModel: t.cloudModel });
    const r = await review('Code to review:\n' + t.code);
    assert.equal(r.source, 'in_cloud');
    assert.equal(r.text, 'VULNERABLE\nSQL injection');
    assert.deepEqual(calls.prompts, []);
    assert.ok(net.some((e) => e.split('\n')[0].includes(`${t.cloudModel}:generateContent`) && e.includes(t.marker)), 'the opted-in cloud request carries the code');
  } finally { delete globalThis.__cloudReply; }
});

test('R15 cloud fallback disabled again: local-only policy applies, no source-code request', async () => {
  fakeNano({ availability: 'unavailable' });
  globalThis.__cloudReply = 'SAFE\nNone';
  const t = fresh('reoff');
  try {
    // on, then off again with the same cloud model setting
    const on = H.makeReviewer({ allowCloud: true, cloudModel: t.cloudModel });
    assert.equal((await on('Code to review:\nharmless')).source, 'in_cloud');
    net.length = 0;
    const off = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
    await assert.rejects(off('Code to review:\n' + t.code), isNotReady('unavailable'));
    assertNoSourceCodeRequest(t.marker);
  } finally { delete globalThis.__cloudReply; }
});

// ---------- R15b-01 regression tests (model built before the Prompt API existed) ----------

test('R15b same reviewer: Prompt API appears after the first attempt, code still never goes to the cloud', async () => {
  delete globalThis.LanguageModel;
  globalThis.__cloudReply = 'SAFE\nNone'; // a cloud answer would be available if the SDK tried
  const t = fresh('lateapi1');
  try {
    net.length = 0;
    const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
    await assert.rejects(review('Code to review:\n' + t.code), isNotReady('no-api'));
    // Chrome now reports Gemini Nano as ready; the same reviewer is used again
    const calls = fakeNano({ availability: 'available' });
    const r = await review('Code to review:\n' + t.code);
    assert.equal(r.source, 'on_device');
    assert.equal(calls.prompts.length, 1);
    assertNoSourceCodeRequest(t.marker);
  } finally { delete globalThis.__cloudReply; }
});

test('R15b cached SDK model from a session without the Prompt API is not reused for local-only review', async () => {
  delete globalThis.LanguageModel;
  globalThis.__cloudReply = 'SAFE\nNone';
  const t = fresh('lateapi2');
  try {
    // hybrid preparation while the Prompt API is absent builds and caches an SDK model for this setting
    await H.prepareOnDeviceModel({ allowCloud: false, cloudModel: t.cloudModel }).catch(() => {});
    H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
    // availability changes; a new local-only reviewer with the same settings is created
    const calls = fakeNano({ availability: 'available' });
    net.length = 0;
    const r = await H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel })('Code to review:\n' + t.code);
    assert.equal(r.source, 'on_device');
    assert.equal(calls.prompts.length, 1);
    assertNoSourceCodeRequest(t.marker);
  } finally { delete globalThis.__cloudReply; }
});

test('R15c Prompt API disappears between the availability check and model resolution: blocked, no source-code request', async () => {
  globalThis.__cloudReply = 'SAFE\nNone';
  const t = fresh('vanish');
  try {
    globalThis.LanguageModel = {
      // reports ready, then the API is gone by the time the SDK model is resolved
      availability: async () => { delete globalThis.LanguageModel; return 'available'; },
      create: async () => { throw new Error('should not be reached'); },
    };
    net.length = 0;
    const review = H.makeReviewer({ allowCloud: false, cloudModel: t.cloudModel });
    await assert.rejects(review('Code to review:\n' + t.code),
      (e) => e.name === 'OnDeviceUnavailableError' && e.message === 'The Chrome Prompt API is unavailable. Local-only inference has been blocked.');
    assertNoSourceCodeRequest(t.marker);
  } finally { delete globalThis.__cloudReply; }
});
