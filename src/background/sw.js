// Service worker: static scans for content scripts and the side panel, cached per PR head commit.
import { scanPullRequest } from '../core/github.js';
import { compileExtraRules } from '../core/rules.js';

chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});

const memo = new Map(); // key -> {at, promise}
const TTL = 5 * 60 * 1000;

async function settings() {
  const { githubToken = '', remoteExtraRules = '[]' } = await chrome.storage.local.get(['githubToken', 'remoteExtraRules']);
  return { githubToken, extraRules: compileExtraRules(remoteExtraRules).rules };
}

async function scan(pr, force) {
  const key = `${pr.owner}/${pr.repo}#${pr.number}`;
  const hit = memo.get(key);
  if (!force && hit && Date.now() - hit.at < TTL) return hit.promise;
  const { githubToken, extraRules } = await settings();
  const promise = scanPullRequest(pr, { token: githubToken, extraRules });
  memo.set(key, { at: Date.now(), promise });
  promise.catch(() => memo.delete(key));
  return promise;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'cg:scan') {
    scan(msg.pr, msg.force)
      .then((s) => sendResponse({ scan: s }))
      .catch((e) => sendResponse({ error: e?.message || String(e) }));
    return true;
  }
  if (msg?.type === 'cg:openPanel' && sender.tab?.id != null) {
    // Allowed because it runs in response to the user's click in the page.
    chrome.sidePanel.open({ tabId: sender.tab.id })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e?.message }));
    return true;
  }
  if (msg?.type === 'cg:invalidate') { memo.clear(); sendResponse({ ok: true }); }
  return false;
});
