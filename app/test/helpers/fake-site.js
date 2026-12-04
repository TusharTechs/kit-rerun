// In-memory stand-in for Jira, Confluence and Forge storage, used to drive the runner
// through whole runs and injected failures without a live site.

export const BASE = 'https://example.atlassian.net';

export function createFakeSite() {
  const site = {
    issues: new Map(),
    pages: new Map(),
    kv: new Map(),
    links: [],
    remoteLinks: [],
    comments: [],
    nextIssue: 100,
    nextPage: 9000,
    tasks: new Map(),
    faults: {},
    calls: { bulkCreate: 0, copyTree: 0, updatePage: 0 },
  };

  const addIssue = (fields) => {
    const key = fields.key || `NEW-${site.nextIssue++}`;
    site.issues.set(key, { key, fields: { labels: [], ...fields } });
    return key;
  };
  const addPage = (page) => {
    const id = page.id || String(site.nextPage++);
    site.pages.set(id, { version: 1, spaceId: 'S1', ...page, id });
    return id;
  };

  // Template kit: epic KIT-1, two tasks, one sub-task, a link, a two-page runbook.
  addIssue({ key: 'KIT-1', summary: 'KIT: Store opening', issuetype: { name: 'Epic', hierarchyLevel: 1 }, duedate: '2027-02-15', project: { key: 'KIT' } });
  addIssue({ key: 'KIT-2', summary: 'Sign lease for {{STORE}}', issuetype: { name: 'Task', hierarchyLevel: 0 }, parent: { key: 'KIT-1' }, duedate: '2027-01-18', assignee: { accountId: 'u-gone' } });
  addIssue({ key: 'KIT-3', summary: 'Hire manager', issuetype: { name: 'Task', hierarchyLevel: 0 }, parent: { key: 'KIT-1' }, duedate: '2027-01-25',
    issuelinks: [{ type: { name: 'Blocks' }, outwardIssue: { key: 'KIT-2' } }],
    description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'After KIT-2 in {{CITY}}' }] }] } });
  addIssue({ key: 'KIT-4', summary: 'Interview candidates', issuetype: { name: 'Sub-task', hierarchyLevel: -1, subtask: true }, parent: { key: 'KIT-3' }, duedate: '2027-01-20' });
  addPage({ id: '500', title: 'Home', parentId: null, storage: '<p>Space home</p>' });
  addPage({ id: '501', title: 'KIT: Store {{STORE}} runbook', parentId: '500', storage: `<p>Epic KIT-1</p><ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">KIT-2</ac:parameter></ac:structured-macro><p><a href="${BASE}/browse/KIT-3">KIT-3</a> in {{CITY}}</p>` });
  addPage({ id: '502', title: 'KIT: Checklist', parentId: '501', storage: '<ac:structured-macro ac:name="jira"><ac:parameter ac:name="jqlQuery">parent = KIT-1</ac:parameter></ac:structured-macro>' });
  site.remoteLinks.push({ issueKey: 'KIT-1', url: `${BASE}/wiki/pages/viewpage.action?pageId=501` });

  const childrenOf = (id) => [...site.pages.values()].filter((p) => p.parentId === id);

  const jira = {
    serverInfo: async () => ({ baseUrl: BASE }),
    startDateFieldId: async () => null,
    getIssue: async (key) => site.issues.get(key),
    getDescendants: async (epicKey) => {
      const out = [];
      let parents = [epicKey];
      for (let level = 1; level <= 3 && parents.length; level += 1) {
        const found = [...site.issues.values()].filter((i) => parents.includes(i.fields.parent?.key) && !String(i.key).startsWith('NEW-'));
        out.push(...found.map((issue) => ({ issue, level })));
        parents = found.map((i) => i.key);
      }
      return out;
    },
    linkedPageIds: async (key) => site.remoteLinks.filter((l) => l.issueKey === key).map((l) => /pageId=(\d+)/.exec(l.url)?.[1]).filter(Boolean),
    createMeta: async () => [
      { id: '10000', name: 'Epic', hierarchyLevel: 1 },
      { id: '10001', name: 'Task', hierarchyLevel: 0 },
      { id: '10002', name: 'Sub-task', hierarchyLevel: -1, subtask: true },
    ],
    projectComponents: async () => [],
    myPermissions: async () => ({ CREATE_ISSUES: true, LINK_ISSUES: true, EDIT_ISSUES: true }),
    bulkCreate: async (updates) => {
      site.calls.bulkCreate += 1;
      const issues = [];
      const errors = [];
      updates.forEach((u, i) => {
        if (site.faults.rejectAssignee && u.fields.assignee) {
          errors.push({ failedElementNumber: i, elementErrors: { errors: { assignee: 'User cannot be assigned' } } });
          return;
        }
        issues.push({ key: addIssue({ ...u.fields, origin: u.properties?.[0]?.value }) });
      });
      if (site.faults.timeoutAfterBulkCreate) { site.faults.timeoutAfterBulkCreate = false; throw new Error('Gateway timeout'); }
      return { issues, errors };
    },
    createIssue: async (fields) => ({ key: addIssue(fields) }),
    updateIssue: async (key, fields) => { Object.assign(site.issues.get(key).fields, fields); },
    createIssueLink: async (type, inwardKey, outwardKey) => { site.links.push({ type, inwardKey, outwardKey }); },
    addRemoteLink: async (issueKey, url) => { site.remoteLinks.push({ issueKey, url }); },
    addComment: async (issueKey, body) => { site.comments.push({ issueKey, body }); },
    findByLabel: async (label) => [...site.issues.values()].filter((i) => (i.fields.labels || []).includes(label)),
    projects: async () => [{ key: 'KIT', name: 'Kit' }],
  };

  const page = (id) => {
    const p = site.pages.get(String(id));
    return p && { id: p.id, title: p.title, parentId: p.parentId, spaceId: p.spaceId, version: { number: p.version }, body: { storage: { value: p.storage } }, _links: { webui: `/spaces/S/pages/${p.id}` } };
  };

  const conf = {
    status: async () => ({ connected: true }),
    getPage: async (id) => page(id),
    tryGetPage: async (id) => (site.faults.restricted === String(id) ? null : page(id)),
    children: async (id) => childrenOf(String(id)).map((p) => ({ id: p.id, title: p.title })),
    tree: async (rootId) => {
      const ids = [String(rootId)];
      for (let i = 0; i < ids.length; i += 1) ids.push(...childrenOf(ids[i]).map((p) => p.id));
      return ids.map((id) => ({ id, parentId: site.pages.get(id).parentId }));
    },
    pagesByTitle: async (spaceId, title) => [...site.pages.values()].filter((p) => p.title === title),
    copyTree: async (rootId, destId, titleOptions) => {
      site.calls.copyTree += 1;
      const rename = (t) => (titleOptions.search ? t.split(titleOptions.search).join(titleOptions.replace) : `${titleOptions.prefix}${t}`);
      const copy = (srcId, parentId) => {
        const src = site.pages.get(srcId);
        const id = addPage({ title: rename(src.title), parentId, storage: src.storage });
        childrenOf(srcId).filter((c) => !c.copyOf).forEach((c) => copy(c.id, id));
        site.pages.get(id).copyOf = srcId;
        return id;
      };
      copy(String(rootId), String(destId));
      const taskId = `T${site.calls.copyTree}`;
      site.tasks.set(taskId, { polls: 0 });
      if (site.faults.timeoutAfterCopy) { site.faults.timeoutAfterCopy = false; throw new Error('Gateway timeout'); }
      return taskId;
    },
    longTask: async (id) => {
      const t = site.tasks.get(id);
      t.polls += 1;
      return { finished: t.polls >= 2, successful: true, percentageComplete: t.polls >= 2 ? 100 : 50 };
    },
    updatePage: async ({ id, title, storage, version }) => {
      site.calls.updatePage += 1;
      const p = site.pages.get(String(id));
      if (version !== p.version + 1) { const e = new Error('Version conflict'); e.status = 409; throw e; }
      Object.assign(p, { title, storage, version });
    },
    pageUrl: (base, p) => `${base}/wiki/pages/${p.id}`,
  };

  const store = {
    getRun: async (id) => site.kv.get(`run:${id}`),
    saveRun: async (run) => site.kv.set(`run:${run.id}`, structuredClone(run)),
    savePlan: async (id, plan) => site.kv.set(`plan:${id}`, structuredClone(plan)),
    getPlan: async (id) => structuredClone(site.kv.get(`plan:${id}`)),
    deletePlan: async (id) => site.kv.delete(`plan:${id}`),
    acquireLock: async (key, runId) => {
      const cur = site.kv.get(`lock:${key}`);
      if (cur && cur.runId !== runId) return { ok: false, lock: cur };
      site.kv.set(`lock:${key}`, { runId, expiresAt: new Date(Date.now() + 1e6).toISOString() });
      return { ok: true };
    },
    renewLock: async () => ({ ok: true }),
    releaseLock: async (key) => site.kv.delete(`lock:${key}`),
    currentLock: async (key) => site.kv.get(`lock:${key}`),
    recordHistory: async () => {},
    history: async () => [],
  };

  return { site, jira, conf, store };
}
