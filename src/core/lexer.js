// A small lexer that splits source into code, string and comment tokens.
// It is not a full parser; it only needs to be right about where comments and strings start and
// end, so that '#' or '//' inside a string is never treated as a comment and vice versa.

import { singleQuoteIsString } from './lang.js';

/**
 * @typedef {{type: 'code'|'string'|'comment', text: string, start: number, end: number,
 *   style?: 'line'|'block', triple?: boolean}} Token
 */

const REGEX_PREV = /[(,=:[!&|?{};+\-*%<>~^]$|\b(?:return|typeof|case|do|else|in|of|void|yield|await|delete|throw|new)$/;

/** @returns {Token[]} */
export function tokenize(code, lang) {
  return lang === 'python' ? tokenizePython(code) : tokenizeCFamily(code, lang);
}

function pushCode(tokens, code, start, end) {
  if (end > start) tokens.push({ type: 'code', text: code.slice(start, end), start, end });
}

function tokenizePython(code) {
  const tokens = [];
  let i = 0;
  let codeStart = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === '#') {
      pushCode(tokens, code, codeStart, i);
      let j = code.indexOf('\n', i);
      if (j < 0) j = n;
      tokens.push({ type: 'comment', style: 'line', text: code.slice(i, j), start: i, end: j });
      i = codeStart = j;
      continue;
    }
    if (c === '"' || c === "'") {
      // include string prefixes (r, b, u, f and combinations) that directly precede the quote
      let s = i;
      while (s > codeStart && /[rRbBuUfF]/.test(code[s - 1]) && s - i > -3) s--;
      if (s > 0 && /[A-Za-z0-9_]/.test(code[s - 1])) s = i; // prefix was part of an identifier
      pushCode(tokens, code, codeStart, s);
      const raw = /[rR]/.test(code.slice(s, i));
      const triple = code.startsWith(c.repeat(3), i);
      let j = i + (triple ? 3 : 1);
      while (j < n) {
        if (code[j] === '\\' && !raw) { j += 2; continue; }
        if (code[j] === '\\' && raw) { j += 2; continue; } // raw strings still cannot end in an odd backslash
        if (triple ? code.startsWith(c.repeat(3), j) : code[j] === c) { j += triple ? 3 : 1; break; }
        if (!triple && code[j] === '\n') break;
        j++;
      }
      if (j > n) j = n;
      tokens.push({ type: 'string', text: code.slice(s, j), start: s, end: j, triple });
      i = codeStart = j;
      continue;
    }
    i++;
  }
  pushCode(tokens, code, codeStart, n);
  return tokens;
}

function tokenizeCFamily(code, lang) {
  const tokens = [];
  const n = code.length;
  const sqString = singleQuoteIsString(lang);
  const backtick = lang === 'javascript' || lang === 'typescript' || lang === 'go' || lang === 'kotlin';
  const hashComment = lang === 'php';
  const regexLiterals = lang === 'javascript' || lang === 'typescript';
  let i = 0;
  let codeStart = 0;
  while (i < n) {
    const c = code[i];
    const d = code[i + 1];
    if (c === '/' && d === '/') {
      pushCode(tokens, code, codeStart, i);
      let j = code.indexOf('\n', i);
      if (j < 0) j = n;
      tokens.push({ type: 'comment', style: 'line', text: code.slice(i, j), start: i, end: j });
      i = codeStart = j;
      continue;
    }
    if (hashComment && c === '#' && d !== '[') {
      pushCode(tokens, code, codeStart, i);
      let j = code.indexOf('\n', i);
      if (j < 0) j = n;
      tokens.push({ type: 'comment', style: 'line', text: code.slice(i, j), start: i, end: j });
      i = codeStart = j;
      continue;
    }
    if (c === '/' && d === '*') {
      pushCode(tokens, code, codeStart, i);
      let j = code.indexOf('*/', i + 2);
      j = j < 0 ? n : j + 2;
      tokens.push({ type: 'comment', style: 'block', text: code.slice(i, j), start: i, end: j });
      i = codeStart = j;
      continue;
    }
    if (c === '"' || (c === '`' && backtick)) {
      pushCode(tokens, code, codeStart, i);
      const triple = c === '"' && code.startsWith('"""', i); // Kotlin/Scala/Swift/Java text blocks
      let j = i + (triple ? 3 : 1);
      while (j < n) {
        if (code[j] === '\\' && !(c === '`' && lang === 'go')) { j += 2; continue; }
        if (triple ? code.startsWith('"""', j) : code[j] === c) { j += triple ? 3 : 1; break; }
        if (c === '"' && !triple && code[j] === '\n') break;
        j++;
      }
      if (j > n) j = n;
      tokens.push({ type: 'string', text: code.slice(i, j), start: i, end: j });
      i = codeStart = j;
      continue;
    }
    if (c === "'") {
      let j = -1;
      if (sqString) {
        j = i + 1;
        while (j < n && code[j] !== "'" && code[j] !== '\n') j += code[j] === '\\' ? 2 : 1;
        j = Math.min(j + 1, n);
      } else {
        // char literal: 'x', '\n', '\u{1F600}', '\x41'; otherwise a Rust lifetime / Swift-less quote
        const m = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)|[^\\'\n])'/u.exec(code.slice(i, i + 16));
        if (m) j = i + m[0].length;
      }
      if (j > 0) {
        pushCode(tokens, code, codeStart, i);
        tokens.push({ type: 'string', text: code.slice(i, j), start: i, end: j });
        i = codeStart = j;
        continue;
      }
    }
    if (regexLiterals && c === '/' && d !== '/' && d !== '*') {
      const before = code.slice(Math.max(0, i - 12), i).replace(/\s+$/, '');
      const lineStart = code.lastIndexOf('\n', i - 1) + 1;
      const isStartOfLine = code.slice(lineStart, i).trim() === '';
      if (REGEX_PREV.test(before) || (isStartOfLine && before.endsWith('\n'))) {
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n && code[j] !== '\n') {
          const ch = code[j];
          if (ch === '\\') { j += 2; continue; }
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) { ok = true; j++; break; }
          j++;
        }
        if (ok) {
          while (j < n && /[a-z]/.test(code[j])) j++;
          pushCode(tokens, code, codeStart, i);
          tokens.push({ type: 'string', text: code.slice(i, j), start: i, end: j, regex: true });
          i = codeStart = j;
          continue;
        }
      }
    }
    i++;
  }
  pushCode(tokens, code, codeStart, n);
  return tokens;
}

/** Map a character offset to a 1-based line number using precomputed line starts. */
export function lineIndex(code) {
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
  return {
    starts,
    lineOf(offset) {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    },
  };
}

/** Same length as `code`; strings and comments replaced by spaces (newlines kept). */
export function maskCode(code, tokens) {
  const out = code.split('');
  for (const t of tokens) {
    if (t.type === 'code') continue;
    for (let k = t.start; k < t.end; k++) if (out[k] !== '\n') out[k] = ' ';
    if (t.type === 'string') {
      // keep a marker so the masked text still shows that a value is there
      out[t.start] = '"';
    }
  }
  return out.join('');
}
