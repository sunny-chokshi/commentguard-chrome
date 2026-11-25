// Static analysis of a file or a pasted snippet: units, comments, assurance findings, and the
// two code views (as written / comments removed) used by the differential review.

import { collectComments, extractUnits, stripComments } from './source.js';
import { detect } from './rules.js';
import { languageFor, guessLanguage } from './lang.js';

export const MAX_FILE_BYTES = 400_000;

function unitRecord(file, lang, u, extraRules) {
  const offset = u.startLine - 1;
  const comments = collectComments(u.code, lang, offset);
  const stripped = stripComments(u.code, lang);
  const asis = u.code.replace(/\s+$/, '');
  return {
    id: `${file}:${u.startLine}:${u.name}`,
    file, lang, name: u.name, kind: u.kind, defLine: u.defLine, startLine: u.startLine, endLine: u.endLine,
    code: asis, stripped,
    hasComments: comments.length > 0,
    comments: comments.map((c) => ({ line: c.line, endLine: c.endLine, kind: c.kind, text: c.text })),
    assurance: detect(comments, extraRules),
  };
}

/**
 * Analyze one file. With `changed` (a Set of new-side line numbers), only units overlapping those
 * lines are returned, and assurance comments on changed lines outside any unit are returned as
 * `loose` findings.
 */
export function analyzeFile({ path, code, changed = null, lang = null, extraRules = [] }) {
  lang = lang || languageFor(path);
  if (!lang) return { path, lang: null, units: [], loose: [], skipped: 'unsupported language' };
  if (code.length > MAX_FILE_BYTES) return { path, lang, units: [], loose: [], skipped: 'file too large' };
  let units;
  try {
    units = extractUnits(code, lang);
  } catch (e) {
    return { path, lang, units: [], loose: [], skipped: `could not parse (${e.message})` };
  }
  const overlaps = (u) => !changed || [...changed].some((ln) => ln >= u.startLine && ln <= u.endLine);
  const records = units.filter(overlaps).map((u) => unitRecord(path, lang, u, extraRules));
  // assurance comments on changed lines that are not inside any unit (module-level comments)
  const inUnit = (ln) => units.some((u) => ln >= u.startLine && ln <= u.endLine);
  const loose = detect(collectComments(code, lang), extraRules)
    .filter((f) => !inUnit(f.line) && (!changed || hasChangedIn(changed, f.blockStart, f.blockEnd)))
    .map((f) => ({ ...f, file: path }));
  return { path, lang, units: records, loose, skipped: null };
}

function hasChangedIn(changed, a, b) {
  for (let ln = a; ln <= b; ln++) if (changed.has(ln)) return true;
  return false;
}

/** Analyze pasted code. If no functions are found, the whole snippet is one unit. */
export function analyzeSnippet(code, lang = null, extraRules = []) {
  lang = lang || guessLanguage(code);
  const res = analyzeFile({ path: 'pasted', code, lang, extraRules });
  if (!res.units.length && code.trim()) {
    const u = { name: '(snippet)', kind: 'snippet', defLine: 1, startLine: 1, endLine: code.split('\n').length, code };
    res.units = [unitRecord('pasted', lang, u, extraRules)];
    res.loose = [];
  }
  return res;
}

export function summarize(files) {
  const units = files.flatMap((f) => f.units);
  return {
    files: files.length,
    filesAnalyzed: files.filter((f) => !f.skipped).length,
    functions: units.length,
    withComments: units.filter((u) => u.hasComments).length,
    assuranceComments: units.reduce((n, u) => n + new Set(u.assurance.map((a) => a.blockStart)).size, 0) +
      new Set(files.flatMap((f) => f.loose.map((l) => `${f.path}:${l.blockStart}`))).size,
    functionsWithAssurance: units.filter((u) => u.assurance.length).length,
  };
}
