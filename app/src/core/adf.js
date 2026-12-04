// Variable substitution and key rewriting inside Atlassian Document Format (Jira
// descriptions). Mirrors storage.js: text nodes get {{VARIABLE}} values and kit keys,
// inlineCard/link URLs pointing at /browse/KEY are rewritten, code blocks are left alone.

const VARIABLE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function context({ keyMap = {}, variables = {}, baseUrl } = {}) {
  const map = new Map(Object.entries(keyMap).map(([k, v]) => [k.toUpperCase(), v]));
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  let host = null;
  try { host = baseUrl ? new URL(baseUrl).host.toLowerCase() : null; } catch { host = null; }
  return {
    map,
    variables,
    host,
    keyRe: keys.length ? new RegExp(`(?<![A-Za-z0-9_-])(${keys.map(escapeRe).join('|')})(?![0-9])`, 'gi') : null,
  };
}

function rewriteUrl(url, ctx, report) {
  if (!ctx.host || typeof url !== 'string') return url;
  let u;
  try { u = new URL(url); } catch { return url; }
  if (u.host.toLowerCase() !== ctx.host) return url;
  const m = /^\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(u.pathname);
  if (!m) return url;
  const to = ctx.map.get(m[1].toUpperCase());
  if (!to) return url;
  report.push({ kind: 'link', where: 'description', from: m[1], to, status: 'rewritten' });
  u.pathname = `/browse/${to}`;
  return u.toString();
}

function rewriteText(text, ctx, report) {
  let t = text.replace(VARIABLE, (whole, name) => {
    if (Object.prototype.hasOwnProperty.call(ctx.variables, name)) {
      report.push({ kind: 'variable', where: 'description', from: whole, to: ctx.variables[name], status: 'rewritten' });
      return String(ctx.variables[name]);
    }
    report.push({ kind: 'variable', where: 'description', from: whole, status: 'kept', reason: 'Undeclared variable' });
    return whole;
  });
  if (ctx.keyRe) {
    t = t.replace(ctx.keyRe, (key) => {
      const to = ctx.map.get(key.toUpperCase());
      report.push({ kind: 'text', where: 'description', from: key, to, status: 'rewritten' });
      return to;
    });
  }
  return t;
}

function walk(node, ctx, report, inCode) {
  if (Array.isArray(node)) return node.map((n) => walk(n, ctx, report, inCode));
  if (!node || typeof node !== 'object') return node;
  const out = { ...node };
  const code = inCode || node.type === 'codeBlock';
  if (node.type === 'text' && typeof node.text === 'string') {
    if (code) {
      if (ctx.keyRe) for (const m of node.text.matchAll(ctx.keyRe)) report.push({ kind: 'code', where: 'description', from: m[0], status: 'not-rewritten', reason: 'Inside a code block' });
    } else {
      out.text = rewriteText(node.text, ctx, report);
    }
    if (Array.isArray(node.marks)) {
      out.marks = node.marks.map((mark) => (mark.type === 'link' && mark.attrs?.href
        ? { ...mark, attrs: { ...mark.attrs, href: rewriteUrl(mark.attrs.href, ctx, report) } }
        : mark));
    }
  }
  if ((node.type === 'inlineCard' || node.type === 'blockCard' || node.type === 'embedCard') && node.attrs?.url) {
    out.attrs = { ...node.attrs, url: rewriteUrl(node.attrs.url, ctx, report) };
  }
  if (node.content) out.content = walk(node.content, ctx, report, code);
  return out;
}

/** Rewrite a Jira description (ADF). Returns { doc, report }. Null/absent docs pass through. */
export function rewriteAdf(doc, opts) {
  const report = [];
  if (!doc) return { doc, report };
  return { doc: walk(doc, context(opts), report, false), report };
}

/** Template keys still present in rewritable ADF positions. */
export function scanAdf(doc, { templateKeys, baseUrl } = {}) {
  const probe = Object.fromEntries([...templateKeys].map((k) => [k, k]));
  return rewriteAdf(doc, { keyMap: probe, baseUrl }).report.filter((r) => r.status === 'rewritten' && r.kind !== 'variable');
}

/** Plain text of an ADF document (for variable discovery). */
export function adfText(doc) {
  if (!doc) return '';
  if (Array.isArray(doc)) return doc.map(adfText).join(' ');
  if (typeof doc !== 'object') return '';
  return (doc.type === 'text' ? doc.text || '' : '') + (doc.content ? ` ${adfText(doc.content)}` : '');
}
