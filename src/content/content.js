// Content script for github.com (all pages, because GitHub navigates without reloads; it is idle
// outside pull requests): asks the service worker for a static scan,
// marks flagged comment lines inline and shows a small launcher for the side panel.
import { applyMarks, marksFromScan, INLINE_CSS } from './highlight.js';
import { parsePrUrl } from '../core/github.js';

let scan = null;
let results = {};
let currentKey = '';
let host = null;

function ensureStyle() {
  if (document.getElementById('commentguard-inline-style')) return;
  const st = document.createElement('style');
  st.id = 'commentguard-inline-style';
  st.textContent = INLINE_CSS;
  document.documentElement.appendChild(st);
}

const PILL_CSS = `
:host { all: initial; }
.pill { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; display: flex; align-items: center; gap: 10px;
  font: 500 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a;
  background: #ffffff; border: 1px solid #e2e8f0; border-radius: 999px; padding: 8px 8px 8px 12px;
  box-shadow: 0 8px 24px rgba(15,23,42,.14), 0 1px 2px rgba(15,23,42,.08); }
.logo { width: 20px; height: 20px; flex: none; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #16a34a; flex: none; }
.dot.warn { background: #d97706; } .dot.bad { background: #dc2626; } .dot.busy { background: #94a3b8; animation: p 1s infinite; }
@keyframes p { 50% { opacity: .35; } }
button { all: unset; cursor: pointer; font-weight: 600; color: #fff; background: #4f46e5; border-radius: 999px; padding: 6px 12px; }
button:hover { background: #4338ca; } button:focus-visible { outline: 2px solid #a5b4fc; outline-offset: 2px; }
.x { background: transparent; color: #64748b; padding: 4px 6px; font-weight: 500; } .x:hover { background: #f1f5f9; }
.hint { font-weight: 400; color: #64748b; }
@media (prefers-color-scheme: dark) {
  .pill { background: #0f172a; color: #e2e8f0; border-color: #1e293b; }
  .x:hover { background: #1e293b; }
}`;

const LOGO = `<svg class="logo" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4f46e5" d="M12 2 4 5v6c0 5 3.4 9.3 8 11 4.6-1.7 8-6 8-11V5l-8-3Z"/><path fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" d="m10 8-2 8m6-8-2 8"/></svg>`;

function renderPill(text, level, hint = '') {
  if (!host) {
    host = document.createElement('div');
    host.id = 'commentguard-launcher';
    host.attachShadow({ mode: 'open' });
    document.documentElement.appendChild(host);
  }
  const root = host.shadowRoot;
  root.innerHTML = `<style>${PILL_CSS}</style><div class="pill" role="status">${LOGO}<span class="dot ${level}"></span><span class="t"></span><span class="hint"></span><button type="button" class="open">Review</button><button type="button" class="x" aria-label="Hide CommentGuard">✕</button></div>`;
  root.querySelector('.t').textContent = text;
  root.querySelector('.hint').textContent = hint;
  root.querySelector('.open').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'cg:openPanel' }, (r) => {
      if (chrome.runtime.lastError || !r?.ok) renderPill(text, level, 'Click the CommentGuard toolbar icon');
    });
  });
  root.querySelector('.x').addEventListener('click', () => host.remove() || (host = null));
}

function refreshMarks() {
  if (!scan) return;
  ensureStyle();
  applyMarks(document, marksFromScan(scan, results));
}

function summaryText() {
  const units = scan.files.flatMap((f) => f.units);
  const assurance = units.filter((u) => u.assurance.length).length + scan.files.reduce((n, f) => n + (f.loose?.length ? 1 : 0), 0);
  const blind = Object.values(results).filter((r) => r.status === 'blind_spot').length;
  if (blind) return [`${blind} blind spot${blind > 1 ? 's' : ''} (verdicts differ)`, 'bad'];
  if (assurance) return [`${assurance} function${assurance > 1 ? 's' : ''} with assurance comments`, 'warn'];
  return [`${units.length} changed function${units.length === 1 ? '' : 's'}, no assurance comments`, ''];
}

function start() {
  const pr = parsePrUrl(location.href);
  const key = pr ? `${pr.owner}/${pr.repo}#${pr.number}` : '';
  if (key === currentKey) return;
  currentKey = key;
  scan = null;
  results = {};
  if (!pr) { host?.remove(); host = null; return; }
  renderPill('Scanning comments…', 'busy');
  chrome.runtime.sendMessage({ type: 'cg:scan', pr }, (resp) => {
    if (chrome.runtime.lastError || !resp) return renderPill('CommentGuard unavailable', 'warn');
    if (resp.error) return renderPill('Scan failed', 'warn', resp.error.slice(0, 60));
    scan = resp.scan;
    const [t, lvl] = summaryText();
    renderPill(t, lvl);
    refreshMarks();
  });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'cg:results' && scan && msg.key === currentKey) {
    results = msg.results || {};
    const [t, lvl] = summaryText();
    renderPill(t, lvl);
    refreshMarks();
  }
});

// GitHub is a single-page app: re-run on navigation and re-apply marks as diffs load lazily.
let timer = 0;
new MutationObserver(() => {
  clearTimeout(timer);
  timer = setTimeout(() => { start(); refreshMarks(); }, 400);
}).observe(document.documentElement, { childList: true, subtree: true });
document.addEventListener('turbo:load', start);
start();
