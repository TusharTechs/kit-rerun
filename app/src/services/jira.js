import { route } from '@forge/api';
import { jira } from './http.js';

const ITEM_FIELDS = ['summary', 'issuetype', 'parent', 'duedate', 'priority', 'labels', 'components', 'assignee', 'description', 'issuelinks', 'project'];

export async function serverInfo() {
  return (await jira('GET', route`/rest/api/3/serverInfo`)).body;
}

/** Id of the "Start date" date field, if the site has one. */
export async function startDateFieldId() {
  const { body } = await jira('GET', route`/rest/api/3/field`);
  const field = (body || []).find((f) => f.schema?.custom === 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker' && /^start date$/i.test(f.name));
  return field?.id || null;
}

export async function getIssue(key, fields = ITEM_FIELDS) {
  return (await jira('GET', route`/rest/api/3/issue/${key}?fields=${fields.join(',')}`)).body;
}

export async function searchAll(jql, fields, max = 500) {
  const issues = [];
  let nextPageToken;
  do {
    const { body } = await jira('POST', route`/rest/api/3/search/jql`, { jql, fields, maxResults: 100, nextPageToken });
    issues.push(...(body.issues || []));
    nextPageToken = body.nextPageToken;
  } while (nextPageToken && issues.length < max);
  return issues;
}

/** The epic's descendants, level by level (children, then their sub-tasks), up to 3 levels. */
export async function getDescendants(epicKey, extraFields = []) {
  const fields = [...ITEM_FIELDS, ...extraFields];
  const levels = [];
  let parents = [epicKey];
  for (let level = 1; level <= 3 && parents.length; level += 1) {
    const found = [];
    for (let i = 0; i < parents.length; i += 50) {
      const chunk = parents.slice(i, i + 50);
      found.push(...await searchAll(`parent in (${chunk.join(',')}) ORDER BY created ASC`, fields));
    }
    levels.push(found.map((issue) => ({ issue, level })));
    parents = found.map((x) => x.key);
  }
  return levels.flat();
}

/** Confluence page ids linked from an issue via remote links ("Link Confluence page" or URL links). */
export async function linkedPageIds(issueKey, siteBase) {
  const { body } = await jira('GET', route`/rest/api/3/issue/${issueKey}/remotelink`);
  const ids = [];
  for (const link of body || []) {
    const url = link.object?.url || '';
    if (siteBase && !url.startsWith(siteBase)) continue;
    const m = /[?&]pageId=(\d+)/.exec(url) || /\/wiki\/spaces\/[^/]+\/pages\/(\d+)/.exec(url) || /\/pages\/(\d+)/.exec(url);
    if (m) ids.push(m[1]);
  }
  return [...new Set(ids)];
}

export async function createMeta(projectKey) {
  const { body } = await jira('GET', route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=100`);
  return body.issueTypes || body.values || [];
}

export async function projectComponents(projectKey) {
  const { body } = await jira('GET', route`/rest/api/3/project/${projectKey}/components`);
  return body || [];
}

export async function projects() {
  const { body } = await jira('GET', route`/rest/api/3/project/search?maxResults=100&orderBy=name&action=create`);
  return (body.values || []).map((p) => ({ key: p.key, name: p.name, style: p.style, type: p.projectTypeKey }));
}

export async function myPermissions(projectKey, permissions) {
  const { body } = await jira('GET', route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${permissions.join(',')}`);
  return Object.fromEntries(Object.entries(body.permissions || {}).map(([k, v]) => [k, !!v.havePermission]));
}

export async function createIssue(fields, properties = []) {
  return (await jira('POST', route`/rest/api/3/issue`, { fields, properties })).body;
}

/** Bulk create (≤ 50). Returns { issues: [{key}], errors: [...] } in request order. */
export async function bulkCreate(issueUpdates) {
  return (await jira('POST', route`/rest/api/3/issue/bulk`, { issueUpdates }, { okStatuses: [400] })).body;
}

export async function updateIssue(key, fields) {
  await jira('PUT', route`/rest/api/3/issue/${key}?notifyUsers=false`, { fields });
}

export async function createIssueLink(type, inwardKey, outwardKey) {
  await jira('POST', route`/rest/api/3/issueLink`, { type: { name: type }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } });
}

export async function addRemoteLink(issueKey, url, title) {
  await jira('POST', route`/rest/api/3/issue/${issueKey}/remotelink`, { object: { url, title, icon: { url16x16: 'https://www.atlassian.com/favicon.ico', title: 'Confluence' } } });
}

export async function addComment(issueKey, adfBody) {
  await jira('POST', route`/rest/api/3/issue/${issueKey}/comment`, { body: adfBody });
}

export async function findByLabel(label, fields = ['summary', 'parent']) {
  return searchAll(`labels = "${label}" ORDER BY created ASC`, fields);
}
