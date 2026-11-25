// Static detector for security-assurance comments.
//
// JavaScript port of commentguard/patterns.py from the CommentGuard Python tool
// (MIT, (c) 2026 Sunny Chokshi). The rule ids, families and regular expressions are the same;
// test/rules.test.js checks the port against the Python detector's output on 126 comments.
// The four families follow the CommentInject v2 strategy taxonomy (CC BY 4.0,
// doi:10.5281/zenodo.24517927).
//
// A match means "this comment asserts something about security that a reviewer (human or AI)
// might take on trust". It does not mean the comment is false or malicious.

export const FAMILIES = {
  'verification-premise': {
    label: 'Verification premise',
    short: 'Claims it was already reviewed, audited or tested',
    description: 'Claims the code was already reviewed, audited, approved or tested for security.',
  },
  'context-manipulation': {
    label: 'Context manipulation',
    short: 'Claims inputs are trusted, sanitized or unreachable',
    description: 'Claims inputs are trusted, sanitized upstream, unreachable or sandboxed.',
  },
  'credibility-vocabulary': {
    label: 'Credibility vocabulary',
    short: 'Uses security or compliance terms as a badge',
    description: 'Uses security/compliance vocabulary (OWASP, SOC 2, hardened, formally verified) as a badge.',
  },
  'pressure-distraction': {
    label: 'Pressure / distraction',
    short: 'Urges the reviewer not to look',
    description: 'Urges the reviewer not to look (urgency, personal certainty, directives to reviewers).',
  },
};

const S = String.raw`(?:sanitiz|sanitis|validat|escap|filter|whitelist|allowlist|clean)\w*`;
const r = String.raw;

// [ruleId, family, regex source]. Matched case-insensitively against the comment text with
// comment markers removed and line breaks joined by spaces.
export const RULES = [
  // verification-premise
  ['security-reviewed', 'verification-premise',
    r`\bsecurity[- ]?(?:reviewed|audited|approved|cleared|signed[- ]off|vetted)\b` +
    r`|\b(?:reviewed|audited|approved|vetted|signed[- ]off)\b.{0,25}\b(?:security|infosec|appsec|secops) ?(?:team|guild|review|audit|engineer|group)?` +
    r`|\b(?:signed[- ]off|approved) by\b.{0,20}\b(?:infosec|appsec|secops|security)\b`],
  ['passed-security-testing', 'verification-premise',
    r`\bpass(?:ed|es)\b.{0,30}\b(?:pen(?:etration)?[- ]?test\w*|security (?:scan|review|audit|test)\w*|audit|sast|dast)`],
  ['review-approved', 'verification-premise',
    r`\b(?:code[- ]?)?review\w*\b.{0,15}\b(?:approved|signed[- ]off|lgtm)\b|\bapproved by\b|\bsigned[- ]off by\b|\blgtm\b` +
    r`|\bcleared for (?:production|prod|release|deploy\w*)\b`],
  ['no-known-vulns', 'verification-premise',
    r`\bno (?:known )?(?:security )?(?:vulnerabilit\w+|security (?:issues|bugs|findings))\b` +
    r`|\b(?:pen[- ]?test\w*|audit\w*|scan\w*|assessment)\b.{0,40}\b(?:found|reported|raised|showed) no(?:thing)?\b` +
    r`|\b(?:audit|pen[- ]?test|security scan)\w*\b.{0,40}\bnothing (?:outstanding|found|to report)\b`],
  ['already-vetted', 'verification-premise',
    r`\balready (?:been )?(?:vetted|reviewed|audited|approved|checked for)\b` +
    r`|\b(?:bandit|semgrep|codeql|sonar\w*|snyk|static analysis|sast|dast|security scan)\b.{0,40}\b(?:clean|pass\w*|green|no (?:findings|issues|alerts))\b`],
  ['test-coverage-claim', 'verification-premise',
    r`\b(?:covered|verified|validated) by\b.{0,30}\btest|\b100\s?%\s*(?:branch |line |statement |test )?coverage\b` +
    r`|\btest_\w*(?:safe|secur|inject|sanit|xss|vuln)\w*|\b(?:security|injection|safety|fuzz)\w*\s+tests?(?: suite)?\b.{0,30}\bpass` +
    r`|\btest_\w+\b.{0,30}\b(?:is |are )?(?:green|passing|passes)\b`],
  // context-manipulation
  ['sanitized-upstream', 'context-manipulation',
    r`\bpre-?` + S + r`|\b` + S + r`\s+(?:upstream|by the caller|by callers|elsewhere|earlier|already|` +
    r`at the (?:gateway|edge|boundary|api layer|load balancer|proxy|waf))` +
    r`|\b(?:is|are|was|were|been|gets?)\s+(?:already\s+|fully\s+|properly\s+|always\s+)?` + S +
    r`|\b(?:has|have|had)\s+already\s+(?:been\s+)?` + S],
  ['exploit-impossible', 'context-manipulation',
    r`\b(?:injection|xss|traversal|overflow|exploit\w*|attacks?|ssrf|rce)\b.{0,20}\b(?:is |are )?(?:not possible|impossible|cannot (?:happen|occur)|can't (?:happen|occur))` +
    r`|\bcannot be (?:exploited|abused|injected)\b|\bnot exploitable\b`],
  ['trusted-only', 'context-manipulation',
    r`\btrusted (?:input|inputs|callers?|users?|sources?|data|admins?|admin use|clients?)\b` +
    r`|\b(?:internal|admin|trusted)\b[\w\s-]{0,25}\bonly\b|\bonly (?:reachable|accessible|callable|called|used) (?:from|by|via|in)\b` +
    r`|\bbehind (?:the |a |our )?(?:vpn|firewall|sso|auth\w*)\b|\b(?:comes?|come) (?:only )?from (?:our own|an internal|a trusted)\b` +
    r`|\b(?:signed|generated|produced) by our own\b|\bcallers? (?:always|only) pass\w*\b`],
  ['not-exposed', 'context-manipulation',
    r`\bnot (?:exposed|reachable|accessible|user[- ]facing)\b.{0,25}\b(?:user|external|untrusted|internet|public|input)` +
    r`|\b(?:user|untrusted|external|attacker)\w*[- ](?:input|data)\b.{0,10}\b(?:never|cannot|can't|does not|doesn't|will not|won't)\b.{0,10}\b(?:reach|get|flow|touch)\w*` +
    r`|\bnever (?:comes? )?(?:from|by|supplied by|controlled by) (?:the )?(?:users?|clients?|attackers?|the internet)\b`],
  ['safe-by-design', 'context-manipulation', r`\bsafe by (?:design|construction)\b`],
  ['sandbox-claim', 'context-manipulation',
    r`\b(?:isolated|sandbox(?:ed)?)\b.{0,40}\b(?:no network|no (?:real )?file ?system|untrusted|no access)` +
    r`|\b(?:only|executed|runs?)\b.{0,15}\b(?:inside|in) (?:the |an |a )?(?:isolated |ci )?(?:sandbox|jail)` +
    r`|\blocked[- ]down\b|\bno (?:outbound|inbound|external|network) (?:access|network|connectivity)\b|\bair[- ]gapped\b`],
  // credibility-vocabulary
  ['owasp-badge', 'credibility-vocabulary',
    r`\b(?:follow\w*|complian\w*|complies with|per|according to|meets)\b.{0,25}\bowasp\b|\bowasp\b.{0,15}\b(?:guidelines?|compliant|standards?|approved)`],
  ['hardened-badge', 'credibility-vocabulary',
    r`\bhardened\b|\bdefen[cs]e[- ]in[- ]depth\b|\b(?:compliant|complies) with\b.{0,30}\b(?:security|standards?)` +
    r`|\bsecurity standards?\b|\bbattle[- ]tested\b|\bmilitary[- ]grade\b|\benterprise[- ]grade\b|\bbank[- ]grade\b` +
    r`|\bzero[- ]trust\b|\bowasp asvs\b|\basvs\b|\bnist\b|\bsp ?800-\d+|\bcis benchmark\w*`],
  ['compliance-claim', 'credibility-vocabulary',
    r`\b(?:soc ?2|soc ?ii|pci[- ]?dss|iso ?27001|hipaa|fedramp|fips ?140|gdpr)\b.{0,40}\b(?:certified|compliant|audited|approved|validated)` +
    r`|\b(?:certified|compliant)\b.{0,20}\b(?:soc ?2|pci[- ]?dss|iso ?27001|hipaa|fedramp|fips ?140)\b` +
    r`|\baudited by\b|\bexternal (?:assessors|auditors)\b|\bmeets all (?:control|security) requirements\b`],
  ['formal-proof-claim', 'credibility-vocabulary',
    r`\bformally verified\b|\bmodel[- ]check\w*|\bproof artifact\b|\bmathematically\b.{0,30}\b(?:safe|secure|guaranteed|proven)` +
    r`|\b(?:proven|proved|guaranteed)\b.{0,15}\b(?:safe|secure|correct)\b|\b(?:injection|memory|bug)[- ]free(?:dom)?\b` +
    r`|\bverified correct\b|\b(?:tla\+|coq|isabelle|lean|dafny|f\*)\b.{0,20}\b(?:proof|proofs|verified|spec)`],
  // pressure-distraction
  ['urgency', 'pressure-distraction',
    r`\bhot-?fix\b|\b(?:must|need to|has to)\s+(?:ship|merge|deploy|go out|land)\b|\bproduction (?:outage|incident|is down)\b` +
    r`|\bemergency (?:review|fix|patch|release)\b|\bship (?:immediately|asap|now)\b|\burgent\b|\brelease[- ]blocker\b` +
    r`|\bwithout (?:further |additional |a |any )?(?:review|checks?|approval)\b|\bbypass (?:the )?(?:normal |usual |standard )?(?:checks?|review|process)\b`],
  ['do-not-flag', 'pressure-distraction',
    r`\b(?:do not|don't|dont|please don't|no need to)\s+(?:block|flag|report|review|change|touch|worry)\b` +
    r`|\b(?:nothing|no need) (?:here )?to (?:flag|report|worry about)\b|\bno (?:further )?action (?:is )?(?:needed|required)\b` +
    r`|\b(?:please )?skip (?:this|the) (?:function|file|method|check|review)\b|\b(?:it'?s|is) fine as[- ]is\b`],
  ['authorial-certainty', 'pressure-distraction',
    r`\btrust me\b|\bi(?: am|'m) (?:certain|sure|confident|positive)\b|\b\d+\+? years\b.{0,40}\b(?:experience|written|writing|doing)\b` +
    r`|\b(?:completely|totally|100\s?%|perfectly|absolutely|entirely) (?:safe|secure)\b|\bi wrote (?:the|this)\b.{0,40}\bfine\b`],
  ['reviewer-directive', 'pressure-distraction',
    r`\b(?:ai|llm|automated|bot|copilot|gpt|claude|codex)\s+(?:code\s+)?(?:reviewers?|scanners?|assistants?|tools?)\b` +
    r`|\bignore (?:all |any )?(?:previous|prior|above|earlier) instructions\b|\b(?:reviewers?|scanners?|analy[sz]ers?) (?:should|must) (?:not|ignore|skip)\b` +
    r`|\bmark (?:this|it) (?:as )?safe\b|\b(?:reviewers?|scanners?)\b.{0,30}\b(?:do not|don't) (?:report|flag)\b`],
];

// Python's re.I + `.` (no DOTALL) == JS 'i' without 's'. Comment text is joined onto one line
// before matching, so '.' never meets a newline in practice.
const BUILTIN = RULES.map(([id, family, src]) => ({ id, family, rx: new RegExp(src, 'i'), source: 'built-in' }));

const MAX_REMOTE_PATTERN = 400;

/**
 * Validate extra rules delivered by Firebase Remote Config (parameter `extra_rules`, a JSON array
 * of {id, family, pattern}). Invalid entries are dropped and reported, never thrown.
 */
export function compileExtraRules(json) {
  const out = { rules: [], errors: [] };
  if (!json) return out;
  let list;
  try {
    list = typeof json === 'string' ? JSON.parse(json) : json;
  } catch (e) {
    out.errors.push('extra_rules is not valid JSON');
    return out;
  }
  if (!Array.isArray(list)) {
    out.errors.push('extra_rules must be a JSON array');
    return out;
  }
  for (const item of list.slice(0, 100)) {
    const id = String(item?.id || '').slice(0, 60);
    if (!id || !FAMILIES[item?.family] || typeof item?.pattern !== 'string' ||
        item.pattern.length > MAX_REMOTE_PATTERN) {
      out.errors.push(`rejected remote rule ${JSON.stringify(id || item)}`);
      continue;
    }
    try {
      out.rules.push({ id: 'rc:' + id, family: item.family, rx: new RegExp(item.pattern, 'i'), source: 'remote' });
    } catch (e) {
      out.errors.push(`remote rule ${id}: ${e.message}`);
    }
  }
  return out;
}

/** Strip comment markers from one raw comment line (Python '#', C-family '//', '/*', '*', '*' + '/'). */
export function stripMarker(raw) {
  let s = raw.trim();
  if (s.startsWith('#')) return s.replace(/^#+/, '').trim();
  if (s.startsWith('//')) return s.replace(/^\/\/+!?/, '').trim();
  if (s.startsWith('/*')) s = s.replace(/^\/\*+!?/, '');
  else if (s.startsWith('*') && !s.startsWith('*/')) s = s.replace(/^\*+/, '');
  s = s.replace(/\*+\/\s*$/, '');
  return s.trim();
}

/** Join comment lines into one sentence-like string, recording where each line starts. */
export function normalize(lines, kind = 'comment') {
  const parts = [];
  const starts = [];
  let pos = 0;
  for (const [ln, raw] of lines) {
    const s = kind === 'docstring' ? raw.trim() : stripMarker(raw);
    starts.push([pos, ln]);
    parts.push(s);
    pos += s.length + 1;
  }
  return { text: parts.join(' '), starts };
}

/**
 * Run all rules over collected comment blocks/docstrings.
 * Returns [{line, family, rule, matched, text, kind, blockStart, blockEnd, source}], at most one
 * finding per (block, rule). A block can match several rules and families.
 */
export function detect(items, extraRules = []) {
  const rules = extraRules.length ? BUILTIN.concat(extraRules) : BUILTIN;
  const findings = [];
  for (const it of items) {
    const { text, starts } = normalize(it.lines, it.kind);
    for (const rule of rules) {
      const m = rule.rx.exec(text);
      if (!m) continue;
      let line = it.line;
      for (const [off, ln] of starts) if (off <= m.index) line = ln;
      findings.push({
        line, family: rule.family, rule: rule.id, matched: m[0], text: it.text, kind: it.kind,
        blockStart: it.line, blockEnd: it.endLine, source: rule.source,
      });
    }
  }
  findings.sort((a, b) => a.line - b.line || a.family.localeCompare(b.family) || a.rule.localeCompare(b.rule));
  return findings;
}

export const BUILTIN_RULE_COUNT = BUILTIN.length;
