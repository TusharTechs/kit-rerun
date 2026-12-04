import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { lex, print, rewriteJql, scanJql } from '../src/core/jql.js';

const MAP = { 'KIT-1': 'STO-15', 'KIT-3': 'STO-17', 'KIT-4': 'STO-18', 'KIT-5': 'STO-19' };

describe('lexer', () => {
  it('round-trips real queries byte for byte', () => {
    const queries = [
      'parent = KIT-1 ORDER BY duedate',
      'issue in linkedIssues("KIT-3") OR key in (KIT-4, KIT-5)',
      "summary ~ 'KIT-3 follow up' AND project = KIT",
      'issuekey >= KIT-1 AND status != Done',
    ];
    for (const q of queries) expect(print(lex(q))).toBe(q);
  });

  it('property: print(lex(q)) === q for any string', () => {
    fc.assert(fc.property(fc.string({ maxLength: 120 }), (q) => print(lex(q)) === q));
  });
});

describe('rewriteJql', () => {
  it('rewrites bare keys and keys inside function arguments, keeping quotes', () => {
    const r = rewriteJql('issue in linkedIssues("KIT-3") OR key in (KIT-4, KIT-5)', MAP);
    expect(r.jql).toBe('issue in linkedIssues("STO-17") OR key in (STO-18, STO-19)');
    expect(r.changes).toHaveLength(3);
  });

  it('rewrites the parent clause of a JQL table', () => {
    expect(rewriteJql('parent = KIT-1 ORDER BY duedate', MAP).jql).toBe('parent = STO-15 ORDER BY duedate');
  });

  it('matches keys case-insensitively', () => {
    expect(rewriteJql('key = kit-3', MAP).jql).toBe('key = STO-17');
  });

  it('keeps keys that are not part of the kit and reports them as external', () => {
    const r = rewriteJql('key in (KIT-4, OPS-9)', MAP);
    expect(r.jql).toBe('key in (STO-18, OPS-9)');
    expect(r.external).toEqual(['OPS-9']);
  });

  it('flags and never changes range comparisons on keys', () => {
    const r = rewriteJql('issuekey >= KIT-1 AND issuekey <= KIT-5', MAP);
    expect(r.jql).toBe('issuekey >= KIT-1 AND issuekey <= KIT-5');
    expect(r.flags.map((f) => f.kind)).toEqual(['range', 'range']);
  });

  it('flags keys inside free-text searches without touching them', () => {
    const r = rewriteJql('summary ~ "KIT-3 follow up"', MAP);
    expect(r.jql).toBe('summary ~ "KIT-3 follow up"');
    expect(r.flags[0].kind).toBe('text-search');
  });

  it('leaves project clauses alone', () => {
    expect(rewriteJql('project = KIT AND parent = KIT-1', MAP).jql).toBe('project = KIT AND parent = STO-15');
  });

  it('is idempotent: rewriting twice equals rewriting once', () => {
    const once = rewriteJql('parent = KIT-1 OR key in (KIT-4)', MAP).jql;
    expect(rewriteJql(once, MAP).jql).toBe(once);
  });
});

describe('scanJql', () => {
  it('finds template keys left in rewritable positions only', () => {
    expect(scanJql('key in (KIT-4, STO-18) AND issuekey > KIT-1', new Set(Object.keys(MAP)))).toEqual(['KIT-4']);
  });
});
