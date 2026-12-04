// Rewriter for Confluence storage format (XHTML with ac:/ri: elements).
// Works on a token stream, never a whole-document regex, so every byte outside a
// rewritten span is preserved exactly. Handles the reference shapes seen on live
// sites: jira macro `key` and `jqlQuery` parameters (with or without serverId),
// /browse/KEY and /issues/?jql= links, smart-link anchors, plain-text mentions and
// {{VARIABLE}} placeholders. Text inside code blocks (ac:plain-text-body) is never
// changed; mentions there are reported instead.

import { ISSUE_KEY, rewriteJql } from './jql.js';

const TOKEN = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>|[^<]+|</g;
const VARIABLE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

export function decodeEntities(s) {
  return s
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

export function encodeText(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const encodeAttr = (s) => encodeText(s).replace(/"/g, '&quot;');

function tagName(tag) {
  const m = /^<\/?([A-Za-z][\w:.-]*)/.exec(tag);
  return m ? m[1].toLowerCase() : '';
}

function attr(tag, name) {
  const m = new RegExp(`\\s${name.replace(':', '\\:')}\\s*=\\s*"([^"]*)"`, 'i').exec(tag);
  return m ? m[1] : null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function keyPattern(keys) {
  if (!keys.length) return null;
  const alt = keys.sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  return new RegExp(`(?<![A-Za-z0-9_-])(${alt})(?![0-9])`, 'gi');
}

function normaliseOptions(opts) {
  const keyMap = new Map(Object.entries(opts.keyMap || {}).map(([k, v]) => [k.toUpperCase(), v]));
  let host = null;
  try { host = opts.baseUrl ? new URL(opts.baseUrl).host.toLowerCase() : null; } catch { host = null; }
  return {
    keyMap,
    keyRe: keyPattern([...keyMap.keys()]),
    variables: opts.variables || {},
    host,
    rewritePlainText: opts.rewritePlainText !== false,
  };
}

function substituteVariables(text, ctx, where, report) {
  return text.replace(VARIABLE, (whole, name) => {
    if (Object.prototype.hasOwnProperty.call(ctx.variables, name)) {
      report.push({ kind: 'variable', where, from: whole, to: ctx.variables[name], status: 'rewritten' });
      return encodeText(String(ctx.variables[name]));
    }
    report.push({ kind: 'variable', where, from: whole, status: 'kept', reason: 'Undeclared variable' });
    return whole;
  });
}

function replaceKeysInText(text, ctx, kind, where, report, { rewrite }) {
  if (!ctx.keyRe) return text;
  return text.replace(ctx.keyRe, (key) => {
    const to = ctx.keyMap.get(key.toUpperCase());
    if (!rewrite) {
      report.push({ kind, where, from: key, status: 'not-rewritten', reason: kind === 'code' ? 'Inside a code block' : 'Plain-text rewriting is off' });
      return key;
    }
    report.push({ kind, where, from: key, to, status: 'rewritten' });
    return to;
  });
}

function rewriteJqlParam(raw, ctx, where, report) {
  const { jql, changes, flags, external } = rewriteJql(decodeEntities(raw), Object.fromEntries(ctx.keyMap));
  changes.forEach((c) => report.push({ kind: 'jql', where, from: c.from, to: c.to, status: 'rewritten' }));
  flags.forEach((f) => report.push({ kind: 'jql', where, from: f.token, status: 'flagged', reason: f.reason }));
  external.forEach((k) => report.push({ kind: 'jql', where, from: k, status: 'kept', reason: 'Not part of the kit' }));
  if (!changes.length) return raw;
  return encodeText(jql).replace(/"/g, '&quot;');
}

function rewriteUrl(rawUrl, ctx, where, report) {
  const url = decodeEntities(rawUrl);
  let parsed;
  try { parsed = new URL(url); } catch { return rawUrl; }
  if (!ctx.host || parsed.host.toLowerCase() !== ctx.host) return rawUrl;
  let changed = false;
  const browse = /^(\/browse\/)([A-Za-z][A-Za-z0-9_]*-\d+)(\/?)$/.exec(parsed.pathname);
  if (browse) {
    const to = ctx.keyMap.get(browse[2].toUpperCase());
    if (to) {
      parsed.pathname = `${browse[1]}${to}${browse[3]}`;
      report.push({ kind: 'link', where, from: browse[2], to, status: 'rewritten' });
      changed = true;
    } else {
      report.push({ kind: 'link', where, from: browse[2], status: 'kept', reason: 'Not part of the kit' });
    }
  }
  const selected = parsed.searchParams.get('selectedIssue');
  if (selected && ctx.keyMap.has(selected.toUpperCase())) {
    const to = ctx.keyMap.get(selected.toUpperCase());
    parsed.searchParams.set('selectedIssue', to);
    report.push({ kind: 'link', where, from: selected, to, status: 'rewritten' });
    changed = true;
  }
  const jqlParam = parsed.searchParams.get('jql');
  if (jqlParam) {
    const r = rewriteJql(jqlParam, Object.fromEntries(ctx.keyMap));
    r.changes.forEach((c) => report.push({ kind: 'link', where, from: c.from, to: c.to, status: 'rewritten' }));
    r.flags.forEach((f) => report.push({ kind: 'link', where, from: f.token, status: 'flagged', reason: f.reason }));
    if (r.changes.length) { parsed.searchParams.set('jql', r.jql); changed = true; }
  }
  return changed ? encodeAttr(parsed.toString()) : rawUrl;
}

function rewriteTagAttributes(tag, ctx, where, report) {
  return tag.replace(/(\s(?:href|ri:value)\s*=\s*")([^"]*)(")/gi, (whole, pre, value, post) => {
    const next = rewriteUrl(value, ctx, where, report);
    return next === value ? whole : `${pre}${next}${post}`;
  });
}

/**
 * Rewrite a storage-format body.
 * opts: { keyMap: {TEMPLATE-KEY: NEW-KEY}, variables: {NAME: value}, baseUrl, rewritePlainText, where }
 * Returns { xml, report: [{kind, where, from, to?, status, reason?}] }
 */
export function rewriteStorage(xml, opts = {}) {
  const ctx = normaliseOptions(opts);
  const where = opts.where || 'page';
  const report = [];
  const macroStack = [];
  let param = null;
  let codeDepth = 0;
  let anchorDepth = 0;
  const out = [];

  for (const [tok] of String(xml).matchAll(TOKEN)) {
    if (tok.startsWith('<![CDATA[')) {
      if (codeDepth > 0) {
        replaceKeysInText(tok, ctx, 'code', where, report, { rewrite: false });
        VARIABLE.lastIndex = 0;
        if (VARIABLE.test(tok)) report.push({ kind: 'variable', where, from: '{{…}}', status: 'not-rewritten', reason: 'Inside a code block' });
      }
      out.push(tok);
      continue;
    }
    if (tok.startsWith('<!--')) { out.push(tok); continue; }

    if (tok.startsWith('<') && tok.length > 1) {
      const name = tagName(tok);
      const closing = tok.startsWith('</');
      const selfClosing = tok.endsWith('/>');
      if (name === 'ac:structured-macro') {
        if (closing) macroStack.pop();
        else if (!selfClosing) macroStack.push((attr(tok, 'ac:name') || '').toLowerCase());
      } else if (name === 'ac:parameter') {
        param = closing || selfClosing ? null : (attr(tok, 'ac:name') || '');
      } else if (name === 'ac:plain-text-body') {
        codeDepth += closing ? -1 : (selfClosing ? 0 : 1);
      } else if (name === 'a') {
        anchorDepth += closing ? -1 : (selfClosing ? 0 : 1);
      }
      out.push(closing ? tok : rewriteTagAttributes(tok, ctx, where, report));
      continue;
    }

    // Text node.
    const inJiraMacro = macroStack[macroStack.length - 1] === 'jira';
    if (param !== null && macroStack.length) {
      if (inJiraMacro && param === 'key') {
        const value = decodeEntities(tok).trim();
        const to = ctx.keyMap.get(value.toUpperCase());
        if (to) {
          report.push({ kind: 'macro-key', where, from: value, to, status: 'rewritten' });
          out.push(tok.replace(value, to));
        } else {
          if (ISSUE_KEY.test(value)) report.push({ kind: 'macro-key', where, from: value, status: 'kept', reason: 'Not part of the kit' });
          out.push(tok);
        }
      } else if (inJiraMacro && param === 'jqlQuery') {
        out.push(rewriteJqlParam(tok, ctx, where, report));
      } else {
        out.push(substituteVariables(tok, ctx, where, report));
      }
      continue;
    }
    if (codeDepth > 0) { out.push(tok); continue; }

    let text = substituteVariables(tok, ctx, where, report);
    text = replaceKeysInText(text, ctx, anchorDepth > 0 ? 'link-text' : 'text', where, report, {
      rewrite: anchorDepth > 0 || ctx.rewritePlainText,
    });
    out.push(text);
  }

  return { xml: out.join(''), report };
}

/** Rewrite a page title: variables plus any kit keys it mentions. */
export function rewriteTitle(title, opts = {}) {
  const ctx = normaliseOptions(opts);
  const report = [];
  let t = String(title).replace(VARIABLE, (whole, name) => {
    if (Object.prototype.hasOwnProperty.call(ctx.variables, name)) {
      report.push({ kind: 'variable', where: 'title', from: whole, to: ctx.variables[name], status: 'rewritten' });
      return String(ctx.variables[name]);
    }
    report.push({ kind: 'variable', where: 'title', from: whole, status: 'kept', reason: 'Undeclared variable' });
    return whole;
  });
  if (ctx.keyRe) {
    t = t.replace(ctx.keyRe, (key) => {
      const to = ctx.keyMap.get(key.toUpperCase());
      report.push({ kind: 'title', where: 'title', from: key, to, status: 'rewritten' });
      return to;
    });
  }
  return { title: t, report };
}

/**
 * Leak check: which template keys are still present in positions the rewriter would
 * change? Implemented by running the rewriter in dry-run mode against the template
 * key set, so "what is left" and "what we rewrite" can never disagree.
 */
export function scanStorage(xml, { templateKeys, baseUrl, where, ignoreKeys = [] } = {}) {
  const probe = Object.fromEntries([...templateKeys].map((k) => [k, k]));
  const ignore = new Set([...ignoreKeys].map((k) => String(k).toUpperCase()));
  const { report } = rewriteStorage(xml, { keyMap: probe, baseUrl, where, rewritePlainText: true });
  // Variables are reported by findVariables/plan, not here: a scan has no variable values.
  const refs = report.filter((r) => r.kind !== 'variable' || r.status === 'not-rewritten');
  return {
    leaks: refs.filter((r) => r.status === 'rewritten'),
    notRewritten: refs.filter((r) => r.status === 'not-rewritten'),
    flagged: refs.filter((r) => r.status === 'flagged'),
    // References to issues outside the kit. Keys created by this run (ignoreKeys) are not "outside".
    kept: refs.filter((r) => r.status === 'kept' && !ignore.has(String(r.from).toUpperCase())),
  };
}

/** All {{VARIABLE}} names used in a text. */
export function findVariables(text) {
  return [...new Set([...String(text).matchAll(VARIABLE)].map((m) => m[1]))];
}
