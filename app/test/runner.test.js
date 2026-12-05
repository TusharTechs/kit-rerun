import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSite } from './helpers/fake-site.js';

// Each mocked service forwards to the fake site created fresh for every test.
const h = vi.hoisted(() => {
  const holder = { fake: null };
  const forward = (part, names) => Object.fromEntries(names.map((n) => [n, (...a) => holder.fake[part][n](...a)]));
  return { holder, forward };
});
vi.mock('../src/services/jira.js', () => h.forward('jira', ['serverInfo', 'startDateFieldId', 'getIssue', 'getDescendants', 'linkedPageIds', 'createMeta',
  'projectComponents', 'myPermissions', 'bulkCreate', 'createIssue', 'updateIssue', 'createIssueLink', 'addRemoteLink', 'addComment', 'findByLabel', 'projects']));
vi.mock('../src/services/confluence.js', () => h.forward('conf', ['status', 'getPage', 'tryGetPage', 'children', 'tree', 'pagesByTitle', 'copyTree',
  'longTask', 'updatePage', 'pageUrl']));
vi.mock('../src/services/store.js', () => h.forward('store', ['getRun', 'saveRun', 'savePlan', 'getPlan', 'acquireLock', 'renewLock', 'releaseLock',
  'currentLock', 'recordHistory', 'history', 'deletePlan']));
let fake;

const { approve, preview, step } = await import('../src/runner/runner.js');

const PARAMS = { instanceName: 'Store 212', variables: { STORE: '212', CITY: 'Pune' }, newAnchor: '2027-03-15', mode: 'working' };
const TODAY = '2026-12-04';

async function startRun(params = PARAMS) {
  const { plan } = await preview('KIT-1', params, { today: TODAY });
  expect(plan.errors).toEqual([]);
  const res = await approve('KIT-1', params, plan.digest, { today: TODAY });
  expect(res.ok).toBe(true);
  return res.runId;
}

async function runToEnd(runId, maxSteps = 60) {
  let summary;
  for (let i = 0; i < maxSteps; i += 1) {
    summary = await step(runId);
    if (['DONE', 'FAILED'].includes(summary.status)) return summary;
  }
  throw new Error(`Run did not finish: ${summary.status}`);
}

const created = () => [...fake.site.issues.keys()].filter((k) => k.startsWith('NEW-'));

beforeEach(() => { fake = createFakeSite(); h.holder.fake = fake; });

describe('runner: happy path', () => {
  it('re-runs the whole kit and leaves no references to the template', async () => {
    const result = await runToEnd(await startRun());
    expect(result.status).toBe('DONE');
    expect(created()).toHaveLength(4);
    expect(result.result.leak.leaks).toBe(0);

    const epic = fake.site.issues.get(result.result.newEpicKey);
    expect(epic.fields.summary).toBe('Store 212: Store opening');
    expect(epic.fields.duedate).toBe('2027-03-15');

    const sub = [...fake.site.issues.values()].find((i) => i.fields.summary === 'Interview candidates' && i.key.startsWith('NEW-'));
    expect(fake.site.issues.get(sub.fields.parent.key).fields.summary).toBe('Hire manager');

    const map = result.result.itemMap;
    expect(fake.site.links).toEqual([{ type: 'Blocks', inwardKey: map['KIT-3'], outwardKey: map['KIT-2'] }]);
    const hire = fake.site.issues.get(map['KIT-3']);
    expect(hire.fields.description.content[0].content[0].text).toBe(`After ${map['KIT-2']} in Pune`);

    const pages = [...fake.site.pages.values()].filter((p) => p.title.startsWith('Store 212'));
    expect(pages.map((p) => p.title).sort()).toEqual(['Store 212: Checklist', 'Store 212: Store 212 runbook']);
    const root = pages.find((p) => p.title.includes('runbook'));
    expect(root.storage).toContain(`<ac:parameter ac:name="key">${map['KIT-2']}</ac:parameter>`);
    expect(root.storage).toContain(`/browse/${map['KIT-3']}`);
    expect(root.storage).toContain('in Pune');
    expect(fake.site.remoteLinks.some((l) => l.issueKey === map['KIT-1'])).toBe(true);
    expect(fake.site.comments).toHaveLength(1);
  });

  it('reports the same number of updated references as the preview promised', async () => {
    const { plan } = await preview('KIT-1', PARAMS, { today: TODAY });
    const result = await runToEnd(await startRun());
    expect(plan.counts.references).toBeGreaterThan(0);
    expect(result.result.references).toBe(plan.counts.references);
    // Description references are listed in the preview, not only counted.
    expect(plan.descriptions).toEqual([{ key: 'KIT-3', references: [expect.objectContaining({ from: 'KIT-2', status: 'rewritten' })] }]);
  });

  it('deletes the stored plan, which holds assignee account ids, once the run finishes', async () => {
    const runId = await startRun();
    expect(fake.site.kv.has(`plan:${runId}`)).toBe(true);
    const result = await runToEnd(runId);
    expect(fake.site.kv.has(`plan:${runId}`)).toBe(false);
    const run = fake.site.kv.get(`run:${runId}`);
    expect(JSON.stringify(run)).not.toMatch(/u-gone|accountId/);
    expect(run.final).toMatchObject({ totalItems: 4, newEpicKey: result.result.newEpicKey });
  });
});

describe('runner: interruptions and retries', () => {
  it('does not duplicate work items when a bulk create times out after creating them', async () => {
    const runId = await startRun();
    await step(runId); // APPROVED → CREATING
    await step(runId); // epic
    fake.site.faults.timeoutAfterBulkCreate = true;
    await step(runId); // children created, but the response is lost
    const result = await runToEnd(runId);
    expect(result.status).toBe('DONE');
    expect(created()).toHaveLength(4);
    expect(result.result.leak.leaks).toBe(0);
  });

  it('adopts a page tree copy that started but whose task id was lost, instead of copying twice', async () => {
    const runId = await startRun();
    for (let i = 0; i < 6; i += 1) await step(runId);
    fake.site.faults.timeoutAfterCopy = true;
    const result = await runToEnd(runId);
    expect(result.status).toBe('DONE');
    expect(fake.site.calls.copyTree).toBe(1);
    expect([...fake.site.pages.values()].filter((p) => p.title === 'Store 212: Checklist')).toHaveLength(1);
  });

  it('creates an item without optional fields when Jira rejects one of them, and reports it', async () => {
    fake.site.faults.rejectAssignee = true;
    const result = await runToEnd(await startRun());
    expect(result.status).toBe('DONE');
    expect(created()).toHaveLength(4);
    expect(result.result.degraded).toEqual([expect.objectContaining({ key: 'KIT-2', reason: 'User cannot be assigned' })]);
  });

  it('skips a runbook page the user cannot read and says so in the preview', async () => {
    fake.site.faults.restricted = '502';
    const { plan } = await preview('KIT-1', PARAMS, { today: TODAY });
    expect(plan.pages[1].restricted).toBe(true);
    expect(plan.warnings.join(' ')).toMatch(/can't be read/);
  });
});

describe('runner: approval guards', () => {
  it('refuses to run when the template changed after the preview', async () => {
    const { plan } = await preview('KIT-1', PARAMS, { today: TODAY });
    fake.site.issues.get('KIT-2').fields.duedate = '2027-01-11';
    const res = await approve('KIT-1', PARAMS, plan.digest, { today: TODAY });
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toMatch(/changed since you previewed/);
    expect(created()).toHaveLength(0);
  });

  it('allows only one active run per template', async () => {
    await startRun();
    const { plan } = await preview('KIT-1', { ...PARAMS, instanceName: 'Store 305' }, { today: TODAY });
    const second = await approve('KIT-1', { ...PARAMS, instanceName: 'Store 305' }, plan.digest, { today: TODAY });
    expect(second.ok).toBe(false);
    expect(second.errors[0]).toMatch(/already in progress/);
  });

  it('blocks an instance name whose pages already exist in the destination', async () => {
    await runToEnd(await startRun());
    const { plan } = await preview('KIT-1', PARAMS, { today: TODAY });
    expect(plan.errors.join(' ')).toMatch(/already exists/);
  });
});
