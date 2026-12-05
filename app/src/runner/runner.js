// Executes an approved plan in small, resumable steps. The UI calls step() repeatedly;
// each call does one bounded unit of work (one create batch, a few links, one copy
// poll, a couple of page rewrites…), saves the ledger and returns progress. All writes
// run as the approving user. Every step is safe to repeat.

import { buildPlan, instanceTitle } from '../core/plan.js';
import { newRunId, transition, PHASE_LABELS } from '../core/run-state.js';
import { rewriteStorage, rewriteTitle, scanStorage } from '../core/storage.js';
import { rewriteAdf, scanAdf } from '../core/adf.js';
import * as jira from '../services/jira.js';
import * as conf from '../services/confluence.js';
import { ApiError } from '../services/http.js';
import * as store from '../services/store.js';
import { readTemplate } from './snapshot.js';

const BATCH = 50;
const LINKS_PER_STEP = 20;
const DESCRIPTIONS_PER_STEP = 10;
const PAGES_PER_STEP = 2;
const CHECK_PAGES_PER_STEP = 5;

export const runLabel = (runId) => `kitrerun-${runId.toLowerCase()}`;

// ---------- preview ----------

export async function preview(epicKey, params, { today } = {}) {
  const snapshot = await readTemplate(epicKey, { rootPageId: params.rootPageId });
  const effective = {
    ...params,
    targetProjectKey: params.targetProjectKey || snapshot.projectKey,
    targetParentPageId: params.targetParentPageId || snapshot.runbook?.parentId || null,
    today,
  };
  const plan = buildPlan(snapshot, effective);
  plan.context = {
    baseUrl: snapshot.baseUrl,
    runbook: snapshot.runbook,
    targetProjectKey: effective.targetProjectKey,
    targetParentPageId: effective.targetParentPageId,
  };

  // Permission pre-flight in the target project.
  if (effective.targetProjectKey) {
    try {
      const perms = await jira.myPermissions(effective.targetProjectKey, ['CREATE_ISSUES', 'LINK_ISSUES', 'EDIT_ISSUES']);
      const missing = Object.entries(perms).filter(([, ok]) => !ok).map(([k]) => k.replace(/_/g, ' ').toLowerCase());
      if (missing.length) plan.errors.push(`You need ${missing.join(', ')} permission in project ${effective.targetProjectKey}.`);
    } catch (e) {
      plan.errors.push(e.message);
    }
  }

  // Copied page titles must be unique in the destination space.
  if (snapshot.runbook && effective.targetParentPageId) {
    try {
      const dest = await conf.getPage(effective.targetParentPageId, 'storage');
      plan.context.targetSpaceId = dest.spaceId;
      plan.context.targetParentTitle = dest.title;
      for (const pg of plan.pages.filter((x) => !x.restricted)) {
        const titles = [...new Set([copiedTitleFor(pg.title, plan.params), pg.newTitle])];
        let clash = null;
        for (const t of titles) if ((await conf.pagesByTitle(dest.spaceId, t)).length) { clash = t; break; }
        if (clash) {
          plan.errors.push(`A page called "${clash}" already exists in the destination space. Use a different instance name.`);
          break;
        }
      }
    } catch (e) {
      plan.errors.push(`The destination page can't be used: ${e.message}`);
    }
  }
  return { plan, snapshot };
}

const copiedTitleFor = (title, params) => instanceTitle(title, params);

// ---------- approve ----------

export async function approve(epicKey, params, expectedDigest, { today } = {}) {
  const { plan, snapshot } = await preview(epicKey, params, { today });
  if (plan.errors.length) return { ok: false, errors: plan.errors };
  if (plan.digest !== expectedDigest) return { ok: false, errors: ['The kit changed since you previewed it. Review the preview again.'], plan };

  const id = newRunId();
  const lock = await store.acquireLock(epicKey, id);
  if (!lock.ok) return { ok: false, errors: [`Run ${lock.lock.runId} is already in progress on this template.`], activeRunId: lock.lock.runId };

  const kit = Object.fromEntries([snapshot.epic, ...snapshot.items].map((it) => [it.key, {
    issueType: it.issueType, subtask: !!it.subtask, priorityId: it.priorityId, labels: it.labels,
    components: it.components, assigneeId: it.assigneeId, description: it.description,
  }]));
  await store.savePlan(id, { plan, kit, startField: snapshot.startField });

  const now = new Date().toISOString();
  const run = {
    id,
    status: 'APPROVED',
    templateKey: epicKey,
    instanceName: plan.params.instanceName,
    planDigest: plan.digest,
    approvedAt: now,
    history: [{ status: 'APPROVED', at: now }],
    ledger: { itemMap: {}, pending: null, failedItems: [], linksDone: 0, descriptionsDone: 0, copy: {}, pageMap: {}, pages: {}, checked: 0 },
    leak: null,
    errors: [],
  };
  await store.saveRun(run);
  await store.recordHistory(run);
  return { ok: true, runId: id };
}

// ---------- step ----------

export async function step(runId) {
  let run = await store.getRun(runId);
  if (!run) throw new Error(`Run ${runId} not found`);
  if (['DONE', 'FAILED', 'ABANDONED'].includes(run.status)) return summarize(run, null);
  const stored = await store.getPlan(runId);
  await store.renewLock(run.templateKey, run.id);

  try {
    switch (run.status) {
      case 'APPROVED': run = transition(run, 'CREATING'); break;
      case 'CREATING': run = await createStep(run, stored); break;
      case 'LINKING': run = await linkStep(run, stored); break;
      case 'COPYING': run = await copyStep(run, stored); break;
      case 'REWRITING': run = await rewriteStep(run, stored); break;
      case 'CHECKING': run = await checkStep(run, stored); break;
      default: throw new Error(`Unexpected run status ${run.status}`);
    }
  } catch (e) {
    run.errors = [...(run.errors || []), { at: new Date().toISOString(), phase: run.status, message: e.message, status: e.status }];
    const retryable = e instanceof ApiError && (e.status === 429 || e.status >= 500);
    if (!retryable && run.errors.filter((x) => x.phase === run.status).length >= 3) {
      run = transition(run, 'FAILED');
      await store.releaseLock(run.templateKey);
    }
  }
  if (run.status === 'DONE' || run.status === 'FAILED') {
    run.final = finalSummary(run, stored);
    await store.saveRun(run);
    await store.recordHistory(run);
    await store.deletePlan(run.id);
  } else {
    await store.saveRun(run);
  }
  return summarize(run, stored);
}

// ---------- phase: create work items ----------

function typeResolver(types) {
  const byName = new Map(types.map((t) => [t.name.toLowerCase(), t]));
  const epicType = types.find((t) => t.hierarchyLevel === 1);
  const subtaskType = types.find((t) => t.subtask || t.hierarchyLevel === -1);
  const standard = types.find((t) => t.hierarchyLevel === 0 && !t.subtask && /task/i.test(t.name)) || types.find((t) => t.hierarchyLevel === 0 && !t.subtask);
  return (item, level) => {
    if (level === 0) return (item.issueType && byName.get(item.issueType.toLowerCase())?.hierarchyLevel === 1 ? byName.get(item.issueType.toLowerCase()) : epicType) || standard;
    const same = item.issueType && byName.get(item.issueType.toLowerCase());
    if (item.subtask) return (same && (same.subtask || same.hierarchyLevel === -1)) ? same : subtaskType;
    return (same && same.hierarchyLevel === 0 && !same.subtask) ? same : standard;
  };
}

function itemFields(planItem, kitItem, ctx, { minimal = false } = {}) {
  const { plan, run, startField, resolveType, componentIds } = ctx;
  const p = plan.params;
  const type = resolveType(kitItem, planItem.level);
  const fields = {
    project: { key: plan.context.targetProjectKey },
    issuetype: { id: type.id },
    summary: planItem.newSummary.slice(0, 254),
    labels: [...(minimal ? [] : (kitItem.labels || []).filter((l) => !l.startsWith('kitrerun'))), runLabel(run.id)],
  };
  if (planItem.parentKey) fields.parent = { key: run.ledger.itemMap[planItem.parentKey] };
  if (planItem.dates.duedate) fields.duedate = planItem.dates.duedate.to;
  if (!minimal && startField && planItem.dates.startdate) fields[startField] = planItem.dates.startdate.to;
  if (planItem.level === 0 && plan.anchor.field === 'startdate' && startField && plan.anchor.to) fields[startField] = plan.anchor.to;
  if (!minimal) {
    if (kitItem.priorityId) fields.priority = { id: kitItem.priorityId };
    const comps = (kitItem.components || []).map((n) => componentIds.get(n.toLowerCase())).filter(Boolean);
    if (comps.length) fields.components = comps.map((id) => ({ id }));
    if (p.keepAssignees && kitItem.assigneeId) fields.assignee = { accountId: kitItem.assigneeId };
  }
  if (kitItem.description) fields.description = rewriteAdf(kitItem.description, { variables: p.variables }).doc;
  return fields;
}

async function createContext(run, stored) {
  const { plan, kit, startField } = stored;
  if (!run.ledger.meta) {
    const [types, components] = await Promise.all([
      jira.createMeta(plan.context.targetProjectKey),
      jira.projectComponents(plan.context.targetProjectKey).catch(() => []),
    ]);
    run.ledger.meta = {
      types: types.map((t) => ({ id: t.id, name: t.name, hierarchyLevel: t.hierarchyLevel, subtask: !!t.subtask })),
      components: components.map((c) => ({ id: c.id, name: c.name })),
    };
  }
  return {
    plan, kit, run, startField,
    resolveType: typeResolver(run.ledger.meta.types),
    componentIds: new Map(run.ledger.meta.components.map((c) => [c.name.toLowerCase(), c.id])),
  };
}

async function reconcilePending(run) {
  // A batch was sent but its result never recorded (e.g. a timeout). Adopt anything that
  // was in fact created before creating it again.
  const created = await jira.findByLabel(runLabel(run.id), ['summary', 'parent']);
  const known = new Set(Object.values(run.ledger.itemMap));
  for (const pending of run.ledger.pending.items) {
    const match = created.find((i) => !known.has(i.key) && i.fields.summary === pending.summary
      && (pending.parentNewKey ? i.fields.parent?.key === pending.parentNewKey : true));
    if (match) { run.ledger.itemMap[pending.key] = match.key; known.add(match.key); }
  }
  run.ledger.pending = null;
}

async function createStep(run, stored) {
  if (run.ledger.pending) await reconcilePending(run);
  const ctx = await createContext(run, stored);
  const { plan } = stored;
  const map = run.ledger.itemMap;
  const failed = new Set(run.ledger.failedItems.map((f) => f.key));
  const ready = plan.items.filter((it) => !map[it.key] && !failed.has(it.key) && (!it.parentKey || map[it.parentKey]));
  const blocked = plan.items.filter((it) => !map[it.key] && !failed.has(it.key) && it.parentKey && failed.has(it.parentKey));
  blocked.forEach((it) => run.ledger.failedItems.push({ key: it.key, reason: 'Its parent could not be created' }));

  if (!ready.length) {
    if (!map[plan.items[0].key]) throw new Error('The new epic could not be created.');
    return transition(run, 'LINKING');
  }
  const level = Math.min(...ready.map((it) => it.level));
  const batch = ready.filter((it) => it.level === level).slice(0, level === 0 ? 1 : BATCH);

  run.ledger.pending = { at: new Date().toISOString(), items: batch.map((it) => ({ key: it.key, summary: it.newSummary.slice(0, 254), parentNewKey: it.parentKey ? map[it.parentKey] : null })) };
  await store.saveRun(run);

  const updates = batch.map((it) => ({
    fields: itemFields(it, stored.kit[it.key], ctx),
    properties: [{ key: 'kitrerun.origin', value: { runId: run.id, templateKey: it.key } }],
  }));
  const res = await jira.bulkCreate(updates);
  const failedIdx = new Map((res.errors || []).map((e) => [e.failedElementNumber, e]));
  let created = 0;
  batch.forEach((it, i) => {
    if (failedIdx.has(i)) return;
    const issue = res.issues?.[created];
    created += 1;
    if (issue?.key) map[it.key] = issue.key;
  });
  run.ledger.pending = null;

  // Retry failures one by one without optional fields (assignee, priority, components…).
  for (const [i, err] of failedIdx) {
    const it = batch[i];
    try {
      const issue = await jira.createIssue(itemFields(it, stored.kit[it.key], ctx, { minimal: true }), [{ key: 'kitrerun.origin', value: { runId: run.id, templateKey: it.key } }]);
      map[it.key] = issue.key;
      run.ledger.degraded = [...(run.ledger.degraded || []), { key: it.key, newKey: issue.key, reason: Object.values(err.elementErrors?.errors || {})[0] || 'Some fields could not be copied' }];
    } catch (e) {
      run.ledger.failedItems.push({ key: it.key, reason: e.message });
    }
  }
  return run;
}

// ---------- phase: links and descriptions ----------

async function linkStep(run, stored) {
  const { plan, kit } = stored;
  const map = run.ledger.itemMap;
  if (run.ledger.linksDone < plan.links.length) {
    const chunk = plan.links.slice(run.ledger.linksDone, run.ledger.linksDone + LINKS_PER_STEP);
    for (const l of chunk) {
      if (map[l.inwardKey] && map[l.outwardKey]) {
        try { await jira.createIssueLink(l.type, map[l.inwardKey], map[l.outwardKey]); } catch (e) {
          run.ledger.linkErrors = [...(run.ledger.linkErrors || []), { ...l, reason: e.message }];
        }
      }
      run.ledger.linksDone += 1;
    }
    return run;
  }
  // Descriptions that mention kit items: rewrite now that every new key is known.
  const templateKeys = new Set(Object.keys(map));
  const needing = plan.items.filter((it) => map[it.key] && kit[it.key]?.description
    && scanAdf(kit[it.key].description, { templateKeys, baseUrl: plan.context.baseUrl }).length);
  if (run.ledger.descriptionsDone < needing.length) {
    for (const it of needing.slice(run.ledger.descriptionsDone, run.ledger.descriptionsDone + DESCRIPTIONS_PER_STEP)) {
      const { doc, report } = rewriteAdf(kit[it.key].description, { keyMap: map, variables: plan.params.variables, baseUrl: plan.context.baseUrl });
      await jira.updateIssue(map[it.key], { description: doc });
      run.ledger.descriptionsDone += 1;
      run.ledger.descriptionRefs = (run.ledger.descriptionRefs || 0)
        + report.filter((r) => r.status === 'rewritten' && r.kind !== 'variable').length;
    }
    return run;
  }
  const hasRunbook = plan.pages.some((p) => !p.restricted) && plan.context.targetParentPageId;
  return transition(run, hasRunbook ? 'COPYING' : 'CHECKING');
}

// ---------- phase: copy the runbook ----------

async function copyStep(run, stored) {
  const { plan } = stored;
  const copy = run.ledger.copy;
  const root = plan.pages[0];
  const expectedRootTitle = copiedTitleFor(root.title, plan.params);

  if (!copy.taskId) {
    if (copy.state === 'sent') {
      // Started before but the task id was never saved: adopt an existing copy, never copy twice.
      const existing = (await conf.children(plan.context.targetParentPageId)).find((p) => p.title === expectedRootTitle);
      if (existing) { copy.newRootId = existing.id; return finishCopy(run, stored); }
    }
    const titleOptions = plan.params.titleSearch && root.title.includes(plan.params.titleSearch)
      ? { search: plan.params.titleSearch, replace: plan.params.instanceName }
      : { prefix: `${plan.params.instanceName}: ` };
    copy.state = 'sent';
    await store.saveRun(run);
    copy.taskId = await conf.copyTree(root.id, plan.context.targetParentPageId, titleOptions);
    copy.startedAt = new Date().toISOString();
    return run;
  }

  const task = await conf.longTask(copy.taskId);
  copy.percent = task.percentageComplete ?? copy.percent;
  if (!task.finished) return run;
  if (!task.successful) {
    const msg = task.messages?.map((m) => m.translation || m.key).join('; ') || 'Confluence could not copy the runbook.';
    throw new ApiError('confluence', 500, msg);
  }
  const created = (await conf.children(plan.context.targetParentPageId)).find((p) => p.title === expectedRootTitle);
  if (!created) throw new Error(`The copied runbook "${expectedRootTitle}" was not found under the destination page.`);
  copy.newRootId = created.id;
  return finishCopy(run, stored);
}

async function finishCopy(run, stored) {
  const { plan } = stored;
  const copy = run.ledger.copy;
  const newTree = await conf.tree(copy.newRootId);
  const newPages = [];
  for (const node of newTree) {
    const page = await conf.tryGetPage(node.id, 'storage');
    if (page) newPages.push({ id: page.id, title: page.title });
  }
  const byTitle = new Map(newPages.map((p) => [p.title, p.id]));
  const readable = plan.pages.filter((p) => !p.restricted);
  readable.forEach((pg, i) => {
    const id = byTitle.get(copiedTitleFor(pg.title, plan.params)) || newPages[i]?.id;
    if (id) run.ledger.pageMap[pg.id] = id;
  });
  copy.copiedCount = newPages.length;
  copy.expectedCount = readable.length;

  const newEpic = run.ledger.itemMap[plan.items[0].key];
  const rootPage = await conf.getPage(copy.newRootId, 'storage');
  try {
    await jira.addRemoteLink(newEpic, conf.pageUrl(plan.context.baseUrl, rootPage), rootPage.title);
  } catch (e) {
    run.ledger.linkErrors = [...(run.ledger.linkErrors || []), { type: 'runbook', reason: e.message }];
  }
  copy.newRootUrl = conf.pageUrl(plan.context.baseUrl, rootPage);
  return transition(run, 'REWRITING');
}

// ---------- phase: rewrite references ----------

async function rewriteStep(run, stored) {
  const { plan } = stored;
  const todo = Object.entries(run.ledger.pageMap).filter(([tid]) => !run.ledger.pages[tid]);
  if (!todo.length) return transition(run, 'CHECKING');

  for (const [templateId, newId] of todo.slice(0, PAGES_PER_STEP)) {
    run.ledger.pages[templateId] = await rewritePage(newId, run, plan);
  }
  return run;
}

async function rewritePage(pageId, run, plan, attempt = 1) {
  const page = await conf.getPage(pageId, 'storage');
  const opts = { keyMap: run.ledger.itemMap, variables: plan.params.variables, baseUrl: plan.context.baseUrl, rewritePlainText: plan.params.rewritePlainText, where: page.title };
  const body = rewriteStorage(page.body?.storage?.value || '', opts);
  const title = rewriteTitle(page.title, opts);
  const changes = [...body.report, ...title.report].filter((r) => r.status === 'rewritten');
  const rewritten = changes.length;
  const references = changes.filter((r) => r.kind !== 'variable').length;
  const result = {
    newPageId: pageId,
    title: title.title,
    rewritten: references,
    changes: rewritten,
    notRewritten: body.report.filter((r) => r.status === 'not-rewritten').length,
    kept: body.report.filter((r) => r.status === 'kept').length,
    flagged: body.report.filter((r) => r.status === 'flagged').length,
  };
  if (!rewritten && title.title === page.title) return { ...result, state: 'unchanged' };
  try {
    await conf.updatePage({
      id: pageId,
      title: title.title,
      storage: body.xml,
      version: (page.version?.number || 1) + 1,
      message: `Kit Rerun ${run.id}: ${references} reference${references === 1 ? '' : 's'} updated`,
    });
    return { ...result, state: 'rewritten' };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && attempt === 1) return rewritePage(pageId, run, plan, 2);
    return { ...result, state: 'failed', reason: e.message };
  }
}

// ---------- phase: leak check ----------

async function checkStep(run, stored) {
  const { plan } = stored;
  const templateKeys = new Set(plan.items.map((i) => i.key));
  run.leak = run.leak || { leaks: 0, details: [], notRewritten: 0, kept: 0, flagged: 0, pagesChecked: 0, itemsChecked: 0 };
  const pageIds = Object.values(run.ledger.pageMap);

  if (run.leak.pagesChecked < pageIds.length) {
    for (const id of pageIds.slice(run.leak.pagesChecked, run.leak.pagesChecked + CHECK_PAGES_PER_STEP)) {
      const page = await conf.getPage(id, 'storage');
      const scan = scanStorage(page.body?.storage?.value || '', {
        templateKeys, baseUrl: plan.context.baseUrl, where: page.title, ignoreKeys: Object.values(run.ledger.itemMap),
      });
      const titleLeaks = [...templateKeys].filter((k) => new RegExp(`(?<![A-Za-z0-9_-])${k}(?![0-9])`, 'i').test(page.title));
      run.leak.leaks += scan.leaks.length + titleLeaks.length;
      run.leak.notRewritten += scan.notRewritten.length;
      run.leak.kept += scan.kept.length;
      run.leak.flagged += scan.flagged.length;
      run.leak.details.push(...scan.leaks.map((l) => ({ page: page.title, kind: l.kind, from: l.from })),
        ...titleLeaks.map((k) => ({ page: page.title, kind: 'title', from: k })),
        ...scan.notRewritten.map((l) => ({ page: page.title, kind: l.kind, from: l.from, note: l.reason })));
      run.leak.pagesChecked += 1;
    }
    return run;
  }

  if (!run.leak.itemsDone) {
    const created = await jira.findByLabel(runLabel(run.id), ['summary', 'description']);
    for (const issue of created) {
      const leaks = scanAdf(issue.fields.description, { templateKeys, baseUrl: plan.context.baseUrl });
      run.leak.leaks += leaks.length;
      run.leak.details.push(...leaks.map((l) => ({ item: issue.key, kind: l.kind, from: l.from })));
    }
    run.leak.itemsChecked = created.length;
    run.leak.itemsDone = true;
    return run;
  }

  const newEpic = run.ledger.itemMap[plan.items[0].key];
  try { await jira.addComment(newEpic, runComment(run, plan)); } catch { /* informational only */ }
  await store.releaseLock(run.templateKey);
  return transition(run, 'DONE');
}

function runComment(run, plan) {
  const created = Object.keys(run.ledger.itemMap).length;
  const pages = Object.keys(run.ledger.pageMap).length;
  const text = `Created by Kit Rerun run ${run.id} from template ${plan.template.epicKey}: ${created} work items re-dated to anchor ${plan.anchor.to}`
    + `${pages ? `, ${pages} runbook pages copied` : ''}. Leak check: ${run.leak.leaks} references to template items remain.`;
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

// ---------- progress summary for the UI ----------

// Compact facts kept on a finished run so its result can be shown after the plan is deleted.
function finalSummary(run, stored) {
  const plan = stored?.plan;
  return {
    totalItems: plan?.items.length || 0,
    totalLinks: plan?.links.length || 0,
    totalPages: Object.keys(run.ledger.pageMap).length || plan?.pages.filter((p) => !p.restricted).length || 0,
    hasRunbook: plan ? plan.pages.some((p) => !p.restricted) : !!f?.hasRunbook,
    baseUrl: plan?.context?.baseUrl || null,
    newEpicKey: plan ? run.ledger.itemMap[plan.items[0].key] || null : null,
  };
}

export function summarize(run, stored) {
  const plan = stored?.plan;
  const f = run.final;
  const totalItems = plan?.items.length || f?.totalItems || 0;
  const totalPages = Object.keys(run.ledger.pageMap).length || plan?.pages.filter((p) => !p.restricted).length || f?.totalPages || 0;
  const pagesRewritten = Object.values(run.ledger.pages).filter((p) => p.state === 'rewritten' || p.state === 'unchanged').length;
  const baseUrl = plan?.context?.baseUrl || f?.baseUrl;
  const newEpicKey = plan ? run.ledger.itemMap[plan.items[0].key] : f?.newEpicKey || null;
  return {
    id: run.id,
    status: run.status,
    phaseLabel: PHASE_LABELS[run.status] || run.status,
    instanceName: run.instanceName,
    templateKey: run.templateKey,
    approvedAt: run.approvedAt,
    planDigest: run.planDigest,
    progress: {
      items: { done: Object.keys(run.ledger.itemMap).length, total: totalItems, failed: run.ledger.failedItems.length },
      links: { done: run.ledger.linksDone, total: plan?.links.length ?? f?.totalLinks ?? 0 },
      copy: { percent: run.ledger.copy.percent ?? null, copied: run.ledger.copy.copiedCount ?? null, expected: run.ledger.copy.expectedCount ?? null, started: !!run.ledger.copy.taskId },
      pages: { done: pagesRewritten, total: totalPages, failed: Object.values(run.ledger.pages).filter((p) => p.state === 'failed').length },
      check: { pages: run.leak?.pagesChecked || 0 },
    },
    hasRunbook: plan ? plan.pages.some((p) => !p.restricted) : !!f?.hasRunbook,
    result: {
      newEpicKey,
      newEpicUrl: newEpicKey && baseUrl ? `${baseUrl}/browse/${newEpicKey}` : null,
      newRunbookUrl: run.ledger.copy.newRootUrl || null,
      // Same scope as the preview's count: runbook pages plus work-item descriptions.
      references: Object.values(run.ledger.pages).reduce((n, p) => n + (p.rewritten || 0), 0) + (run.ledger.descriptionRefs || 0),
      leak: run.leak,
      degraded: run.ledger.degraded || [],
      failedItems: run.ledger.failedItems,
      linkErrors: run.ledger.linkErrors || [],
      pageFailures: Object.values(run.ledger.pages).filter((p) => p.state === 'failed'),
      itemMap: run.ledger.itemMap,
    },
    errors: (run.errors || []).slice(-3),
  };
}

export async function activeRun(epicKey) {
  const lock = await store.currentLock(epicKey);
  if (!lock || Date.parse(lock.expiresAt) < Date.now()) return null;
  const run = await store.getRun(lock.runId);
  return run && !['DONE', 'FAILED', 'ABANDONED'].includes(run.status) ? run.id : null;
}
