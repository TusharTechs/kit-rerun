// Reads everything a run needs from Jira and Confluence, as the signed-in user, and
// returns the plain snapshot consumed by core/plan.js.

import * as jira from '../services/jira.js';
import * as conf from '../services/confluence.js';

export async function readTemplate(epicKey, { rootPageId } = {}) {
  const [{ baseUrl }, startField] = await Promise.all([jira.serverInfo(), jira.startDateFieldId()]);
  const extra = startField ? [startField] : [];
  const epicIssue = await jira.getIssue(epicKey, ['summary', 'issuetype', 'duedate', 'description', 'project', 'labels', 'priority', 'components', 'assignee', ...extra]);
  const descendants = await jira.getDescendants(epicKey, extra);

  const toItem = ({ issue, level }) => ({
    key: issue.key,
    parentKey: issue.fields.parent?.key || epicKey,
    level,
    summary: issue.fields.summary,
    issueType: issue.fields.issuetype?.name,
    subtask: !!issue.fields.issuetype?.subtask,
    duedate: issue.fields.duedate || null,
    startdate: startField ? issue.fields[startField] || null : null,
    priorityId: issue.fields.priority?.id || null,
    labels: issue.fields.labels || [],
    components: (issue.fields.components || []).map((c) => c.name),
    assigneeId: issue.fields.assignee?.accountId || null,
    description: issue.fields.description || null,
  });

  const items = descendants.map(toItem);
  const links = [];
  for (const { issue } of descendants) {
    for (const link of issue.fields.issuelinks || []) {
      if (link.outwardIssue) links.push({ type: link.type?.name, inwardKey: issue.key, outwardKey: link.outwardIssue.key });
    }
  }

  let rootId = rootPageId || null;
  let linkedPages = [];
  if (!rootId) {
    linkedPages = await jira.linkedPageIds(epicKey, baseUrl);
    rootId = linkedPages[0] || null;
  }

  const pages = [];
  let root = null;
  if (rootId) {
    const status = await conf.status();
    if (status.connected) {
      for (const node of await conf.tree(rootId)) {
        const page = await conf.tryGetPage(node.id);
        if (!page) {
          pages.push({ id: node.id, title: '(no access)', parentId: node.parentId, restricted: true });
          continue;
        }
        if (!root) root = page;
        pages.push({
          id: page.id, title: page.title, parentId: page.parentId, spaceId: page.spaceId,
          storage: page.body?.storage?.value || '', version: page.version?.number,
        });
      }
    }
  }

  return {
    baseUrl,
    startField,
    projectKey: epicIssue.fields.project?.key,
    epic: {
      key: epicIssue.key,
      summary: epicIssue.fields.summary,
      issueType: epicIssue.fields.issuetype?.name,
      duedate: epicIssue.fields.duedate || null,
      startdate: startField ? epicIssue.fields[startField] || null : null,
      priorityId: epicIssue.fields.priority?.id || null,
      labels: epicIssue.fields.labels || [],
      components: (epicIssue.fields.components || []).map((c) => c.name),
      assigneeId: epicIssue.fields.assignee?.accountId || null,
      description: epicIssue.fields.description || null,
    },
    items,
    links,
    pages,
    runbook: root ? { id: root.id, title: root.title, spaceId: root.spaceId, parentId: root.parentId } : null,
    linkedPageIds: linkedPages,
  };
}
