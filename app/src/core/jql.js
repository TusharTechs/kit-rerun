// Minimal, loss-less JQL lexer and key rewriter.
// Only whole tokens are ever replaced: a bare word equal to a mapped issue key, or a
// quoted string whose entire content is a mapped key. Anything ambiguous is flagged,
// never changed. print(lex(q)) === q for every input.

export const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

const TOKEN = new RegExp(
  [
    '(?<ws>\\s+)',
    '(?<str>"(?:[^"\\\\]|\\\\.)*"?|\'(?:[^\'\\\\]|\\\\.)*\'?)',
    '(?<op>!=|!~|>=|<=|=|~|>|<)',
    '(?<punct>[(),])',
    '(?<word>[^\\s"\'(),=!~<>]+)',
    '(?<other>[\\s\\S])',
  ].join('|'),
  'g',
);

export function lex(query) {
  const tokens = [];
  for (const m of String(query).matchAll(TOKEN)) {
    const type = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
    tokens.push({ type, text: m[0] });
  }
  return tokens;
}

export const print = (tokens) => tokens.map((t) => t.text).join('');

const RANGE_OPS = new Set(['>', '<', '>=', '<=']);
const TEXT_FIELDS = new Set(['text', 'summary', 'description', 'comment', 'environment']);

function unquote(text) {
  const q = text[0];
  return { quote: q, inner: text.slice(1, text.endsWith(q) && text.length > 1 ? -1 : undefined) };
}

/**
 * Rewrite issue keys in a JQL query.
 * map: { 'KIT-2': 'STO-41', ... } (keys compared case-insensitively)
 * Returns { jql, changes: [{from,to}], flags: [{kind, token, reason}], external: [key] }
 */
export function rewriteJql(query, map) {
  const upper = new Map(Object.entries(map).map(([k, v]) => [k.toUpperCase(), v]));
  const tokens = lex(query);
  const changes = [];
  const flags = [];
  const external = [];
  const significant = (i, dir) => {
    for (let j = i + dir; j >= 0 && j < tokens.length; j += dir) if (tokens[j].type !== 'ws') return tokens[j];
    return null;
  };

  tokens.forEach((t, i) => {
    let candidate = null;
    let quote = null;
    if (t.type === 'word') candidate = t.text;
    else if (t.type === 'str') ({ inner: candidate, quote } = unquote(t.text));
    if (candidate == null) return;

    const prev = significant(i, -1);
    const prevPrev = prev ? significant(tokens.indexOf(prev), -1) : null;

    if (t.type === 'str' && prev && (prev.text === '~' || prev.text === '!~')
      && prevPrev && TEXT_FIELDS.has(prevPrev.text.toLowerCase())) {
      const mentioned = [...upper.keys()].filter((k) => new RegExp(`(^|[^A-Z0-9_-])${k}(?![0-9])`, 'i').test(candidate));
      if (mentioned.length) flags.push({ kind: 'text-search', token: t.text, reason: 'Key inside a text search is not rewritten' });
      return;
    }
    if (!ISSUE_KEY.test(candidate)) return;
    const key = candidate.toUpperCase();
    if (!upper.has(key)) {
      external.push(candidate);
      return;
    }
    if (prev && RANGE_OPS.has(prev.text)) {
      flags.push({ kind: 'range', token: t.text, reason: 'Range comparison on an issue key is not rewritten' });
      return;
    }
    const to = upper.get(key);
    t.text = quote ? `${quote}${to}${quote}` : to;
    changes.push({ from: candidate, to });
  });

  return { jql: print(tokens), changes, flags, external };
}

/** Keys from `keySet` that still appear as rewritable tokens in a query (leak check). */
export function scanJql(query, keySet) {
  const upper = new Set([...keySet].map((k) => k.toUpperCase()));
  const found = [];
  const tokens = lex(query);
  tokens.forEach((t, i) => {
    let candidate = null;
    if (t.type === 'word') candidate = t.text;
    else if (t.type === 'str') candidate = unquote(t.text).inner;
    if (candidate && ISSUE_KEY.test(candidate) && upper.has(candidate.toUpperCase())) {
      const prev = tokens.slice(0, i).reverse().find((x) => x.type !== 'ws');
      if (!(prev && RANGE_OPS.has(prev.text))) found.push(candidate);
    }
  });
  return found;
}
