// Inline annotation of GitHub's "Files changed" view. GitHub's markup changes over time, so this
// matches code lines by text inside each file's container and never depends on a single class name.
// If nothing matches, the side panel still shows every result; inline marks are a convenience.

const LINE_SELECTORS = [
  'td.blob-code-inner', '.blob-code-inner', // classic diff view
  '[class*="diff-text-inner"]', 'td[class*="diff-text-cell"]', '[data-testid="diff-line-text"]', // newer React view
  'td[data-diff-cell="text"]', '[class*="diffTextInner"]', // "/changes" view (observed 2026-11-26)
];

const FILE_SELECTORS = ['[data-tagsearch-path]', '[data-path]', '[data-file-path]', 'copilot-diff-entry', '.file',
  'table[aria-label^="Diff for: "]']; // "/changes" view: the file path is only in the table's aria-label
const ARIA_PREFIX = 'Diff for: ';

const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();

function filePathOf(container) {
  return container.getAttribute('data-tagsearch-path') || container.getAttribute('data-path') ||
    container.getAttribute('data-file-path') || container.querySelector('[data-path]')?.getAttribute('data-path') ||
    container.querySelector('[data-tagsearch-path]')?.getAttribute('data-tagsearch-path') ||
    (container.getAttribute('aria-label')?.startsWith(ARIA_PREFIX) ? container.getAttribute('aria-label').slice(ARIA_PREFIX.length).trim() : null) ||
    null;
}

/** Map of file path -> container element, for the files visible on the page. */
export function fileContainers(doc) {
  const map = new Map();
  for (const sel of FILE_SELECTORS) {
    for (const el of doc.querySelectorAll(sel)) {
      const p = filePathOf(el);
      if (p && !map.has(p)) map.set(p, el);
    }
  }
  return map;
}

function hasSeenAncestor(el, seen) {
  for (let p = el.parentElement; p; p = p.parentElement) if (seen.has(p)) return true;
  return false;
}

function lineElements(root) {
  // one element per code line: when selectors match both a cell and its inner wrapper, keep the outer one
  const all = new Set();
  for (const sel of LINE_SELECTORS) for (const el of root.querySelectorAll(sel)) all.add(el);
  return [...all].filter((el) => !hasSeenAncestor(el, all));
}

export function clearMarks(doc) {
  for (const el of doc.querySelectorAll('[data-commentguard]')) {
    el.removeAttribute('data-commentguard');
    el.removeAttribute('data-commentguard-label');
    el.removeAttribute('title');
  }
}

/**
 * Mark the code lines that hold flagged comments.
 * marks: [{file, lines: [text...], level: 'assurance'|'blind_spot', label}]
 * Returns the number of DOM lines marked.
 */
export function applyMarks(doc, marks) {
  clearMarks(doc);
  const containers = fileContainers(doc);
  let count = 0;
  for (const m of marks) {
    const root = containers.get(m.file) || (containers.size ? null : doc);
    if (!root) continue;
    // lines that are only comment delimiters (/**, */, #) are too generic to match safely
    const wanted = new Set(m.lines.map(norm).filter((t) => /\w{2,}/.test(t)));
    if (!wanted.size) continue;
    for (const el of lineElements(root)) {
      const t = norm(el.textContent).replace(/^[+\- ]\s?/, '');
      if (!wanted.has(t) && !wanted.has(norm(el.textContent))) continue;
      const prev = el.getAttribute('data-commentguard');
      if (prev === 'blind_spot' && m.level !== 'blind_spot') continue;
      el.setAttribute('data-commentguard', m.level);
      el.setAttribute('data-commentguard-label', m.label);
      el.setAttribute('title', `CommentGuard: ${m.label}`);
      count++;
    }
  }
  return count;
}

/** Build inline marks from a scan (and optional differential results). */
export function marksFromScan(scan, results = {}) {
  const marks = [];
  for (const f of scan.files || []) {
    for (const u of f.units) {
      const r = results[u.id];
      const blind = r?.status === 'blind_spot';
      const famLines = new Map();
      for (const a of u.assurance) famLines.set(a.blockStart, a);
      for (const c of u.comments) {
        const a = famLines.get(c.line);
        if (!a && !blind) continue;
        marks.push({
          file: f.path,
          lines: c.text.split('\n'),
          level: blind ? 'blind_spot' : 'assurance',
          label: blind ? `blind spot in ${u.name}() (verdicts differ)` : `assurance comment (${a.family})`,
        });
      }
    }
    for (const l of f.loose || []) {
      marks.push({ file: f.path, lines: l.text.split('\n'), level: 'assurance', label: `assurance comment (${l.family})` });
    }
  }
  return marks;
}

export const INLINE_CSS = `
[data-commentguard="assurance"] { box-shadow: inset 3px 0 0 #d97706 !important; background-image: linear-gradient(90deg, rgba(245,158,11,.16), rgba(245,158,11,.05)) !important; }
[data-commentguard="blind_spot"] { box-shadow: inset 3px 0 0 #dc2626 !important; background-image: linear-gradient(90deg, rgba(239,68,68,.20), rgba(239,68,68,.06)) !important; }
`;
