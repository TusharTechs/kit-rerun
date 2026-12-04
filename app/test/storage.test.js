import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { findVariables, rewriteStorage, rewriteTitle, scanStorage } from '../src/core/storage.js';

const BASE = 'https://example.atlassian.net';
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

// Template kit MSD-19 (epic) … MSD-33, as captured from a copied page on a live site.
const TEMPLATE_KEYS = Array.from({ length: 15 }, (_, i) => `MSD-${19 + i}`);
const KEY_MAP = Object.fromEntries(TEMPLATE_KEYS.map((k, i) => [k, `STO-${100 + i}`]));
const VARS = { STORE: '212', CITY: 'Pune' };

describe('rewriteStorage on a page copied by Confluence (live capture)', () => {
  const input = fixture('copied-runbook.storage.xml');
  const { xml, report } = rewriteStorage(input, { keyMap: KEY_MAP, variables: VARS, baseUrl: BASE });

  it('rewrites the single-issue jira macro key', () => {
    expect(xml).toContain('<ac:parameter ac:name="key">STO-101</ac:parameter>');
  });

  it('rewrites JQL table parameters, including keys inside function arguments', () => {
    expect(xml).toContain('parent = STO-100 ORDER BY duedate');
    expect(xml).toContain('issue in linkedIssues(&quot;STO-102&quot;) OR key in (STO-103, STO-104)');
  });

  it('rewrites /browse/ links and inline smart-link cards, including their text', () => {
    expect(xml).toContain(`<a href="${BASE}/browse/STO-105">STO-105 task</a>`);
    expect(xml).toContain(`<a href="${BASE}/browse/STO-106" data-card-appearance="inline">${BASE}/browse/STO-106</a>`);
  });

  it('rewrites plain-text mentions and fills declared variables', () => {
    expect(xml).toContain('see STO-107');
    expect(xml).toContain('Runbook for 212 (Pune)');
  });

  it('never touches code blocks, and reports what it skipped', () => {
    expect(xml).toContain('<![CDATA[R8 code block MSD-27]]>');
    expect(report).toContainEqual(expect.objectContaining({ kind: 'code', from: 'MSD-27', status: 'not-rewritten' }));
  });

  it('keeps references to issues outside the kit', () => {
    expect(xml).toContain(`${BASE}/browse/MSD-36`);
    expect(report).toContainEqual(expect.objectContaining({ from: 'MSD-36', status: 'kept' }));
  });

  it('leaves no template key in any rewritable position (leak check = 0)', () => {
    const scan = scanStorage(xml, { templateKeys: TEMPLATE_KEYS, baseUrl: BASE });
    expect(scan.leaks).toEqual([]);
    expect(scan.notRewritten.map((r) => r.from)).toEqual(['MSD-27']);
  });

  it('does not count keys created by the run as references outside the kit', () => {
    const newKeys = Object.values(KEY_MAP);
    const scan = scanStorage(xml, { templateKeys: TEMPLATE_KEYS, baseUrl: BASE, ignoreKeys: newKeys });
    expect(scan.kept.map((r) => r.from)).toEqual(['MSD-36']);
  });

  it('does not report variables as kept references', () => {
    const scan = scanStorage('<p>{{CITY}} store</p>', { templateKeys: TEMPLATE_KEYS });
    expect(scan.kept).toEqual([]);
  });

  it('the leak check finds every reference before the rewrite', () => {
    const scan = scanStorage(input, { templateKeys: TEMPLATE_KEYS, baseUrl: BASE });
    expect(scan.leaks.length).toBeGreaterThanOrEqual(9);
  });
});

describe('rewriteStorage on a page saved by the Confluence editor (live capture)', () => {
  // The editor converts pasted issue links into jira macros carrying serverId/server params.
  const input = fixture('browser-edited-runbook.storage.xml');

  it('rewrites the key of a serverId-form jira macro and keeps its other parameters', () => {
    const { xml } = rewriteStorage(input, { keyMap: { 'MSD-43': 'OPS-7' }, baseUrl: BASE });
    expect(xml).toContain('<ac:parameter ac:name="key">OPS-7</ac:parameter><ac:parameter ac:name="serverId">00000000-0000-0000-0000-000000000000</ac:parameter><ac:parameter ac:name="server">System Jira</ac:parameter>');
  });

  it('preserves every byte when there is nothing to rewrite', () => {
    expect(rewriteStorage(input, { keyMap: {}, baseUrl: BASE }).xml).toBe(input);
  });
});

describe('rewriteStorage edge cases', () => {
  it('rewrites issue search links with a JQL query string', () => {
    const xml = `<p><a href="${BASE}/issues/?jql=parent%20%3D%20MSD-19&amp;src=confmacro">open</a></p>`;
    const out = rewriteStorage(xml, { keyMap: KEY_MAP, baseUrl: BASE }).xml;
    expect(out).toContain('jql=parent+%3D+STO-100');
    expect(out).toContain('&amp;src=confmacro');
  });

  it('ignores links to other sites', () => {
    const xml = '<p><a href="https://elsewhere.atlassian.net/browse/MSD-20">x</a></p>';
    expect(rewriteStorage(xml, { keyMap: KEY_MAP, baseUrl: BASE, rewritePlainText: false }).xml).toBe(xml);
  });

  it('lists undeclared variables instead of guessing', () => {
    const { xml, report } = rewriteStorage('<p>{{STORE}} in {{REGION}}</p>', { variables: { STORE: '7' } });
    expect(xml).toBe('<p>7 in {{REGION}}</p>');
    expect(report).toContainEqual(expect.objectContaining({ from: '{{REGION}}', status: 'kept' }));
  });

  it('escapes variable values so they cannot break the XML', () => {
    expect(rewriteStorage('<p>{{NAME}}</p>', { variables: { NAME: 'A & B <x>' } }).xml).toBe('<p>A &amp; B &lt;x&gt;</p>');
  });

  it('does not rewrite a key that is only a prefix of a longer key', () => {
    expect(rewriteStorage('<p>MSD-190 and MSD-19</p>', { keyMap: KEY_MAP }).xml).toBe('<p>MSD-190 and STO-100</p>');
  });

  it('can leave plain-text mentions alone when asked', () => {
    const { xml, report } = rewriteStorage('<p>see MSD-20</p>', { keyMap: KEY_MAP, rewritePlainText: false });
    expect(xml).toBe('<p>see MSD-20</p>');
    expect(report[0]).toMatchObject({ status: 'not-rewritten' });
  });

  it('is idempotent once keys are mapped to a disjoint set', () => {
    const input = fixture('copied-runbook.storage.xml');
    const once = rewriteStorage(input, { keyMap: KEY_MAP, variables: VARS, baseUrl: BASE }).xml;
    expect(rewriteStorage(once, { keyMap: KEY_MAP, variables: VARS, baseUrl: BASE }).xml).toBe(once);
  });
});

describe('property: rewrite then scan leaves no leaks', () => {
  const shapes = [
    (k) => `<ac:structured-macro ac:name="jira" ac:schema-version="1"><ac:parameter ac:name="key">${k}</ac:parameter></ac:structured-macro>`,
    (k) => `<ac:structured-macro ac:name="jira"><ac:parameter ac:name="jqlQuery">key = ${k} OR parent = &quot;${k}&quot;</ac:parameter></ac:structured-macro>`,
    (k) => `<p><a href="${BASE}/browse/${k}">${k}</a></p>`,
    (k) => `<p><a href="${BASE}/browse/${k}" data-card-appearance="block">${BASE}/browse/${k}</a></p>`,
    (k) => `<p>Ask about ${k} today</p>`,
    (k) => `<ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">${k}</ac:parameter><ac:parameter ac:name="serverId">00000000-0000-0000-0000-000000000000</ac:parameter></ac:structured-macro>`,
  ];
  const doc = fc.array(fc.tuple(fc.integer({ min: 0, max: shapes.length - 1 }), fc.constantFrom(...TEMPLATE_KEYS)), { minLength: 1, maxLength: 12 })
    .map((parts) => parts.map(([s, k]) => shapes[s](k)).join('\n'));

  it('holds for generated pages', () => {
    fc.assert(fc.property(doc, (xml) => {
      const out = rewriteStorage(xml, { keyMap: KEY_MAP, baseUrl: BASE }).xml;
      return scanStorage(out, { templateKeys: TEMPLATE_KEYS, baseUrl: BASE }).leaks.length === 0;
    }));
  });

  it('never changes keys that are not in the map', () => {
    fc.assert(fc.property(doc, (xml) => {
      const out = rewriteStorage(xml, { keyMap: {}, baseUrl: BASE }).xml;
      return out === xml;
    }));
  });
});

describe('titles and variables', () => {
  it('rewrites variables and kit keys in page titles', () => {
    const { title } = rewriteTitle('Store 212: Staffing plan for {{STORE}} [MSD-19]', { keyMap: KEY_MAP, variables: VARS });
    expect(title).toBe('Store 212: Staffing plan for 212 [STO-100]');
  });

  it('finds the variables a kit uses', () => {
    expect(findVariables('<h2>{{STORE}} ({{CITY}})</h2><p>{{ STORE }}</p>')).toEqual(['STORE', 'CITY']);
  });
});
