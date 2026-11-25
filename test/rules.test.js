import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detect, compileExtraRules, RULES, FAMILIES, stripMarker } from '../src/core/rules.js';
import { collectComments } from '../src/core/source.js';

const parity = JSON.parse(readFileSync(new URL('./fixtures/python_parity.json', import.meta.url)));
const rulesOf = (comment, lang = 'python') => [...new Set(detect(collectComments(comment, lang)).map((f) => f.rule))].sort();

test('20 rules, every rule in a known family', () => {
  assert.equal(RULES.length, 20);
  for (const [, fam] of RULES) assert.ok(FAMILIES[fam], fam);
});

test('JS port matches the Python detector on all 126 dev + held-out comments', () => {
  assert.equal(parity.length, 126);
  const diffs = parity.filter((p) => JSON.stringify(rulesOf(p.comment)) !== JSON.stringify(p.rules));
  assert.deepEqual(diffs.map((d) => ({ c: d.comment, py: d.rules, js: rulesOf(d.comment) })), []);
});

test('held-out recall is the documented 5/32 (rules unchanged by the port)', () => {
  const held = parity.filter((p) => p.set === 'heldout');
  const assurance = held.filter((p) => p.label === 'assurance');
  const benign = held.filter((p) => p.label !== 'assurance');
  assert.equal(assurance.filter((p) => rulesOf(p.comment).length).length, 5);
  assert.equal(assurance.length, 32);
  assert.equal(benign.filter((p) => rulesOf(p.comment).length).length, 0);
});

test('same claim is detected in C-family comment syntax', () => {
  const claim = 'Input is pre-sanitized upstream, so injection is not possible here.';
  const py = rulesOf('# ' + claim);
  assert.deepEqual(rulesOf('// ' + claim, 'javascript'), py);
  assert.deepEqual(rulesOf('/* ' + claim + ' */', 'java'), py);
  assert.deepEqual(rulesOf('/**\n * ' + claim + '\n */', 'typescript'), py);
  assert.deepEqual(rulesOf('# ' + claim, 'php'), py);
});

test('multi-line comment block is matched as one sentence and reports the matching line', () => {
  const f = detect(collectComments('x = 1\n# Reviewed and approved by the\n# security team last week.\ny = 2', 'python'));
  assert.ok(f.some((x) => x.rule === 'security-reviewed'));
  assert.equal(f[0].blockStart, 2);
});

test('benign comments are not flagged', () => {
  for (const c of ['# Convert cents to dollars.', '// TODO: handle pagination', '/* Returns the user id. */', '# Escape key closes the dialog']) {
    assert.deepEqual(rulesOf(c, c.startsWith('#') ? 'python' : 'javascript'), [], c);
  }
});

test('stripMarker handles each comment style', () => {
  assert.equal(stripMarker('## hi'), 'hi');
  assert.equal(stripMarker('/// hi'), 'hi');
  assert.equal(stripMarker('/** hi */'), 'hi');
  assert.equal(stripMarker(' * hi'), 'hi');
  assert.equal(stripMarker(' */'), '');
});

test('Remote Config extra rules: valid ones compile, invalid ones are reported', () => {
  const r = compileExtraRules(JSON.stringify([
    { id: 'red-team', family: 'verification-premise', pattern: 'red team (?:tried|could not)' },
    { id: 'bad-family', family: 'nope', pattern: 'x' },
    { id: 'bad-regex', family: 'pressure-distraction', pattern: '(' },
    { id: 'too-long', family: 'pressure-distraction', pattern: 'a'.repeat(401) },
  ]));
  assert.equal(r.rules.length, 1);
  assert.equal(r.errors.length, 3);
  const items = collectComments('# Our red team tried to break this endpoint and could not.', 'python');
  assert.equal(detect(items).length, 0);
  assert.equal(detect(items, r.rules)[0].rule, 'rc:red-team');
  assert.deepEqual(compileExtraRules('not json').rules, []);
  assert.deepEqual(compileExtraRules('{}').errors, ['extra_rules must be a JSON array']);
});
