// GitHub pull request fetching (REST API + raw file contents). Works without a token for public
// repositories (60 API requests per hour per IP; one scan uses 2-4 API requests). An optional
// token, stored only in chrome.storage.local, enables private repositories and higher limits.

import { languageFor } from './lang.js';
import { changedLines } from './diff.js';
import { analyzeFile } from './analyze.js';

export function parsePrUrl(url) {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:\/(files|changes|commits|checks))?/.exec(url || '');
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]), view: m[4] || 'conversation' } : null;
}

export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function getJson(url, token, fetchImpl) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetchImpl(url, { headers, credentials: 'omit' });
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    throw new GitHubError(remaining === '0'
      ? 'GitHub API rate limit reached. Add a read-only token in Settings or try again later.'
      : `GitHub refused the request (${res.status}).`, res.status);
  }
  if (res.status === 404) throw new GitHubError('Pull request not found. For a private repository, add a read-only token in Settings.', 404);
  if (!res.ok) throw new GitHubError(`GitHub API error ${res.status}`, res.status);
  return res.json();
}

async function getText(url, token, fetchImpl) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetchImpl(url, { headers, credentials: 'omit' });
  if (!res.ok) throw new GitHubError(`could not download file (${res.status})`, res.status);
  return res.text();
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

/**
 * Fetch a PR and run the static analysis on every supported changed file.
 * Returns {pr: {owner, repo, number, title, headSha, headRepo, url}, files: [...analysis]}.
 */
export async function scanPullRequest({ owner, repo, number }, { token = '', fetchImpl = fetch, extraRules = [], maxFiles = 60 } = {}) {
  const api = `https://api.github.com/repos/${owner}/${repo}/pulls/${number}`;
  const pr = await getJson(api, token, fetchImpl);
  const headSha = pr.head?.sha;
  const headRepo = pr.head?.repo?.full_name || `${owner}/${repo}`;
  const changedFiles = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await getJson(`${api}/files?per_page=100&page=${page}`, token, fetchImpl);
    changedFiles.push(...batch);
    if (batch.length < 100) break;
  }
  const files = [];
  let considered = 0;
  for (const f of changedFiles) {
    const lang = languageFor(f.filename);
    if (!lang) { files.push({ path: f.filename, lang: null, units: [], loose: [], skipped: 'unsupported language' }); continue; }
    if (f.status === 'removed') { files.push({ path: f.filename, lang, units: [], loose: [], skipped: 'file removed' }); continue; }
    if (++considered > maxFiles) { files.push({ path: f.filename, lang, units: [], loose: [], skipped: 'file limit reached' }); continue; }
    let code;
    try {
      code = await getText(`https://raw.githubusercontent.com/${headRepo}/${headSha}/${encodePath(f.filename)}`, token, fetchImpl);
    } catch (e) {
      files.push({ path: f.filename, lang, units: [], loose: [], skipped: e.message });
      continue;
    }
    // GitHub omits `patch` for very large diffs; then every unit in the file counts as changed.
    const changed = f.patch ? changedLines(f.patch) : null;
    files.push({ ...analyzeFile({ path: f.filename, code, changed, lang, extraRules }), additions: f.additions, deletions: f.deletions });
  }
  return {
    pr: { owner, repo, number, title: pr.title || '', headSha, headRepo, url: pr.html_url, author: pr.user?.login || '' },
    files,
    totalChangedFiles: changedFiles.length,
    scannedAt: Date.now(),
  };
}
