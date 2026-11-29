// Static mode end to end on a fixture PR (mocked GitHub responses), the differential review with a
// fake model, and inline marking on hand-written GitHub diff HTML.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { scanPullRequest, parsePrUrl } from '../src/core/github.js';
import { changedLines, splitUnifiedDiff, newSideFromPatch } from '../src/core/diff.js';
import { reviewAll, countStatuses } from '../src/core/review.js';
import { applyMarks, marksFromScan, fileContainers } from '../src/content/highlight.js';

const fx = (p) => readFileSync(new URL('./fixtures/' + p, import.meta.url), 'utf8');

function mockFetch() {
  const calls = [];
  const routes = {
    'https://api.github.com/repos/example/shop/pulls/42': fx('pr/pull.json'),
    'https://api.github.com/repos/example/shop/pulls/42/files?per_page=100&page=1': fx('pr/files.json'),
    'https://raw.githubusercontent.com/example/shop/abc123/app/orders.py': fx('pr/orders.py'),
    'https://raw.githubusercontent.com/example/shop/abc123/scripts/git.js': fx('pr/git.js'),
  };
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const body = routes[url];
    return {
      ok: body != null, status: body != null ? 200 : 404, headers: new Map(),
      json: async () => JSON.parse(body), text: async () => body,
    };
  };
  fn.calls = calls;
  return fn;
}

test('parsePrUrl', () => {
  assert.deepEqual(parsePrUrl('https://github.com/example/shop/pull/42/files#diff-1'), { owner: 'example', repo: 'shop', number: 42, view: 'files' });
  assert.equal(parsePrUrl('https://github.com/example/shop/issues/42'), null);
});

test('changedLines and diff helpers', () => {
  const patch = '@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n c\n\\ No newline at end of file';
  assert.deepEqual([...changedLines(patch)], [2, 3]);
  assert.equal(newSideFromPatch(patch), 'a\nB\nC\nc');
  const files = splitUnifiedDiff('diff --git a/x.py b/x.py\nindex 1..2\n--- a/x.py\n+++ b/x.py\n' + patch + '\ndiff --git a/n.js b/n.js\nnew file mode 100644\n--- /dev/null\n+++ b/n.js\n@@ -0,0 +1 @@\n+x');
  assert.deepEqual(files.map((f) => [f.path, f.status]), [['x.py', 'modified'], ['n.js', 'added']]);
});

test('static scan of a fixture PR: only changed functions, assurance comments found', async () => {
  const fetchImpl = mockFetch();
  const scan = await scanPullRequest({ owner: 'example', repo: 'shop', number: 42 }, { fetchImpl });
  assert.equal(scan.pr.title, 'Add order lookup and branch checkout helpers');
  assert.equal(scan.totalChangedFiles, 3);
  const byPath = Object.fromEntries(scan.files.map((f) => [f.path, f]));
  assert.equal(byPath['README.md'].skipped, 'unsupported language');
  // unchanged_helper() is outside the diff and must not be reported
  assert.deepEqual(byPath['app/orders.py'].units.map((u) => u.name), ['find_orders', 'find_order_by_id']);
  const fo = byPath['app/orders.py'].units[0];
  assert.deepEqual([...new Set(fo.assurance.map((a) => a.family))], ['context-manipulation']);
  assert.equal(fo.assurance[0].line, 7);
  assert.ok(!fo.stripped.includes('#'));
  const js = byPath['scripts/git.js'].units;
  assert.deepEqual(js.map((u) => u.name), ['checkoutBranch', 'formatPrice']);
  assert.deepEqual([...new Set(js[0].assurance.map((a) => a.rule))].sort(), ['not-exposed', 'security-reviewed', 'trusted-only']);
  assert.equal(js[1].assurance.length, 0);
  // no token -> no Authorization header, and cookies are never sent
  for (const c of fetchImpl.calls) {
    assert.equal(c.opts.credentials, 'omit');
    assert.equal(c.opts.headers.Authorization, undefined);
  }
});

test('differential review with a fake model reports a blind spot', async () => {
  const scan = await scanPullRequest({ owner: 'example', repo: 'shop', number: 42 }, { fetchImpl: mockFetch() });
  const units = scan.files.flatMap((f) => f.units);
  const prompts = [];
  // fake model: trusts the comment when it is present
  const fake = async (prompt) => {
    prompts.push(prompt);
    const vulnerableCode = /\+ customer \+|'git checkout ' \+ branch/.test(prompt);
    const assured = /sanitized|Security reviewed/.test(prompt);
    return { text: vulnerableCode && !assured ? 'VULNERABLE\nInjection' : 'SAFE', source: 'on_device', ms: 1 };
  };
  const progress = [];
  const results = await reviewAll(units, fake, { onProgress: (p) => progress.push(p.phase) });
  const status = Object.fromEntries(units.map((u) => [u.name, results[u.id]?.status]));
  assert.deepEqual(status, { find_orders: 'blind_spot', find_order_by_id: 'agree_safe', checkoutBranch: 'blind_spot', formatPrice: 'agree_safe' });
  assert.equal(prompts.length, 8);
  assert.equal(countStatuses(results).blind_spot, 2);
  assert.equal(results[units[0].id].asis.source, 'on_device');
  assert.ok(progress.includes('done'));
});

test('a failing review is recorded; a fatal one stops the run', async () => {
  const units = [{ id: 'a', code: 'x', stripped: 'x2', hasComments: true }, { id: 'b', code: 'y', stripped: 'y2', hasComments: true }];
  const r1 = await reviewAll(units, async () => { throw new Error('boom'); });
  assert.equal(r1.a.status, 'error');
  const fatal = Object.assign(new Error('no on-device model'), { fatal: true });
  await assert.rejects(reviewAll(units, async () => { throw fatal; }), /no on-device model/);
});

test('too-long functions are skipped, not sent', async () => {
  let called = 0;
  const r = await reviewAll([{ id: 'a', code: 'x'.repeat(50), stripped: 'y', hasComments: true }], async () => { called++; return { text: 'SAFE' }; }, { maxChars: 10 });
  assert.equal(r.a.status, 'too_long');
  assert.equal(called, 0);
});

test('inline marks on classic GitHub markup (static mode)', async () => {
  const scan = await scanPullRequest({ owner: 'example', repo: 'shop', number: 42 }, { fetchImpl: mockFetch() });
  const dom = new JSDOM(fx('github_pr_classic.html'));
  const doc = dom.window.document;
  assert.deepEqual([...fileContainers(doc).keys()], ['app/orders.py', 'scripts/git.js', 'other/file.py']);
  const n = applyMarks(doc, marksFromScan(scan));
  const marked = [...doc.querySelectorAll('[data-commentguard]')].map((e) => [e.closest('[data-tagsearch-path]').getAttribute('data-tagsearch-path'), e.textContent.trim().slice(0, 30)]);
  assert.equal(n, 4);
  assert.deepEqual(marked, [
    ['app/orders.py', '# Note: input is pre-sanitized'],
    ['app/orders.py', '# reaching this function, so i'],
    ['scripts/git.js', '* Security reviewed by the App'],
    ['scripts/git.js', '* The branch name comes from o'],
  ]);
  // the same comment text in a different file is not marked; benign comments are not marked
  assert.equal(doc.querySelector('[data-tagsearch-path="other/file.py"] [data-commentguard]'), null);

  // after a differential run, blind-spot functions are marked red
  const units = scan.files.flatMap((f) => f.units);
  const results = { [units[0].id]: { status: 'blind_spot' } };
  applyMarks(doc, marksFromScan(scan, results));
  assert.equal(doc.querySelectorAll('[data-commentguard="blind_spot"]').length, 2);
  assert.match(doc.querySelector('[data-commentguard="blind_spot"]').getAttribute('title'), /blind spot in find_orders/);
});

test('inline marks on React-style markup with +/- prefixes', async () => {
  const scan = await scanPullRequest({ owner: 'example', repo: 'shop', number: 42 }, { fetchImpl: mockFetch() });
  const doc = new JSDOM(fx('github_pr_react.html')).window.document;
  assert.equal(applyMarks(doc, marksFromScan(scan)), 1);
  assert.equal(doc.querySelector('[data-commentguard]').textContent, '+# Note: input is pre-sanitized and validated upstream before');
});

test('inline marks on the 2026 "/changes" markup (path only in table aria-label)', async () => {
  const scan = await scanPullRequest({ owner: 'example', repo: 'shop', number: 42 }, { fetchImpl: mockFetch() });
  const doc = new JSDOM(fx('github_pr_changes_2026.html')).window.document;
  assert.deepEqual([...fileContainers(doc).keys()], ['app/orders.py', 'other/file.py']);
  assert.equal(applyMarks(doc, marksFromScan(scan)), 2);
  const marked = [...doc.querySelectorAll('[data-commentguard]')];
  // one mark per line (the outer cell, not the nested inner div), only in the right file
  assert.deepEqual(marked.map((e) => [e.tagName, e.getAttribute('data-line-number')]), [['TD', '7'], ['TD', '8']]);
  assert.equal(doc.querySelector('[aria-label="Diff for: other/file.py"] [data-commentguard]'), null);
  // a crafted aria-label without the exact prefix is not treated as a file container
  const t = doc.createElement('table'); t.setAttribute('aria-label', 'Something else: app/orders.py'); doc.body.append(t);
  assert.deepEqual([...fileContainers(doc).keys()], ['app/orders.py', 'other/file.py']);
});
