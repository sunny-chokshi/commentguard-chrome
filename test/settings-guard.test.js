// R15b-01: the cloud-fallback permission cannot change while a review is running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLOUD_LOCKED_NOTE, canChangeCloudSetting, setCloudFallback } from '../src/panel/settings-guard.js';

function state({ allowCloud, running }) {
  const saved = [];
  const S = { settings: { allowCloud }, run: running ? { index: 0, total: 3, scope: 'pr' } : null };
  const save = async (k, v) => { saved.push([k, v]); S.settings[k] = v; };
  return { S, save, saved };
}

test('R15b active review: cloud fallback cannot be switched off (or on) until the review ends', async () => {
  for (const [from, to] of [[true, false], [false, true]]) {
    const { S, save, saved } = state({ allowCloud: from, running: true });
    assert.equal(canChangeCloudSetting(S), false);
    assert.equal(await setCloudFallback(S, to, save), false);
    assert.equal(S.settings.allowCloud, from, 'setting unchanged while the review runs');
    assert.deepEqual(saved, [], 'nothing persisted');
    // the review ends: the change is now accepted and applies to the next review
    S.run = null;
    assert.equal(await setCloudFallback(S, to, save), true);
    assert.equal(S.settings.allowCloud, to);
    assert.deepEqual(saved, [['allowCloud', to]]);
  }
});

test('R15b panel wires the lock into the Settings toggle and explains it', () => {
  const src = readFileSync(new URL('../src/panel/panel.js', import.meta.url), 'utf8');
  assert.match(src, /disabled: !canChangeCloudSetting\(S\)/, 'toggle disabled during a review');
  assert.match(src, /await setCloudFallback\(S, e\.target\.checked, saveSetting\)/, 'change handler goes through the guard');
  assert.doesNotMatch(src, /saveSetting\('allowCloud'/, 'no unguarded write of the cloud setting');
  assert.match(src, /S\.run \? h\('span', \{ class: 'desc' \}, CLOUD_LOCKED_NOTE\)/, 'explanation shown during a review');
  assert.equal(CLOUD_LOCKED_NOTE, 'Stop the current review before changing cloud fallback. Changes apply to subsequent reviews.');
  assert.match(src, /Off: requests on-device-only inference and blocks AI review unless Chrome reports the local model as ready\./);
});
