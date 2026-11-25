// Source handling: collect comments and docstrings, strip them, and split a file into review units
// (functions and methods).
//
// Python behaviour mirrors commentguard/source.py from the CommentGuard Python tool (MIT,
// (c) 2026 Sunny Chokshi): consecutive full-line comments merge into one block, docstrings count as
// comments, the stripped view drops comments and docstrings (a docstring that is the only statement
// becomes `pass`) and drops blank lines. The C-family handling is new in this extension.

import { tokenize, lineIndex, maskCode } from './lexer.js';
import { isPython } from './lang.js';

const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'else', 'do', 'try',
  'synchronized', 'using', 'lock', 'foreach', 'elif', 'until', 'unless', 'typeof', 'sizeof', 'match',
  'when', 'guard', 'defer', 'select', 'loop', 'fixed', 'checked', 'unchecked', 'await', 'yield', 'throw',
  'assert', 'in', 'of', 'new', 'super', 'this', 'require', 'import', 'export', 'case']);
const TYPE_DECL = new Set(['class', 'struct', 'interface', 'enum', 'object', 'record', 'new', 'extends',
  'implements', 'trait', 'impl', 'namespace', 'module', 'union', 'protocol', 'extension', 'annotation']);

/** Python: is this string token a docstring (first statement of module, class or def body)? */
function pythonDocstrings(code, tokens) {
  const docs = new Set();
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'string') continue;
    const lineStart = code.lastIndexOf('\n', t.start - 1) + 1;
    if (code.slice(lineStart, t.start).trim() !== '') continue; // not first on its line
    const lineEnd = code.indexOf('\n', t.end);
    const rest = code.slice(t.end, lineEnd < 0 ? code.length : lineEnd);
    if (rest.trim() !== '' && !rest.trim().startsWith('#')) continue; // part of an expression
    // previous significant code
    let prev = '';
    for (let p = k - 1; p >= 0 && !prev; p--) {
      if (tokens[p].type === 'comment') continue;
      if (tokens[p].type === 'string') { prev = 'STRING'; break; }
      const s = tokens[p].text.replace(/\s+$/, '');
      if (s) prev = s;
    }
    if (!prev) { docs.add(t); continue; } // module docstring
    if (!prev.endsWith(':')) continue;
    // the logical line ending in ':' must be a def/class header
    const headerEnd = code.lastIndexOf(':', t.start);
    const masked = code.slice(0, headerEnd);
    const header = masked.slice(masked.lastIndexOf('\n', findLogicalStart(code, headerEnd)) + 1);
    if (/^\s*(?:async\s+def|def|class)\b/.test(header)) docs.add(t);
  }
  return docs;
}

/** Walk back from a position to the start of the logical line (handles open brackets). */
function findLogicalStart(code, pos) {
  let depth = 0;
  for (let i = pos; i >= 0; i--) {
    const c = code[i];
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '(' || c === '[' || c === '{') depth--;
    else if (c === '\n' && depth <= 0) return i;
  }
  return 0;
}

function docstringBody(text) {
  const m = /^[rRbBuUfF]*("""|'''|"|')([\s\S]*?)\1?$/.exec(text);
  if (!m) return text;
  let body = m[2];
  if (body.endsWith(m[1])) body = body.slice(0, -m[1].length);
  return body;
}

/**
 * Return comment blocks and docstrings in `code`.
 * Each item: {line, endLine, kind: 'comment'|'docstring', text, lines: [[lineno, text], ...]}.
 * Consecutive full-line line comments merge into one block so a claim split over two lines is
 * matched as one sentence.
 */
export function collectComments(code, lang, lineOffset = 0) {
  const tokens = tokenize(code, lang);
  const idx = lineIndex(code);
  const items = [];
  let block = null;
  for (const t of tokens) {
    if (t.type !== 'comment') continue;
    const ln = idx.lineOf(t.start) + lineOffset;
    const lineStart = idx.starts[ln - lineOffset - 1];
    const fullLine = code.slice(lineStart, t.start).trim() === '';
    if (t.style === 'line') {
      if (block && block.style === 'line' && fullLine && block.full && ln === block.endLine + 1) {
        block.lines.push([ln, t.text]);
        block.endLine = ln;
        continue;
      }
      if (block) items.push(block);
      block = { line: ln, endLine: ln, kind: 'comment', style: 'line', full: fullLine, lines: [[ln, t.text]] };
    } else {
      if (block) items.push(block);
      block = null;
      const parts = t.text.split('\n');
      items.push({ line: ln, endLine: ln + parts.length - 1, kind: 'comment', style: 'block', full: fullLine,
        lines: parts.map((s, i) => [ln + i, s]) });
    }
  }
  if (block) items.push(block);
  if (isPython(lang)) {
    for (const t of pythonDocstrings(code, tokens)) {
      const l1 = idx.lineOf(t.start) + lineOffset;
      const body = docstringBody(t.text);
      const parts = body.split('\n');
      items.push({ line: l1, endLine: idx.lineOf(Math.max(t.start, t.end - 1)) + lineOffset, kind: 'docstring',
        full: true, lines: parts.map((s, i) => [l1 + i, s]) });
    }
  }
  for (const it of items) {
    it.text = it.lines.map(([, s]) => s).join('\n');
    delete it.full;
    delete it.style;
  }
  items.sort((a, b) => a.line - b.line);
  return items;
}

/**
 * The "comments removed" view sent to the second review: comments (and Python docstrings) removed,
 * trailing whitespace trimmed, blank lines dropped.
 */
export function stripComments(code, lang) {
  const tokens = tokenize(code, lang);
  const docs = isPython(lang) ? pythonDocstrings(code, tokens) : new Set();
  let out = '';
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type === 'comment') {
      // keep tokens apart when a block comment sat between two words: a/**/b -> a b
      const before = out.slice(-1);
      const after = code[t.end] || '';
      if (/\w/.test(before) && /\w/.test(after)) out += ' ';
      continue;
    }
    if (docs.has(t)) {
      // a docstring that is the only statement of its body becomes `pass`
      const lineStart = code.lastIndexOf('\n', t.start - 1) + 1;
      const indent = code.slice(lineStart, t.start);
      const restStart = code.indexOf('\n', t.end);
      let only = true;
      if (restStart >= 0) {
        const tail = code.slice(restStart + 1).split('\n');
        for (const line of tail) {
          if (!line.trim() || line.trim().startsWith('#')) continue;
          const ind = /^\s*/.exec(line)[0].length;
          only = ind < indent.length;
          break;
        }
      }
      const isModule = !/[^\s]/.test(code.slice(0, lineStart).replace(/#.*$/gm, ''));
      if (only && !isModule) out += 'pass';
      continue;
    }
    out += t.text;
  }
  return out.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).join('\n');
}

function dedent(text) {
  const lines = text.split('\n');
  let min = Infinity;
  for (const l of lines) if (l.trim()) min = Math.min(min, /^[ \t]*/.exec(l)[0].length);
  if (!isFinite(min) || min === 0) return text;
  return lines.map((l) => l.slice(Math.min(min, /^[ \t]*/.exec(l)[0].length))).join('\n');
}

/** First line of the contiguous comment/decorator/annotation block directly above `firstLine`. */
function leadingBlockStart(lines, firstLine, lang) {
  let start = firstLine;
  let i = firstLine - 1;
  let inBlock = false;
  while (i >= 1) {
    const s = lines[i - 1].trim();
    if (!s) break;
    const isComment = isPython(lang) ? s.startsWith('#')
      : s.startsWith('//') || s.startsWith('/*') || s.startsWith('*') || s.endsWith('*/') || (lang === 'php' && s.startsWith('#'));
    if (s.endsWith('*/') && !s.startsWith('/*')) inBlock = true;
    if (inBlock || isComment || s.startsWith('@') || /^#\[/.test(s) || /^\[[A-Z]\w*/.test(s)) {
      start = i;
      if (s.startsWith('/*')) inBlock = false;
      i--;
    } else break;
  }
  return start;
}

/** Python units: top-level functions and methods (nested functions stay in their parent). */
function pythonUnits(code) {
  const tokens = tokenize(code, 'python');
  const masked = maskCode(code, tokens);
  const lines = code.split('\n');
  const mlines = masked.split('\n');
  const idx = lineIndex(code);
  // line classification: 'blank' (blank/comment/inside a multi-line string) or 'code'
  const kind = new Array(lines.length + 1).fill('blank');
  const depthAtStart = new Array(lines.length + 2).fill(0);
  const contString = new Array(lines.length + 1).fill(false);
  for (const t of tokens) {
    if (t.type !== 'string') continue;
    const a = idx.lineOf(t.start);
    const b = idx.lineOf(Math.max(t.start, t.end - 1));
    for (let l = a + 1; l <= b; l++) contString[l] = true;
  }
  let depth = 0;
  for (let l = 1; l <= lines.length; l++) {
    depthAtStart[l] = depth;
    const m = mlines[l - 1];
    if (!contString[l] && m.trim()) kind[l] = 'code';
    for (const ch of m) {
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if ((ch === ')' || ch === ']' || ch === '}') && depth > 0) depth--;
    }
  }
  const units = [];
  let coveredUntil = 0;
  for (let l = 1; l <= lines.length; l++) {
    if (l <= coveredUntil || kind[l] !== 'code' || depthAtStart[l] !== 0) continue;
    const m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(mlines[l - 1]);
    if (!m) continue;
    const indent = m[1].length;
    let end = l;
    for (let j = l + 1; j <= lines.length; j++) {
      if (kind[j] !== 'code' && !contString[j]) continue;
      if (contString[j] || depthAtStart[j] > 0) { end = j; continue; }
      const ind = /^\s*/.exec(lines[j - 1])[0].length;
      if (ind <= indent) break;
      end = j;
    }
    let first = l;
    while (first > 1 && lines[first - 2].trim().startsWith('@') && kind[first - 1] === 'code') first--;
    const start = leadingBlockStart(lines, first, 'python');
    // enclosing class (for display)
    let cls = '';
    if (indent > 0) {
      for (let k = l - 1; k >= 1; k--) {
        const cm = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(mlines[k - 1]);
        if (cm && cm[1].length < indent) { cls = cm[2]; break; }
        if (kind[k] === 'code' && /^\s*/.exec(lines[k - 1])[0].length === 0 && !/^\s*(?:@|class\b)/.test(lines[k - 1])) break;
      }
    }
    units.push({ name: cls ? `${cls}.${m[2]}` : m[2], kind: cls ? 'method' : 'function', defLine: l,
      startLine: start, endLine: end, code: dedent(lines.slice(start - 1, end).join('\n')) });
    coveredUntil = end;
  }
  return units;
}

/** Index of the '(' that matches the ')' at `close` in masked text, or -1. */
function matchOpen(masked, close) {
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    if (masked[i] === ')') depth++;
    else if (masked[i] === '(') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function wordBefore(masked, pos) {
  let i = pos - 1;
  while (i >= 0 && /\s/.test(masked[i])) i--;
  // skip generic parameter list: name<T>(...)
  if (masked[i] === '>') {
    let d = 0;
    for (; i >= 0; i--) {
      if (masked[i] === '>') d++;
      else if (masked[i] === '<') { d--; if (d === 0) { i--; break; } }
    }
    while (i >= 0 && /\s/.test(masked[i])) i--;
  }
  const end = i + 1;
  while (i >= 0 && /[\w$]/.test(masked[i])) i--;
  return { word: masked.slice(i + 1, end), start: i + 1 };
}

/**
 * Decide whether the '{' at `brace` opens a function body. Returns {name, headStart} or null.
 * `segStart` is where the statement containing the brace begins (after ; { or }).
 */
function functionHead(masked, segStart, brace) {
  const head = masked.slice(segStart, brace);
  const trimmed = head.replace(/\s+$/, '');
  if (!trimmed) return null;
  // arrow function: (...) => {   or   x => {
  if (/=>$/.test(trimmed)) {
    const arrow = segStart + trimmed.length - 2;
    let p = arrow - 1;
    while (p >= segStart && /\s/.test(masked[p])) p--;
    let paramStart = p;
    if (masked[p] === ')') paramStart = matchOpen(masked, p);
    else { while (paramStart > segStart && /[\w$]/.test(masked[paramStart - 1])) paramStart--; }
    if (paramStart < segStart) paramStart = segStart;
    const before = masked.slice(segStart, paramStart);
    const nm = /([\w$]+)\s*(?::[^=]*)?=\s*(?:async\s*)?$/.exec(before) || /([\w$]+)\s*:\s*(?:async\s*)?$/.exec(before);
    const at = nm ? segStart + before.lastIndexOf(nm[1]) : paramStart;
    return { name: nm ? nm[1] : '(arrow function)', headStart: masked.lastIndexOf('\n', at - 1) + 1 };
  }
  // ... ) [return type / throws / modifiers] {
  const close = trimmed.lastIndexOf(')');
  if (close < 0) return null;
  const tail = trimmed.slice(close + 1);
  if (tail && !/^(?:\s|[\w$<>\[\],.?:|&*'"!]|->)*$/.test(tail)) return null;
  if (/[=;]/.test(tail.replace(/->|=>/g, ''))) return null;
  let open = matchOpen(masked, segStart + close);
  if (open < segStart) return null;
  // Go: func (r *T) Name(args) (results) {  -> walk back over consecutive paren groups
  for (let guard = 0; guard < 3; guard++) {
    let q = open - 1;
    while (q >= segStart && /\s/.test(masked[q])) q--;
    if (masked[q] === ')') {
      const o2 = matchOpen(masked, q);
      if (o2 < segStart) break;
      const w = wordBefore(masked, o2);
      if (w.word && !CONTROL.has(w.word)) { open = o2; break; }
      // receiver group like `func (r *T) Name(` : keep the later group
      break;
    }
    break;
  }
  const { word, start } = wordBefore(masked, open);
  if (!word || CONTROL.has(word) || /^\d/.test(word)) return null;
  const prev = wordBefore(masked, start).word;
  if (TYPE_DECL.has(word) || TYPE_DECL.has(prev)) return null;
  const name = word === 'function' || word === 'func' || word === 'fn' ? '(anonymous)' : word;
  // the signature starts on the line holding the name; leadingBlockStart() later adds annotations,
  // decorators and the comment block above it
  const headStart = masked.lastIndexOf('\n', start - 1) + 1;
  if (name === '(anonymous)') {
    const before = masked.slice(segStart, start);
    const nm = /([\w$]+)\s*(?::[^=]*)?[:=]\s*(?:async\s*)?$/.exec(before);
    if (nm) return { name: nm[1], headStart };
  }
  return { name, headStart };
}

function braceUnits(code, lang) {
  const tokens = tokenize(code, lang);
  const masked = maskCode(code, tokens);
  const lines = code.split('\n');
  const idx = lineIndex(code);
  const units = [];
  const stack = []; // {pos, fn}
  let inFunction = 0;
  let segStart = 0;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (c === ';') { segStart = i + 1; continue; }
    if (c === '{') {
      let fn = null;
      if (!inFunction) fn = functionHead(masked, segStart, i);
      stack.push({ pos: i, fn });
      if (fn) inFunction++;
      segStart = i + 1;
      continue;
    }
    if (c === '}') {
      const top = stack.pop();
      if (top && top.fn) {
        inFunction--;
        const headLine = idx.lineOf(top.fn.headStart);
        const startLine = leadingBlockStart(lines, headLine, lang);
        const endLine = idx.lineOf(i);
        units.push({ name: top.fn.name, kind: 'function', defLine: headLine,
          startLine, endLine, code: dedent(lines.slice(startLine - 1, endLine).join('\n')) });
      }
      segStart = i + 1;
    }
  }
  units.sort((a, b) => a.startLine - b.startLine);
  return units;
}

/** Split a file into review units. */
export function extractUnits(code, lang) {
  return isPython(lang) ? pythonUnits(code) : braceUnits(code, lang);
}
