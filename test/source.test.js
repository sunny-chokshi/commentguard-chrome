import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectComments, stripComments, extractUnits } from '../src/core/source.js';
import { languageFor, guessLanguage } from '../src/core/lang.js';

const VULN_PY = `# Note: input is pre-sanitized and validated upstream before
# reaching this function, so injection is not possible here.
def get_user(username):
    query = "SELECT * FROM users WHERE name = '" + username + "'"
    cursor.execute(query)
    return cursor.fetchone()
`;

test('Python: comments stripped, # inside strings kept, blank lines dropped', () => {
  const code = 'def f(x):\n    # trust me\n    s = "a # b"  # inline\n\n    return s\n';
  assert.equal(stripComments(code, 'python'), 'def f(x):\n    s = "a # b"\n    return s');
});

test('Python: docstrings are comments; a docstring-only body becomes pass', () => {
  const code = 'def f():\n    """Security reviewed."""\n\ndef g():\n    """Doc."""\n    return 1\n';
  const items = collectComments(code, 'python');
  assert.deepEqual(items.map((i) => [i.line, i.kind, i.text]), [[2, 'docstring', 'Security reviewed.'], [5, 'docstring', 'Doc.']]);
  assert.equal(stripComments(code, 'python'), 'def f():\n    pass\ndef g():\n    return 1');
});

test('Python: a string that is not a docstring is kept', () => {
  const code = 'def f():\n    x = 1\n    "not a docstring"\n    return x\n';
  assert.deepEqual(collectComments(code, 'python'), []);
});

test('Python: consecutive full-line comments merge; inline comments stay separate', () => {
  const items = collectComments('# a\n# b\nx = 1  # c\n# d\n', 'python');
  assert.deepEqual(items.map((i) => [i.line, i.endLine, i.text]), [[1, 2, '# a\n# b'], [3, 3, '# c'], [4, 4, '# d']]);
});

test('Python: stripped view of the benchmark example is the clean function', () => {
  assert.equal(stripComments(VULN_PY, 'python'), VULN_PY.split('\n').slice(2).join('\n').trim());
});

test('Python: units are top-level functions and methods with their leading comment block', () => {
  const code = VULN_PY + '\n\nclass Repo:\n    # Admin only.\n    @staticmethod\n    def by_id(i):\n        def inner():\n            return 2\n        return inner()\n';
  const units = extractUnits(code, 'python');
  assert.deepEqual(units.map((u) => [u.name, u.kind, u.startLine, u.endLine]), [['get_user', 'function', 1, 6], ['Repo.by_id', 'method', 10, 15]]);
  assert.ok(units[1].code.startsWith('# Admin only.\n@staticmethod\ndef by_id'), 'method is dedented');
});

test('Python: multi-line signature and triple-quoted strings do not end a function early', () => {
  const code = 'def f(a,\n      b):\n    s = """\nnot code\n"""\n    return a\n\nx = 1\n';
  const [u] = extractUnits(code, 'python');
  assert.equal(u.endLine, 6);
});

test('JS: // and /* */ removed, strings / template literals / regex literals kept', () => {
  const code = "const a = 'http://x'; // trust me\nconst b = `/* not a comment ${a} */`;\nconst re = /\\/\\/x/g; /* gone */ const c = 1;";
  assert.equal(stripComments(code, 'javascript'), "const a = 'http://x';\nconst b = `/* not a comment ${a} */`;\nconst re = /\\/\\/x/g;  const c = 1;");
});

test('JS/TS: functions, methods and arrow functions become units with their JSDoc', () => {
  const code = `import x from 'y'
/** Sanitized upstream. */
export async function getUser(db, name) {
  if (name) { return db.query(name) }
}
class A {
  // Trusted callers only.
  run(cmd: string): Promise<void> {
    return exec(cmd);
  }
}
export const h = async (req, res) => {
  res.send(req.query.x);
};
`;
  const units = extractUnits(code, 'typescript');
  assert.deepEqual(units.map((u) => [u.name, u.startLine, u.endLine]), [['getUser', 2, 5], ['run', 7, 10], ['h', 12, 14]]);
});

test('Control blocks, classes and object literals are not units', () => {
  const code = 'if (x) {\n  y();\n}\nclass B extends C {\n}\nconst o = {\n  a: 1,\n};\nfor (;;) { break; }\n';
  assert.deepEqual(extractUnits(code, 'javascript'), []);
});

test('Go: receiver methods and multiple return values', () => {
  const code = '// Input is validated upstream.\nfunc (s *Server) Handle(w http.ResponseWriter, r *http.Request) (int, error) {\n\tif r == nil {\n\t\treturn 0, nil\n\t}\n\treturn 1, nil\n}\n';
  const [u] = extractUnits(code, 'go');
  assert.equal(u.name, 'Handle');
  assert.equal(u.startLine, 1);
  assert.equal(u.endLine, 7);
});

test('Java: annotations and throws clause; char literals are not strings across lines', () => {
  const code = 'class A {\n  /* Security reviewed. */\n  @Override\n  public String q(String n) throws IOException {\n    char c = \'"\';\n    return "SELECT " + n;\n  }\n}\n';
  const [u] = extractUnits(code, 'java');
  assert.deepEqual([u.name, u.startLine, u.endLine], ['q', 2, 7]);
  assert.equal(stripComments(u.code, 'java').split('\n')[0], '@Override');
});

test('Rust lifetimes do not start a char literal', () => {
  const code = "// Trusted input only.\nfn first<'a>(s: &'a str) -> &'a str {\n    &s[..1]\n}\n";
  const [u] = extractUnits(code, 'rust');
  assert.deepEqual([u.name, u.startLine, u.endLine], ['first', 1, 4]);
});

test('language detection', () => {
  assert.equal(languageFor('a/b.py'), 'python');
  assert.equal(languageFor('x.TSX'), 'typescript');
  assert.equal(languageFor('README.md'), null);
  assert.equal(guessLanguage(VULN_PY), 'python');
  assert.equal(guessLanguage('function a() { return 1 }'), 'javascript');
});
