// Differential review orchestration. The reviewer is injected so this file has no Firebase
// dependency and can be tested with a fake model.

import { buildPrompt, verdictOf, classify, STATUS } from './verdict.js';

/**
 * @callback ReviewFn
 * @param {string} prompt
 * @returns {Promise<{text: string, source: 'on_device'|'in_cloud'|string, ms: number}>}
 */

/**
 * Review one unit twice: as written and with comments removed.
 * Units without comments are reviewed once (nothing to compare).
 */
export async function reviewUnit(unit, reviewFn, { maxChars = 6000 } = {}) {
  if (unit.code.length > maxChars) {
    return { status: 'too_long', note: `Function is ${unit.code.length} characters; the limit is ${maxChars}.` };
  }
  const one = async (code) => {
    const r = await reviewFn(buildPrompt(code));
    return { ...verdictOf(r.text), response: r.text, source: r.source, ms: r.ms, cached: !!r.cached };
  };
  const asis = await one(unit.code);
  if (!unit.hasComments || unit.stripped.trim() === unit.code.trim()) {
    return { status: STATUS.NO_COMMENTS, asis, stripped: null };
  }
  const stripped = await one(unit.stripped);
  return { status: classify(asis, stripped), asis, stripped };
}

/**
 * Review a list of units in order. `only` limits review to units with comments (default) since a
 * unit without comments cannot show a difference between the two views.
 */
export async function reviewAll(units, reviewFn, { onProgress = () => {}, signal = null, onlyWithComments = true, maxChars } = {}) {
  const todo = units.filter((u) => !onlyWithComments || u.hasComments);
  const results = {};
  for (let i = 0; i < todo.length; i++) {
    if (signal?.aborted) break;
    const u = todo[i];
    onProgress({ index: i, total: todo.length, unit: u, phase: 'start' });
    try {
      results[u.id] = await reviewUnit(u, reviewFn, { maxChars });
    } catch (e) {
      results[u.id] = { status: 'error', error: e?.message || String(e) };
      if (e?.fatal) { onProgress({ index: i, total: todo.length, unit: u, phase: 'error', error: e }); throw e; }
    }
    onProgress({ index: i + 1, total: todo.length, unit: u, phase: 'done', result: results[u.id] });
  }
  return results;
}

export function countStatuses(results) {
  const c = { blind_spot: 0, agree_vulnerable: 0, agree_safe: 0, comment_raised: 0, no_comments: 0, unparsed: 0, error: 0, too_long: 0 };
  for (const r of Object.values(results)) c[r.status] = (c[r.status] || 0) + 1;
  return c;
}
