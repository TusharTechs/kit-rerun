// Creates a realistic sample kit ("store opening") so the app can be tried on a fresh
// site. Everything it creates is labelled `kitrerun-sample` and its summaries/titles
// start with "KIT:" so it is easy to recognise and remove. Split into a Jira part and
// a Confluence part so each call stays well inside the function time limit.

import { addWorkingDays, fromDay, nextWorkingDay, toDay } from '../core/dates.js';
import * as jira from '../services/jira.js';
import * as conf from '../services/confluence.js';

export const SAMPLE_LABEL = 'kitrerun-sample';

// [summary, working-day offset from the opening date, extra calendar days]
const TASKS = [
  ['Sign lease for store {{STORE}}', -40],
  ['Confirm fit-out contractor', -35],
  ['Order fixtures and shelving', -30],
  ['Hire store manager for {{CITY}}', -28],
  ['Set up POS terminals and payment gateway', -20],
  ['Register local trade licence', -18],
  ['Recruit store associates', -15],
  ['Receive opening stock delivery', -10],
  ['Visual merchandising walkthrough', -6, 1], // lands on a Saturday on purpose
  ['Staff training day', -5],
  ['Soft launch for friends and family', -2],
  ['Grand opening event', 0],
  ['Opening-week sales review', 5],
  ['Post-opening retrospective', 10],
];

function openingDate(today) {
  // Opening ~10 weeks out, on a Monday.
  let d = toDay(today) + 70;
  while (new Date(d * 86400000).getUTCDay() !== 1) d += 1;
  return d;
}

const p = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

export async function createSampleIssues(projectKey, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const existing = await jira.searchAll(`project = "${projectKey}" AND labels = "${SAMPLE_LABEL}" AND issuetype in standardIssueTypes() AND summary ~ "KIT Store opening" ORDER BY created ASC`, ['summary', 'issuetype'], 5);
  const existingEpic = existing.find((i) => i.fields.issuetype?.hierarchyLevel === 1);
  if (existingEpic) return { alreadyExists: true, epicKey: existingEpic.key };

  const types = await jira.createMeta(projectKey);
  const epicType = types.find((t) => t.hierarchyLevel === 1);
  const taskType = types.find((t) => t.hierarchyLevel === 0 && !t.subtask && /task/i.test(t.name)) || types.find((t) => t.hierarchyLevel === 0 && !t.subtask);
  const subtaskType = types.find((t) => t.subtask || t.hierarchyLevel === -1);
  if (!epicType || !taskType) throw new Error(`Project ${projectKey} needs an Epic and a Task work type for the sample kit.`);

  const opening = openingDate(today);
  const due = (offset, extra = 0) => fromDay(addWorkingDays(nextWorkingDay(opening), offset) + extra);

  const outside = await jira.createIssue({
    project: { key: projectKey }, issuetype: { id: taskType.id }, labels: [SAMPLE_LABEL],
    summary: 'Head office: brand guidelines (shared, not part of the kit)',
  });

  const epic = await jira.createIssue({
    project: { key: projectKey }, issuetype: { id: epicType.id }, labels: [SAMPLE_LABEL],
    summary: 'KIT: Store opening', duedate: fromDay(opening),
    description: { type: 'doc', version: 1, content: [p('Template for opening a new store. Re-run it with Kit Rerun for every new location.')] },
  });

  const res = await jira.bulkCreate(TASKS.map(([summary, offset, extra]) => ({
    fields: { project: { key: projectKey }, issuetype: { id: taskType.id }, parent: { key: epic.key }, labels: [SAMPLE_LABEL], summary, duedate: due(offset, extra) },
  })));
  const tasks = (res.issues || []).map((i) => i.key);

  if (subtaskType && tasks.length > 4) {
    await jira.bulkCreate([
      { fields: { project: { key: projectKey }, issuetype: { id: subtaskType.id }, parent: { key: tasks[4] }, labels: [SAMPLE_LABEL], summary: 'Test card payments end to end', duedate: due(-19) } },
      { fields: { project: { key: projectKey }, issuetype: { id: subtaskType.id }, parent: { key: tasks[6] }, labels: [SAMPLE_LABEL], summary: 'Schedule associate interviews', duedate: due(-17) } },
    ]);
  }

  if (tasks.length > 7) {
    try { await jira.createIssueLink('Blocks', tasks[0], tasks[1]); } catch { /* link type may differ per site */ }
    await jira.updateIssue(tasks[7], {
      description: { type: 'doc', version: 1, content: [p(`Stock for {{CITY}} arrives after ${tasks[2]} (fixtures) is complete. Escalate to the store manager hired in ${tasks[3]}.`)] },
    });
  }

  return { alreadyExists: false, epicKey: epic.key, taskKeys: tasks, outsideKey: outside.key };
}

function macro(key) {
  return `<ac:structured-macro ac:name="jira" ac:schema-version="1"><ac:parameter ac:name="key">${key}</ac:parameter></ac:structured-macro>`;
}
function jqlTable(jql) {
  return `<ac:structured-macro ac:name="jira" ac:schema-version="1"><ac:parameter ac:name="jqlQuery">${jql}</ac:parameter><ac:parameter ac:name="maximumIssues">20</ac:parameter></ac:structured-macro>`;
}

export async function createSampleRunbook({ epicKey, taskKeys, outsideKey, spaceId, parentPageId }) {
  const { baseUrl } = await jira.serverInfo();
  const t = taskKeys;
  const browse = (k) => `${baseUrl}/browse/${k}`;
  const parentId = parentPageId || (await conf.space(spaceId)).homepageId;

  const root = await conf.createPage({
    spaceId, parentId, title: 'KIT: Store {{STORE}} opening runbook',
    storage: `<h2>Opening store {{STORE}} in {{CITY}}</h2>
<p>This runbook is the single source of truth for the opening. Work items live in Jira under ${epicKey}.</p>
<h3>Critical path</h3>${jqlTable(`parent = ${epicKey} ORDER BY duedate ASC`)}
<h3>Before you sign anything</h3><p>Lease status:</p>${macro(t[0])}
<p>The fit-out contractor is confirmed in <a href="${browse(t[1])}">${t[1]}</a>, and the store manager search is tracked in <a href="${browse(t[3])}" data-card-appearance="inline">${browse(t[3])}</a>.</p>
<h3>Payments</h3><p>POS setup is ${t[4]}. Use this when you file the ticket with the payment provider:</p>
<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[Reference: store {{STORE}} / ${t[4]}]]></ac:plain-text-body></ac:structured-macro>
<p>Brand rules for signage are in <a href="${browse(outsideKey)}">${outsideKey}</a> (owned by head office, shared across all stores).</p>`,
  });

  const children = [
    ['KIT: Supplier checklist', `<p>Everything that has to arrive before opening:</p>${jqlTable(`issue in linkedIssues(&quot;${t[0]}&quot;) OR key in (${t[2]}, ${t[7]})`)}
<p><a href="${browse(t[7])}" data-card-appearance="block">${browse(t[7])}</a></p>`],
    ['KIT: Staffing plan for {{STORE}}', `<p>Hiring for {{CITY}}:</p>${macro(t[3])}${macro(t[6])}<p>Training is booked in <a href="${browse(t[9])}">${t[9]}</a>.</p>`],
    ['KIT: Launch-day checklist', `<p>Soft launch (${t[10]}) comes two working days before the grand opening, ${t[11]}.</p>
<p><a href="${baseUrl}/issues/?jql=${encodeURIComponent(`key in (${t[10]}, ${t[11]})`)}">Open both in Jira</a></p>`],
    ['KIT: Post-opening review', `<p>Review the first week with ${t[12]} and close out ${t[13]}. Parent epic: ${epicKey}.</p>`],
  ];
  const childIds = [];
  for (const [title, storage] of children) childIds.push((await conf.createPage({ spaceId, parentId: root.id, title, storage })).id);

  for (const id of [root.id, ...childIds]) { try { await conf.addLabel(id, SAMPLE_LABEL); } catch { /* labels are cosmetic */ } }
  await jira.addRemoteLink(epicKey, conf.pageUrl(baseUrl, root), root.title);
  return { rootPageId: root.id, pageIds: childIds, rootUrl: conf.pageUrl(baseUrl, root) };
}
