import Resolver from '@forge/resolver';
import { buildPlan } from './core/plan.js';
import { activeRun, approve, preview, step, summarize } from './runner/runner.js';
import { readTemplate } from './runner/snapshot.js';
import { createSampleIssues, createSampleRunbook } from './runner/sample.js';
import * as jira from './services/jira.js';
import * as conf from './services/confluence.js';
import * as store from './services/store.js';

const resolver = new Resolver();
const today = () => new Date().toISOString().slice(0, 10);

// Errors are returned as data so the UI can show a helpful message instead of a crash.
const safe = (fn) => async (req) => {
  try {
    return await fn(req);
  } catch (e) {
    console.error(`resolver ${fn.name || ''} failed: ${e.status || ''} ${e.message}`);
    return { error: e.message || 'Something went wrong.' };
  }
};

const issueKeyOf = (context) => context?.extension?.issue?.key;

// ----- Run kit dialog -----

resolver.define('runContext', safe(async ({ context }) => {
  const epicKey = issueKeyOf(context);
  const running = await activeRun(epicKey);
  if (running) return { epicKey, activeRunId: running };

  const [snapshot, projectList, confStatus] = await Promise.all([
    readTemplate(epicKey),
    jira.projects(),
    conf.status(),
  ]);
  const probe = buildPlan(snapshot, { instanceName: 'x', newAnchor: snapshot.epic.duedate || today(), targetProjectKey: snapshot.projectKey, variables: {} });
  let parentTitle = null;
  if (snapshot.runbook?.parentId) {
    try { parentTitle = (await conf.getPage(snapshot.runbook.parentId, 'storage')).title; } catch { parentTitle = null; }
  }
  return {
    epicKey,
    epic: { key: snapshot.epic.key, summary: snapshot.epic.summary, duedate: snapshot.epic.duedate, startdate: snapshot.epic.startdate },
    hasStartField: !!snapshot.startField,
    counts: { items: snapshot.items.length + 1, levels: Math.max(0, ...snapshot.items.map((i) => i.level)) + 1, pages: snapshot.pages.length },
    runbook: snapshot.runbook ? { ...snapshot.runbook, parentTitle } : null,
    variables: probe.variables.used,
    projects: projectList,
    defaultProjectKey: snapshot.projectKey,
    confluence: confStatus,
    today: today(),
  };
}));

resolver.define('preview', safe(async ({ payload, context }) => {
  const { plan } = await preview(issueKeyOf(context), payload.params, { today: today() });
  return { plan };
}));

resolver.define('approve', safe(async ({ payload, context }) => approve(issueKeyOf(context), payload.params, payload.digest, { today: today() })));

resolver.define('step', safe(async ({ payload, context }) => ({ run: await step(payload.runId) })));

resolver.define('getRun', safe(async ({ payload }) => {
  const run = await store.getRun(payload.runId);
  if (!run) return { error: 'Run not found.' };
  const active = !['DONE', 'FAILED', 'ABANDONED'].includes(run.status);
  return { run: summarize(run, active ? await store.getPlan(payload.runId) : null) };
}));

// ----- Admin page -----

resolver.define('adminContext', safe(async () => {
  await store.purgeStalePlans();
  const [confStatus, projectList, history, info] = await Promise.all([conf.status(), jira.projects(), store.history(), jira.serverInfo()]);
  const spaceList = confStatus.connected ? await conf.spaces() : [];
  return { confluence: confStatus, projects: projectList, spaces: spaceList, history, baseUrl: info.baseUrl };
}));

resolver.define('sampleIssues', safe(async ({ payload }) => createSampleIssues(payload.projectKey, { today: today() })));

resolver.define('sampleRunbook', safe(async ({ payload }) => createSampleRunbook(payload)));

export const handler = resolver.getDefinitions();

// Hourly: abandoned plans hold assignee account ids, so they must not outlive the cleanup window.
export const purge = async () => {
  await store.purgeStalePlans();
};
