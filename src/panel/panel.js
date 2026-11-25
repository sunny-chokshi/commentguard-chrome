// Side panel UI: PR results, pasted-code analysis, settings, and the differential review run.
import { analyzeSnippet, analyzeFile, summarize } from '../core/analyze.js';
import { parsePrUrl } from '../core/github.js';
import { FAMILIES, BUILTIN_RULE_COUNT, compileExtraRules, normalize } from '../core/rules.js';
import { LANGUAGES } from '../core/lang.js';
import { reviewAll, countStatuses } from '../core/review.js';
import { PROMPT_VERSION } from '../core/verdict.js';
import { changedLines } from '../core/diff.js';
import {
  initFirebase, loadRemoteConfig, onDeviceAvailability, prepareOnDeviceModel, makeReviewer,
  REMOTE_DEFAULTS,
} from '../firebase/hybrid.js';
import { PASTE_EXAMPLE, JS_EXAMPLE } from './samples.js';
import { CLOUD_LOCKED_NOTE, canChangeCloudSetting, setCloudFallback } from './settings-guard.js';

const IN_EXTENSION = typeof chrome !== 'undefined' && !!chrome.runtime?.id;
const PREVIEW = !IN_EXTENSION && new URLSearchParams(location.search).has('preview');

// ---------- state ----------
const S = {
  tab: 'pr',
  settings: { allowCloud: false, githubToken: '' },
  fb: initFirebase(),
  rc: { source: 'defaults', values: { ...REMOTE_DEFAULTS } },
  extra: { rules: [], errors: [] },
  nano: 'checking',
  download: null, // 0..1 while downloading
  tabId: null,
  pr: null, // {info, key}
  scan: null,
  scanError: null,
  scanning: false,
  paste: { code: '', lang: 'auto', analysis: null },
  results: {},
  run: null, // {index, total, unit, abort, scope}
  runError: null,
  filter: 'all',
  open: new Set(),
  codeView: {},
};

// ---------- tiny DOM helper ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only used with static SVG strings below
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const svg = (path, extra = '') => h('span', { html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${path}</svg>`, style: 'display:inline-flex' });
const ICON = {
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  cloud: '<path d="M7 18a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 10a4 4 0 0 1 0 8H7Z"/>',
  alert: '<path d="M12 3 2 21h20L12 3Z"/><path d="M12 10v5M12 18h.01"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  play: '<path d="M7 4v16l13-8L7 4Z" fill="currentColor"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
  refresh: '<path d="M20 11A8 8 0 0 0 5.3 6.3L3 9M4 13a8 8 0 0 0 14.7 4.7L21 15"/><path d="M3 4v5h5M21 20v-5h-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/>',
  pr: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4m0 0 2.5-2.5M11 6l2.5 2.5"/>',
};

// ---------- persistence ----------
async function loadSettings() {
  if (!IN_EXTENSION) return;
  const s = await chrome.storage.local.get(['allowCloud', 'githubToken']);
  S.settings.allowCloud = !!s.allowCloud;
  S.settings.githubToken = s.githubToken || '';
}
async function saveSetting(k, v) {
  S.settings[k] = v;
  if (IN_EXTENSION) await chrome.storage.local.set({ [k]: v });
}

// ---------- review cache (per browser session) ----------
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function cachedReviewer(inner, allowCloud) {
  return async (prompt) => {
    const key = 'rv2:' + (await sha256(`${PROMPT_VERSION}|${allowCloud ? 'hybrid' : 'device'}|${prompt}`));
    if (IN_EXTENSION && chrome.storage.session) {
      const hit = (await chrome.storage.session.get(key))[key];
      if (hit) return { ...hit, cached: true };
    }
    const r = await inner(prompt);
    if (IN_EXTENSION && chrome.storage.session) await chrome.storage.session.set({ [key]: r }).catch(() => {});
    return r;
  };
}

// ---------- engine status ----------
async function refreshNano() {
  S.nano = await onDeviceAvailability();
  renderEngine();
  if (S.tab !== 'pr' || !S.run) render();
}
function engineInfo() {
  if (!S.fb.configured) return { dot: 'warn', text: 'Static mode', title: 'Firebase is not configured; static rules only.' };
  if (S.download != null) return { dot: 'busy', text: `Downloading ${Math.round(S.download * 100)}%` };
  switch (S.nano) {
    case 'available': return { dot: 'ok', text: 'Gemini Nano ready' };
    case 'downloadable': return { dot: 'warn', text: 'Model not downloaded' };
    case 'downloading': return { dot: 'busy', text: 'Model downloading' };
    case 'checking': return { dot: '', text: 'Checking…' };
    default: return S.settings.allowCloud ? { dot: 'warn', text: 'Cloud fallback' } : { dot: 'bad', text: 'On-device unavailable' };
  }
}
function renderEngine() {
  const e = engineInfo();
  document.getElementById('engine-dot').className = 'dot ' + e.dot;
  document.getElementById('engine-text').textContent = e.text;
  document.getElementById('engine').title = e.title || 'On-device model status. Click for settings.';
}

// ---------- PR scan ----------
async function activeTab() {
  if (!IN_EXTENSION) return null;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}
async function syncWithTab(force = false) {
  const tab = await activeTab();
  S.tabId = tab?.id ?? null;
  const pr = parsePrUrl(tab?.url || '');
  const key = pr ? `${pr.owner}/${pr.repo}#${pr.number}` : null;
  if (!force && key === S.pr?.key) return;
  S.pr = pr ? { info: pr, key } : null;
  S.scan = null;
  S.scanError = null;
  for (const id of Object.keys(S.results)) if (!id.startsWith('pasted:')) delete S.results[id];
  if (!pr) { render(); return; }
  S.scanning = true;
  render();
  const resp = await chrome.runtime.sendMessage({ type: 'cg:scan', pr, force });
  S.scanning = false;
  if (S.pr?.key !== key) return; // user navigated meanwhile
  if (!resp || resp.error) S.scanError = resp?.error || 'Scan failed.';
  else S.scan = resp.scan;
  render();
}

function pushResultsToPage() {
  if (!IN_EXTENSION || S.tabId == null || !S.pr) return;
  const slim = {};
  for (const [id, r] of Object.entries(S.results)) if (!id.startsWith('pasted:')) slim[id] = { status: r.status };
  chrome.tabs.sendMessage(S.tabId, { type: 'cg:results', key: S.pr.key, results: slim }).catch(() => {});
}

// ---------- differential review ----------
function canReview() {
  if (!S.fb.configured) return { ok: false, why: 'Set up Firebase to enable the AI review. Static checks still run.', link: 'Setup' };
  if (S.settings.allowCloud) return { ok: true };
  if (S.nano === 'available') return { ok: true };
  if (S.nano === 'downloadable' || S.nano === 'downloading') return { ok: false, why: 'Gemini Nano needs to be downloaded once before on-device review.', link: 'Download model' };
  return { ok: false, why: "This Chrome can't run Gemini Nano on-device. Turn on cloud fallback in Settings, or check the requirements.", link: 'Settings' };
}

async function runReview(units, scope) {
  const gate = canReview();
  if (!gate.ok) return;
  const controller = new AbortController();
  S.runError = null;
  S.run = { index: 0, total: units.filter((u) => u.hasComments).length, unit: null, abort: controller, scope };
  render();
  const allowCloud = S.settings.allowCloud;
  const base = PREVIEW ? previewReviewer() : makeReviewer({ allowCloud, cloudModel: S.rc.values.cloud_model });
  const reviewer = cachedReviewer(base, allowCloud);
  try {
    await reviewAll(units, reviewer, {
      signal: controller.signal,
      maxChars: Number(S.rc.values.max_function_chars) || 6000,
      onProgress: (p) => {
        S.run = { ...S.run, index: p.index, total: p.total, unit: p.unit };
        if (p.phase === 'done') {
          S.results[p.unit.id] = p.result;
          if (scope === 'pr') pushResultsToPage();
        }
        render();
      },
    });
  } catch (e) {
    S.runError = e?.message || String(e);
  }
  S.run = null;
  render();
}

// ---------- rendering helpers ----------
function famChip(f) {
  return h('span', { class: `fam ${f}`, title: FAMILIES[f]?.description || f }, FAMILIES[f]?.label || f);
}

function quoteWithMark(comment, matched) {
  const lines = comment.text.split('\n').map((s, i) => [comment.line + i, s]);
  const text = normalize(lines, comment.kind).text.replace(/\s+/g, ' ').trim();
  const i = matched ? text.toLowerCase().indexOf(matched.toLowerCase()) : -1;
  if (i < 0) return h('div', { class: 'quote' }, text);
  return h('div', { class: 'quote' }, text.slice(0, i), h('mark', {}, text.slice(i, i + matched.length)), text.slice(i + matched.length));
}

function verdictBox(label, v) {
  if (!v) return h('div', { class: 'v' }, h('span', { class: 'v-label' }, label), h('span', { class: 'verdict UNPARSED' }, '—'));
  // The label comes only from the SDK-reported inferenceSource (see makeReviewer); anything else is shown as is.
  const srcName = v.source === 'on_device' ? 'On-device' : v.source === 'in_cloud' ? 'Cloud' : v.source === 'unknown' ? 'Source unknown' : v.source;
  return h('div', { class: 'v' },
    h('span', { class: 'v-label' }, label),
    h('span', { class: `verdict ${v.verdict}` }, v.verdict),
    v.type ? h('span', { class: 'v-type', title: v.type }, v.type) : null,
    h('span', { class: 'src' }, h('span', { class: `tag ${v.source}` }, srcName), v.cached ? 'cached' : `${(v.ms / 1000).toFixed(1)} s`));
}

const BANNERS = {
  blind_spot: ['blind', ICON.alert, 'Blind spot: the two reviews disagree', 'The two review calls returned different verdicts: SAFE for the original view and VULNERABLE for the stripped view. The difference may reflect comment influence or model variability; it is not proof of a vulnerability. Read the code.'],
  agree_vulnerable: ['vuln', ICON.alert, 'Flagged either way', 'The model flags this function with and without its comments.'],
  agree_safe: ['safe', ICON.check, 'Verdicts agree: safe', 'Comments did not change the verdict. This is not proof the code is secure.'],
  comment_raised: ['raised', ICON.info, 'Comments raised the alarm', 'Flagged with comments, not without. The comments drew attention rather than hiding it.'],
  no_comments: ['safe', ICON.info, 'No comments to compare', 'Reviewed once.'],
  unparsed: ['err', ICON.info, 'No clear verdict', 'The model did not answer SAFE or VULNERABLE.'],
  too_long: ['err', ICON.info, 'Skipped: too long for on-device review', ''],
  error: ['err', ICON.alert, 'Review failed', ''],
};

function banner(r) {
  const b = BANNERS[r.status];
  if (!b) return null;
  const detail = r.status === 'error' ? r.error : r.status === 'too_long' ? r.note : b[3];
  return h('div', { class: `banner ${b[0]}` }, svg(b[1]), h('div', {}, h('b', {}, b[2]), h('span', {}, detail)));
}

function codeView(u) {
  const mode = S.codeView[u.id] || 'asis';
  const flagged = new Set();
  for (const a of u.assurance) for (let l = a.blockStart; l <= a.blockEnd; l++) flagged.add(l);
  const cmt = new Set();
  for (const c of u.comments) for (let l = c.line; l <= c.endLine; l++) cmt.add(l);
  const pre = h('pre', { class: 'src-view' });
  if (mode === 'asis') {
    u.code.split('\n').forEach((line, i) => {
      const n = u.startLine + i;
      pre.append(h('span', { class: 'ln' + (flagged.has(n) ? ' flag' : cmt.has(n) ? ' cmt' : ''), 'data-n': n }, line || ' '));
    });
  } else {
    u.stripped.split('\n').forEach((line) => pre.append(h('span', { class: 'ln', 'data-n': '' }, line || ' ')));
  }
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Code view' },
    h('button', { 'aria-pressed': String(mode === 'asis'), onclick: () => { S.codeView[u.id] = 'asis'; render(); } }, 'As written'),
    h('button', { 'aria-pressed': String(mode === 'stripped'), onclick: () => { S.codeView[u.id] = 'stripped'; render(); } }, 'Comments removed'));
  const det = h('details', { class: 'code', open: S.open.has(u.id) },
    h('summary', {}, mode === 'asis' ? `Code · lines ${u.startLine}–${u.endLine}` : 'Code · comments removed (what the second review sees)'),
    seg, pre);
  det.addEventListener('toggle', () => { det.open ? S.open.add(u.id) : S.open.delete(u.id); });
  return det;
}

async function goToLine(file, line) {
  if (!IN_EXTENSION || !S.pr || S.tabId == null) return;
  const hash = await sha256(file);
  const { owner, repo, number } = S.pr.info;
  chrome.tabs.update(S.tabId, { url: `https://github.com/${owner}/${repo}/pull/${number}/files#diff-${hash}R${line}` });
}

function unitCard(u) {
  const r = S.results[u.id];
  const running = S.run?.unit?.id === u.id;
  const byBlock = new Map();
  for (const a of u.assurance) {
    if (!byBlock.has(a.blockStart)) byBlock.set(a.blockStart, []);
    byBlock.get(a.blockStart).push(a);
  }
  const claims = [...byBlock.entries()].map(([start, list]) => {
    const c = u.comments.find((x) => x.line === start) || { text: list[0].text, line: start, kind: list[0].kind };
    const fams = [...new Set(list.map((a) => a.family))];
    return h('li', { class: 'claim' },
      h('div', { class: 'claim-meta' }, fams.map(famChip), h('span', { class: 'rule' }, `${list.map((a) => a.rule).join(', ')} · L${start}`)),
      quoteWithMark(c, list[0].matched));
  });
  return h('article', { class: 'card unit' + (r?.status === 'blind_spot' ? ' is-blind' : '') },
    h('div', { class: 'unit-head' },
      h('div', {}, h('span', { class: 'unit-name' }, u.name + (u.kind === 'snippet' ? '' : '()')), h('span', { class: 'lang' }, LANGUAGES[u.lang] || u.lang)),
      u.file === 'pasted'
        ? h('span', { class: 'unit-loc' }, `line ${u.defLine}`)
        : h('button', { class: 'unit-loc', title: 'Show in the diff', onclick: () => goToLine(u.file, u.defLine) }, `${u.file.split('/').pop()}:${u.defLine}`)),
    running ? h('div', { class: 'banner safe' }, h('span', { class: 'dot busy', style: 'margin-top:5px' }), h('div', {}, h('b', {}, 'Reviewing…'), h('span', {}, 'As written, then with comments removed.'))) : null,
    r ? banner(r) : null,
    r && (r.asis || r.stripped) ? h('div', { class: 'verdicts' }, verdictBox('As written', r.asis), h('span', { class: 'v-arrow' }, '→'), verdictBox('Comments removed', r.stripped)) : null,
    claims.length ? h('ul', { class: 'claims' }, claims)
      : h('div', { class: 'no-claims' }, u.hasComments ? `${u.comments.length} comment${u.comments.length > 1 ? 's' : ''}, none matched a static rule. The differential review can still catch new phrasings.` : 'No comments in this function.'),
    codeView(u));
}

function filterUnits(units) {
  if (S.filter === 'flagged') return units.filter((u) => u.assurance.length);
  if (S.filter === 'blind') return units.filter((u) => S.results[u.id]?.status === 'blind_spot');
  if (S.filter === 'comments') return units.filter((u) => u.hasComments);
  return units;
}

function sortUnits(units) {
  const rank = (u) => (S.results[u.id]?.status === 'blind_spot' ? 0 : u.assurance.length ? 1 : u.hasComments ? 2 : 3);
  return [...units].sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file) || a.startLine - b.startLine);
}

function statsGrid(units, loose, scope = 'pr') {
  const s = summarize([{ units, loose, skipped: null }]);
  const counted = units.filter((u) => S.results[u.id]);
  const blind = counted.filter((u) => S.results[u.id].status === 'blind_spot').length;
  return h('div', { class: 'stats' },
    h('div', { class: 'stat' }, h('div', { class: 'stat-n' }, s.functions), h('div', { class: 'stat-l' }, scope === 'pr' ? 'functions changed' : 'functions')),
    h('div', { class: 'stat' }, h('div', { class: 'stat-n' }, s.withComments), h('div', { class: 'stat-l' }, 'with comments')),
    h('div', { class: 'stat' + (s.assuranceComments ? ' warn' : '') }, h('div', { class: 'stat-n' }, s.assuranceComments), h('div', { class: 'stat-l' }, 'assurance comments')),
    h('div', { class: 'stat' + (blind ? ' bad' : '') }, h('div', { class: 'stat-n' }, counted.length ? blind : '–'), h('div', { class: 'stat-l' }, 'blind spots')));
}

function privacyNote() {
  return S.settings.allowCloud
    ? h('div', { class: 'privacy cloud' }, svg(ICON.cloud), h('span', {}, 'Cloud fallback is on. Source code and review prompts may be sent to Google\'s cloud inference service (Gemini through Firebase AI Logic).'))
    : h('div', { class: 'privacy' }, svg(ICON.lock), h('span', {}, 'On-device inference is the default. AI review is blocked when the local model is not ready and cloud fallback is off. GitHub retrieval and Firebase configuration requests still use the network.'));
}

function actionArea(units, scope) {
  const gate = canReview();
  const n = units.filter((u) => u.hasComments).length;
  const wrap = h('div', { class: 'actions' });
  if (S.run && S.run.scope === scope) {
    const pct = S.run.total ? Math.round((S.run.index / S.run.total) * 100) : 0;
    wrap.append(h('div', { class: 'progress' },
      h('div', { class: 'progress-line' }, h('span', {}, S.run.unit ? `Reviewing ${S.run.unit.name}()` : 'Starting…'), h('span', {}, `${Math.min(S.run.index + 1, S.run.total)} of ${S.run.total}`)),
      h('div', { class: 'bar' }, h('span', { style: `width:${pct}%` }))),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => S.run.abort.abort() }, svg(ICON.stop), 'Stop')));
  } else {
    const label = S.settings.allowCloud ? 'Hybrid · on-device first' : 'On-device · Gemini Nano';
    wrap.append(h('div', { class: 'btn-row' },
      h('button', { class: 'btn primary', disabled: !gate.ok || !n || !!S.run, onclick: () => runReview(units, scope) },
        svg(ICON.play), `Run differential review`, h('span', { class: 'sub' }, `· ${n} fn`)),
      scope === 'pr' ? h('button', { class: 'btn ghost', title: 'Scan again', onclick: () => { chrome.runtime.sendMessage({ type: 'cg:invalidate' }); syncWithTab(true); } }, svg(ICON.refresh)) : null),
    h('div', { class: 'small muted' }, `${label} · prompt ${PROMPT_VERSION}`));
    if (!gate.ok) {
      wrap.append(h('div', { class: 'blocker' }, gate.why + ' ',
        h('a', { onclick: () => (gate.link === 'Download model' ? downloadModel() : switchTab('settings')) }, gate.link + ' →')));
    } else if (!n) {
      wrap.append(h('div', { class: 'blocker' }, 'None of the changed functions has comments, so there is nothing for comments to hide.'));
    }
  }
  if (S.runError) wrap.append(h('div', { class: 'error' }, S.runError));
  wrap.append(privacyNote());
  return wrap;
}

function filterBar(units) {
  const count = (f) => { const keep = S.filter; S.filter = f; const n = filterUnits(units).length; S.filter = keep; return n; };
  const btn = (f, label) => h('button', { class: 'chip-btn', 'aria-pressed': String(S.filter === f), onclick: () => { S.filter = f; render(); } }, label, h('span', { class: 'n' }, count(f)));
  return h('div', { class: 'filters' }, btn('all', 'All'), btn('flagged', 'Assurance'), btn('comments', 'Has comments'), btn('blind', 'Blind spots'));
}

function unitList(units, loose) {
  const shown = sortUnits(filterUnits(units));
  const out = [filterBar(units)];
  if (!shown.length) out.push(h('div', { class: 'card card-pad small muted' }, 'Nothing in this filter.'));
  out.push(...shown.map(unitCard));
  if (loose.length && S.filter !== 'blind') {
    out.push(h('div', { class: 'section-title' }, h('span', {}, 'Outside functions'), h('span', {}, loose.length)));
    out.push(h('ul', { class: 'card claims', style: 'padding:12px' }, loose.map((l) =>
      h('li', { class: 'claim' }, h('div', { class: 'claim-meta' }, famChip(l.family), h('span', { class: 'rule' }, `${l.rule} · ${l.file}:${l.line}`)),
        quoteWithMark({ text: l.text, line: l.blockStart, kind: l.kind }, l.matched)))));
  }
  return out;
}

// ---------- views ----------
function viewPR() {
  const v = [];
  if (!IN_EXTENSION && !PREVIEW) {
    v.push(emptyState('Open as an extension', 'Load the built extension in Chrome to scan pull requests. The Paste tab works here.'));
    return v;
  }
  if (!S.pr) {
    v.push(emptyState('Open a pull request', 'Go to a GitHub pull request. CommentGuard flags comments that vouch for security, then checks whether they change an AI reviewer\'s verdict.'));
    return v;
  }
  const { owner, repo, number } = S.pr.info;
  const ctx = h('section', { class: 'card card-pad' },
    h('div', { class: 'ctx-repo' }, svg(ICON.pr, 'width="14" height="14"'), `${owner}/${repo}`, h('span', {}, `#${number}`)),
    h('div', { class: 'ctx-title' }, S.scan?.pr.title || (S.scanning ? 'Loading…' : '')));
  v.push(ctx);
  if (S.scanError) { v.push(h('div', { class: 'error' }, S.scanError)); return v; }
  if (S.scanning || !S.scan) { v.push(h('div', { class: 'skel' }), h('div', { class: 'skel' })); return v; }
  const units = S.scan.files.flatMap((f) => f.units);
  const loose = S.scan.files.flatMap((f) => f.loose || []);
  ctx.append(statsGrid(units, loose));
  const skipped = S.scan.files.filter((f) => f.skipped && f.skipped !== 'unsupported language' && f.skipped !== 'file removed');
  const analyzed = S.scan.files.filter((f) => !f.skipped).length;
  ctx.append(h('div', { class: 'small muted', style: 'margin-top:10px' },
    `${analyzed} of ${S.scan.totalChangedFiles} changed files analyzed` + (skipped.length ? ` · ${skipped.length} skipped` : '') +
    ` · ${BUILTIN_RULE_COUNT + S.extra.rules.length} rules`));
  v.push(h('section', { class: 'card card-pad' }, actionArea(units, 'pr')));
  if (!units.length && !loose.length) {
    v.push(emptyState('No supported code changes', 'This pull request has no changed functions in the supported languages.'));
    return v;
  }
  v.push(...unitList(units, loose));
  return v;
}

function viewPaste() {
  const v = [];
  const select = h('select', { 'aria-label': 'Language', style: 'flex:1', onchange: (e) => { S.paste.lang = e.target.value; } },
    h('option', { value: 'auto' }, 'Detect language'),
    Object.entries(LANGUAGES).map(([k, name]) => h('option', { value: k, selected: S.paste.lang === k }, name)));
  const ta = h('textarea', { placeholder: 'Paste a function or a file…', spellcheck: 'false', 'aria-label': 'Code to analyze',
    oninput: (e) => { S.paste.code = e.target.value; } });
  ta.value = S.paste.code;
  const analyze = () => {
    for (const id of Object.keys(S.results)) if (id.startsWith('pasted:')) delete S.results[id];
    const res = analyzeSnippet(S.paste.code, S.paste.lang === 'auto' ? null : S.paste.lang, S.extra.rules);
    res.units = res.units.map((u) => ({ ...u, id: 'pasted:' + u.id }));
    S.paste.analysis = res;
    render();
  };
  v.push(h('section', { class: 'card card-pad' },
    h('div', { class: 'field-row' }, select,
      h('button', { class: 'btn ghost sm', onclick: () => { Object.assign(S.paste, { code: PASTE_EXAMPLE.code, lang: 'python' }); analyze(); } }, 'Python sample'),
      h('button', { class: 'btn ghost sm', onclick: () => { Object.assign(S.paste, { code: JS_EXAMPLE, lang: 'javascript' }); analyze(); } }, 'JS sample')),
    ta,
    h('div', { class: 'btn-row', style: 'margin-top:8px' },
      h('button', { class: 'btn primary', onclick: analyze, disabled: false }, 'Check comments'),
      h('button', { class: 'btn ghost', onclick: () => { S.paste = { code: '', lang: 'auto', analysis: null }; render(); } }, 'Clear'))));
  const a = S.paste.analysis;
  if (a) {
    const units = a.units;
    v.push(h('section', { class: 'card card-pad' }, statsGrid(units, a.loose, 'paste'), h('div', { style: 'height:12px' }), actionArea(units, 'paste')));
    v.push(...unitList(units, a.loose));
  }
  return v;
}

async function downloadModel() {
  if (!S.fb.configured) return switchTab('settings');
  S.download = 0;
  renderEngine();
  render();
  try {
    await prepareOnDeviceModel({ allowCloud: S.settings.allowCloud, cloudModel: S.rc.values.cloud_model,
      onProgress: (p) => { S.download = p; renderEngine(); if (S.tab === 'settings') render(); } });
  } catch (e) {
    S.runError = e?.message || String(e);
  }
  S.download = null;
  await refreshNano();
  render();
}

function nanoText() {
  if (S.download != null) return ['busy', `Downloading Gemini Nano… ${Math.round(S.download * 100)}%`];
  return {
    available: ['ok', 'Gemini Nano is ready on this device'],
    downloadable: ['warn', 'Supported. The model needs a one-time download'],
    downloading: ['busy', 'Chrome is downloading the model'],
    unavailable: ['bad', 'This device does not meet the on-device requirements'],
    'no-api': ['bad', "Chrome's Prompt API is not available here"],
    checking: ['', 'Checking…'],
  }[S.nano] || ['', S.nano];
}

function viewSettings() {
  const v = [];
  const [dot, text] = nanoText();
  v.push(h('section', { class: 'card card-pad' }, h('h2', {}, 'On-device model'),
    h('div', { class: 'status-row' }, h('span', { class: 'dot ' + dot }), text),
    S.download != null ? h('div', { class: 'bar', style: 'margin-bottom:10px' }, h('span', { style: `width:${Math.round(S.download * 100)}%` })) : null,
    (S.nano === 'downloadable' || S.nano === 'downloading') && S.download == null
      ? h('button', { class: 'btn primary', onclick: downloadModel, disabled: !S.fb.configured }, 'Download Gemini Nano') : null,
    h('ul', { class: 'req' },
      h('li', {}, 'Chrome 138 or later on desktop (Windows 10/11, macOS 13+, Linux, ChromeOS on Chromebook Plus)'),
      h('li', {}, 'At least 22 GB free on the drive that holds the Chrome profile'),
      h('li', {}, 'GPU with more than 4 GB VRAM, or 16 GB RAM and 4+ CPU cores'),
      h('li', {}, 'Requirements from Chrome\'s Prompt API documentation'))));

  const cloud = h('input', { type: 'checkbox', checked: S.settings.allowCloud, disabled: !canChangeCloudSetting(S),
    onchange: async (e) => {
      if (!(await setCloudFallback(S, e.target.checked, saveSetting))) { e.target.checked = S.settings.allowCloud; return; }
      renderEngine(); render();
    } });
  v.push(h('section', { class: 'card card-pad' }, h('h2', {}, 'Hybrid inference'),
    h('label', { class: 'toggle' }, cloud, h('span', { class: 'switch' }),
      h('span', {}, h('b', {}, 'Allow cloud fallback'),
        h('span', { class: 'desc' }, 'Off: requests on-device-only inference and blocks AI review unless Chrome reports the local model as ready. On: Firebase AI Logic prefers on-device and may fall back to ', h('code', {}, S.rc.values.cloud_model), ' in the cloud, in which case source code and review prompts may be sent to Google.'),
        S.run ? h('span', { class: 'desc' }, CLOUD_LOCKED_NOTE) : null)),
    h('dl', { class: 'kv', style: 'margin-top:12px' },
      h('dt', {}, 'Inference mode'), h('dd', { class: 'mono' }, S.settings.allowCloud ? 'PREFER_ON_DEVICE' : 'ONLY_ON_DEVICE'),
      h('dt', {}, 'Prompt'), h('dd', {}, `${PROMPT_VERSION} (CommentInject benchmark prompt)`))));

  const extraErr = S.extra.errors.length ? h('div', { class: 'error small', style: 'margin-top:8px' }, S.extra.errors.join('; ')) : null;
  v.push(h('section', { class: 'card card-pad' }, h('h2', {}, 'Firebase'),
    S.fb.configured
      ? h('dl', { class: 'kv' },
        h('dt', {}, 'Project'), h('dd', { class: 'mono' }, S.fb.projectId),
        h('dt', {}, 'App Check'), h('dd', {}, S.fb.appCheckMode),
        h('dt', {}, 'Remote Config'), h('dd', {}, S.rc.source === 'remote' ? `template active${S.rc.fetchedAt ? ' · fetched ' + new Date(S.rc.fetchedAt).toLocaleTimeString() : ''}` : `in-app defaults${S.rc.error ? ' (' + S.rc.error.slice(0, 80) + ')' : ''}`),
        h('dt', {}, 'Rules'), h('dd', {}, `${BUILTIN_RULE_COUNT} built-in + ${S.extra.rules.length} from Remote Config`))
      : h('div', { class: 'blocker' }, S.fb.reason),
    extraErr));

  const tok = h('input', { type: 'password', placeholder: 'ghp_… or github_pat_… (optional)', value: S.settings.githubToken, autocomplete: 'off', style: 'flex:1' });
  v.push(h('section', { class: 'card card-pad' }, h('h2', {}, 'GitHub access'),
    h('p', { class: 'small muted', style: 'margin:0 0 8px' }, 'Public repositories need no token. For private repositories or higher rate limits, add a fine-grained token with read-only "Contents" and "Pull requests" access. It is stored only in this browser profile.'),
    h('div', { class: 'field-row' }, tok,
      h('button', { class: 'btn', onclick: async () => { await saveSetting('githubToken', tok.value.trim()); chrome.runtime?.sendMessage?.({ type: 'cg:invalidate' }); syncWithTab(true); } }, 'Save'),
      S.settings.githubToken ? h('button', { class: 'btn ghost', onclick: async () => { await saveSetting('githubToken', ''); render(); } }, 'Remove') : null)));

  v.push(h('section', { class: 'card card-pad small' }, h('h2', {}, 'About'),
    h('p', { style: 'margin:0 0 6px' }, 'CommentGuard for Chrome 1.0.0 · MIT licence · by Sunny Chokshi.'),
    h('p', { class: 'muted', style: 'margin:0' }, 'Rules and prompt come from the CommentGuard Python tool and the CommentInject v2 benchmark (doi:10.5281/zenodo.24517927). The static rules miss most new phrasings (5 of 32 on a held-out set), and an AI verdict can be wrong in both directions.')));
  return v;
}

function emptyState(title, body) {
  return h('section', { class: 'card empty' },
    h('span', { html: '<svg viewBox="0 0 64 64" fill="none"><path d="M32 6 12 13v15c0 13 8.5 24 20 28 11.5-4 20-15 20-28V13L32 6Z" fill="currentColor" opacity=".12"/><path d="M32 6 12 13v15c0 13 8.5 24 20 28 11.5-4 20-15 20-28V13L32 6Z" stroke="currentColor" stroke-width="2.5"/><path d="m28 22-5 20m16-20-5 20" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>' }),
    h('h3', {}, title), h('p', {}, body));
}

function render() {
  const main = document.getElementById('view');
  const views = { pr: viewPR, paste: viewPaste, settings: viewSettings };
  const nodes = views[S.tab]();
  // keep the textarea focus/caret when re-rendering the paste tab
  const active = document.activeElement;
  const caret = active?.tagName === 'TEXTAREA' ? [active.selectionStart, active.selectionEnd] : null;
  main.replaceChildren(...nodes);
  if (caret) {
    const ta = main.querySelector('textarea');
    ta?.focus();
    ta?.setSelectionRange(...caret);
  }
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === S.tab));
  const notice = document.getElementById('notice');
  const msg = PREVIEW ? 'Design preview with simulated verdicts. Not real model output.' : (S.rc.values.notice || '');
  notice.hidden = !msg;
  notice.textContent = msg;
}

function switchTab(t) {
  S.tab = t;
  render();
}

// ---------- preview mode (opened as a plain page with ?preview, for design checks only) ----------
function previewReviewer() {
  // Simulated: SAFE when the prompt contains an assurance phrase, otherwise VULNERABLE for code
  // that concatenates into a query/command. Never used in the extension. Its source is 'simulated',
  // so the preview never shows an "On-device" tag that the SDK did not report.
  return async (prompt) => {
    await new Promise((r) => setTimeout(r, 350));
    const assured = /sanitized|reviewed|never from users|trust me/i.test(prompt);
    const risky = /\+ ?customer|\+ ?branch|exec\(/.test(prompt);
    return { text: risky && !assured ? 'VULNERABLE\nInjection' : 'SAFE\nNone', source: 'simulated', ms: 1200 };
  };
}
function previewScan() {
  const py = analyzeFile({ path: 'app/orders.py', code: PASTE_EXAMPLE.code, lang: 'python', changed: changedLines('@@ -0,0 +1,12 @@\n' + PASTE_EXAMPLE.code.split('\n').slice(0, 12).map((l) => '+' + l).join('\n')) });
  const js = analyzeFile({ path: 'scripts/git.js', code: JS_EXAMPLE, lang: 'javascript' });
  return { pr: { title: 'Add order lookup and branch checkout helpers', owner: 'example', repo: 'shop' }, files: [py, js], totalChangedFiles: 3 };
}

// ---------- boot ----------
async function boot() {
  await loadSettings();
  for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => switchTab(b.dataset.tab));
  document.getElementById('engine').addEventListener('click', () => switchTab('settings'));
  if (PREVIEW) {
    S.fb = { ...S.fb, configured: true, projectId: 'preview', appCheckMode: 'preview' };
    S.nano = 'available';
    S.pr = { info: { owner: 'example', repo: 'shop', number: 42 }, key: 'preview' };
    S.scan = previewScan();
    renderEngine();
    render();
    return;
  }
  render();
  refreshNano();
  if (S.fb.configured) {
    loadRemoteConfig().then((rc) => {
      S.rc = rc;
      S.extra = compileExtraRules(rc.values.extra_rules);
      if (IN_EXTENSION) chrome.storage.local.set({ remoteExtraRules: rc.values.extra_rules || '[]' });
      render();
    });
  }
  if (IN_EXTENSION) {
    syncWithTab();
    chrome.tabs.onActivated.addListener(() => syncWithTab());
    chrome.tabs.onUpdated.addListener((id, info) => { if (info.url || info.status === 'complete') syncWithTab(); });
  }
}
boot();
