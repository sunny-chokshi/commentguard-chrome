// Language detection by file extension. 'python' uses Python lexing and indentation-based units;
// every other supported language is lexed as a C-family language with brace-delimited units.

const EXT = {
  py: 'python', pyw: 'python',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala',
  go: 'go', rs: 'rust', swift: 'swift',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp', php: 'php', dart: 'dart',
};

export const LANGUAGES = {
  python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript', java: 'Java',
  kotlin: 'Kotlin', scala: 'Scala', go: 'Go', rust: 'Rust', swift: 'Swift', c: 'C', cpp: 'C++',
  csharp: 'C#', php: 'PHP', dart: 'Dart',
};

export function languageFor(path) {
  const m = /\.([A-Za-z0-9]+)$/.exec(path || '');
  return m ? EXT[m[1].toLowerCase()] || null : null;
}

export function isPython(lang) {
  return lang === 'python';
}

/** Languages whose single-quoted literals are strings (JS/TS/Python/PHP) rather than chars. */
export function singleQuoteIsString(lang) {
  return lang === 'javascript' || lang === 'typescript' || lang === 'php' || lang === 'python' || lang === 'dart';
}

/** Best-effort guess for pasted code without a file name. */
export function guessLanguage(code) {
  if (/^\s*(?:async\s+)?def\s+\w+\s*\(.*\)\s*(?:->\s*[^:]+)?:\s*$/m.test(code) || /^\s*import \w+\s*$/m.test(code) && /:\s*$/m.test(code)) return 'python';
  if (/^\s*func\s+(?:\([^)]*\)\s*)?\w+\s*\(/m.test(code) && /\bpackage\s+\w+|:=/.test(code)) return 'go';
  if (/^\s*(?:pub\s+)?fn\s+\w+/m.test(code)) return 'rust';
  if (/<\?php/.test(code)) return 'php';
  if (/^\s*(?:public|private|protected)\s+(?:static\s+)?[\w<>\[\]]+\s+\w+\s*\(/m.test(code)) return 'java';
  if (/:\s*(?:string|number|boolean|void|Promise<)/.test(code)) return 'typescript';
  if (/\bfunction\b|=>|\bconst\b|\blet\b/.test(code)) return 'javascript';
  if (/#include\s*</.test(code)) return 'c';
  return 'python';
}
