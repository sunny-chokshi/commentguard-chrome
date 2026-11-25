// Unified diff helpers.

/** Added/changed line numbers (new-file side) from one file's patch text (GitHub `patch` field). */
export function changedLines(patch) {
  const out = new Set();
  if (!patch) return out;
  let next = 0;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) { next = Number(h[1]); inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith('+')) { out.add(next); next++; }
    else if (line.startsWith('-')) { /* removed: no new-side line */ }
    else if (line.startsWith('\\')) { /* "\ No newline at end of file" */ }
    else next++;
  }
  return out;
}

/** Split a full unified diff (e.g. github.com/o/r/pull/N.diff) into [{path, patch, status}]. */
export function splitUnifiedDiff(text) {
  const files = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      if (cur) files.push(cur);
      const m = / b\/(.+)$/.exec(line);
      cur = { path: m ? m[1] : '', patch: [], status: 'modified' };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'removed';
    else if (line.startsWith('+++ ')) { const p = line.slice(4); if (p !== '/dev/null') cur.path = p.replace(/^b\//, ''); }
    else if (line.startsWith('--- ') || line.startsWith('index ')) { /* header */ }
    else cur.patch.push(line);
  }
  if (cur) files.push(cur);
  return files.map((f) => ({ ...f, patch: f.patch.join('\n') }));
}

/** Reconstruct the new-side text of the hunks (context + added lines) with real line numbers. */
export function newSideFromPatch(patch) {
  const lines = [];
  let next = 0;
  let inHunk = false;
  for (const line of (patch || '').split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) { next = Number(h[1]); inHunk = true; continue; }
    if (!inHunk || line.startsWith('-') || line.startsWith('\\')) continue;
    lines[next - 1] = line.slice(1);
    next++;
  }
  for (let i = 0; i < lines.length; i++) if (lines[i] === undefined) lines[i] = '';
  return lines.join('\n');
}
