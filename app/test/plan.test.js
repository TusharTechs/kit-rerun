import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildPlan, digest } from '../src/core/plan.js';
import { rewriteAdf, scanAdf } from '../src/core/adf.js';
import { canTransition, newRunId, transition } from '../src/core/run-state.js';

const BASE = 'https://example.atlassian.net';
const runbook = readFileSync(new URL('./fixtures/copied-runbook.storage.xml', import.meta.url), 'utf8');

function snapshot(overrides = {}) {
  return {
    baseUrl: BASE,
    epic: { key: 'MSD-19', summary: 'KIT: Store opening', duedate: '2027-02-15', startdate: null },
    items: Array.from({ length: 14 }, (_, i) => ({
      key: `MSD-${20 + i}`,
      parentKey: 'MSD-19',
      level: 1,
      summary: i === 0 ? 'Sign lease for store {{STORE}}' : `Task ${i + 1}`,
      issueType: 'Task',
      duedate: ['2027-01-11', '2027-01-16', '2027-02-12'][i % 3],
      startdate: null,
      description: null,
    })),
    links: [{ type: 'Blocks', inwardKey: 'MSD-20', outwardKey: 'MSD-21' }, { type: 'Relates', inwardKey: 'MSD-20', outwardKey: 'OPS-1' }],
    pages: [
      { id: '1', title: 'KIT: Store {{STORE}} opening runbook', storage: runbook },
      { id: '2', title: 'KIT: Supplier checklist', storage: '<p>No references.</p>' },
    ],
    ...overrides,
  };
}

const PARAMS = {
  instanceName: 'Store 212',
  variables: { STORE: '212', CITY: 'Pune' },
  newAnchor: '2027-03-15',
  mode: 'working',
  targetProjectKey: 'STO',
  today: '2026-12-04',
};

describe('buildPlan', () => {
  const plan = buildPlan(snapshot(), PARAMS);

  it('plans the epic plus every child, re-dated against the anchor', () => {
    expect(plan.errors).toEqual([]);
    expect(plan.items).toHaveLength(15);
    expect(plan.anchor).toEqual({ field: 'duedate', from: '2027-02-15', to: '2027-03-15' });
    expect(plan.items[0]).toMatchObject({ key: 'MSD-19', newSummary: 'Store 212: Store opening', level: 0 });
    expect(plan.items[0].dates.duedate.to).toBe('2027-03-15');
  });

  it('fills variables in summaries and titles', () => {
    expect(plan.items[1].newSummary).toBe('Sign lease for store 212');
    expect(plan.pages[0].newTitle).toBe('Store 212: Store 212 opening runbook');
  });

  it('lists every reference that will be rewritten, and what will not', () => {
    expect(plan.pages[0].references.length).toBeGreaterThanOrEqual(9);
    expect(plan.pages[0].notRewritten).toEqual([expect.objectContaining({ kind: 'code', from: 'MSD-27' })]);
    expect(plan.pages[0].kept.map((r) => r.from)).toContain('MSD-36');
    expect(plan.pages[1].references).toEqual([]);
  });

  it('flags weekend template dates that will move', () => {
    expect(plan.warnings.join(' ')).toMatch(/^1 date in the template falls on a non-working day and moves|\d+ dates in the template fall on a non-working day and move/m);
    expect(plan.warnings.join(' ')).not.toMatch(/\(s\)/);
  });

  it('only remaps links between items inside the kit', () => {
    expect(plan.links).toEqual([{ type: 'Blocks', inwardKey: 'MSD-20', outwardKey: 'MSD-21' }]);
  });

  it('has a stable plan id that changes when the kit changes', () => {
    expect(buildPlan(snapshot(), PARAMS).digest).toBe(plan.digest);
    const edited = snapshot();
    edited.items[3].duedate = '2027-01-20';
    expect(buildPlan(edited, PARAMS).digest).not.toBe(plan.digest);
  });

  it('reports what is missing instead of guessing', () => {
    const bad = buildPlan(snapshot({ epic: { key: 'MSD-19', summary: 'KIT', duedate: null } }), { ...PARAMS, instanceName: ' ', targetProjectKey: '' });
    expect(bad.errors.join(' ')).toMatch(/name/);
    expect(bad.errors.join(' ')).toMatch(/due date/);
    expect(bad.errors.join(' ')).toMatch(/project/);
  });

  it('lists undeclared variables', () => {
    const p = buildPlan(snapshot(), { ...PARAMS, variables: { STORE: '212' } });
    expect(p.variables.undeclared).toEqual(['CITY']);
  });

  it('skips pages the user cannot read and says so', () => {
    const s = snapshot();
    s.pages[1] = { id: '2', title: 'KIT: Landlord contacts', restricted: true };
    const p = buildPlan(s, PARAMS);
    expect(p.pages[1].restricted).toBe(true);
    expect(p.warnings.join(' ')).toMatch(/Landlord contacts/);
  });
});

describe('ADF descriptions', () => {
  const doc = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Coordinate with {{CITY}} team, see MSD-21' }] },
      { type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: `${BASE}/browse/MSD-22` } }] },
      { type: 'codeBlock', content: [{ type: 'text', text: 'MSD-23' }] },
    ],
  };

  it('rewrites text, cards and variables but not code', () => {
    const { doc: out } = rewriteAdf(doc, { keyMap: { 'MSD-21': 'STO-2', 'MSD-22': 'STO-3', 'MSD-23': 'STO-4' }, variables: { CITY: 'Pune' }, baseUrl: BASE });
    expect(out.content[0].content[0].text).toBe('Coordinate with Pune team, see STO-2');
    expect(out.content[1].content[0].attrs.url).toBe(`${BASE}/browse/STO-3`);
    expect(out.content[2].content[0].text).toBe('MSD-23');
  });

  it('leak-scans descriptions', () => {
    expect(scanAdf(doc, { templateKeys: ['MSD-21', 'MSD-22'], baseUrl: BASE })).toHaveLength(2);
  });
});

describe('run state', () => {
  it('moves forward phase by phase', () => {
    let run = { status: 'APPROVED' };
    for (const s of ['CREATING', 'LINKING', 'COPYING', 'REWRITING', 'CHECKING', 'DONE']) run = transition(run, s, 't');
    expect(run.status).toBe('DONE');
    expect(run.history).toHaveLength(6);
  });

  it('skips the runbook phases only from LINKING', () => {
    expect(canTransition('LINKING', 'CHECKING')).toBe(true);
    expect(canTransition('CREATING', 'CHECKING')).toBe(false);
  });

  it('rejects illegal transitions', () => {
    expect(() => transition({ status: 'DONE' }, 'CREATING')).toThrow(/Illegal/);
    expect(() => transition({ status: 'DONE' }, 'FAILED')).toThrow(/Illegal/);
  });

  it('makes readable run ids', () => {
    expect(newRunId()).toMatch(/^R-[2-9A-Z]{6}$/);
  });

  it('digest is order-insensitive for object keys', () => {
    expect(digest({ a: 1, b: [1, 2] })).toBe(digest({ b: [1, 2], a: 1 }));
  });
});

describe('instance titles', () => {
  it('prefixes the instance name when a title has no KIT marker, for epic and pages alike', () => {
    const s = snapshot({ epic: { key: 'MOBL-2', summary: 'Mobile App Authentication', duedate: '2024-07-08' } });
    s.pages[0].title = 'Requirements List';
    const p = buildPlan(s, { ...PARAMS, instanceName: 'Release 2.1' });
    expect(p.items[0].newSummary).toBe('Release 2.1: Mobile App Authentication');
    expect(p.pages[0].newTitle).toBe('Release 2.1: Requirements List');
    expect(p.pages[1].newTitle).toBe('Release 2.1: Supplier checklist');
  });
});
