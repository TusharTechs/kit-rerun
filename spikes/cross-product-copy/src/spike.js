// Kit Rerun — day-1 spike test library. Throwaway code: answers whether a Jira-required,
// Confluence-optional Forge app can (G1) read+write Confluence, (G2) copy a page tree,
// (G3) rewrite Jira references that still render, (G4) bulk-create an epic hierarchy.
// Every step returns raw statuses and trimmed bodies so results can be recorded as evidence.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

const trim = (s, n = 1500) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + `…[+${s.length - n} chars]` : s);
const now = () => Date.now();

async function call(who, product, r, opts = {}) {
  const t0 = now();
  const actor = who === 'user' ? api.asUser() : api.asApp();
  const fn = product === 'confluence' ? actor.requestConfluence : actor.requestJira;
  let res;
  try {
    res = await fn.call(actor, r, {
      ...opts,
      headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    });
  } catch (e) {
    return { ok: false, status: 'THROWN', error: String(e && (e.message || e)), ms: now() - t0 };
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* not json */ }
  return { ok: res.ok, status: res.status, ms: now() - t0, json, text: json ? undefined : trim(text, 800) };
}

const summary = (r) => ({ ok: r.ok, status: r.status, ms: r.ms, error: r.error, body: r.json ? trim(JSON.stringify(r.json), 1200) : r.text });

// ---------- step: reach ----------
export async function reach(who) {
  const conf = await call(who, 'confluence', route`/wiki/api/v2/spaces?limit=10`);
  const jira = await call(who, 'jira', route`/rest/api/3/project/search?maxResults=20`);
  const info = await call(who, 'jira', route`/rest/api/3/serverInfo`);
  return {
    step: 'reach', who,
    confluenceSpaces: summary(conf),
    spaces: conf.json?.results?.map((s) => ({ id: s.id, key: s.key, name: s.name, type: s.type })) ?? null,
    jiraProjects: summary(jira),
    projects: jira.json?.values?.map((p) => ({ key: p.key, name: p.name, style: p.style, type: p.projectTypeKey })) ?? null,
    baseUrl: info.json?.baseUrl ?? null,
  };
}

// ---------- step: seed ----------
function page(title, xml) { return { title, xml }; }

function fixtures(base, k, epic, outsideKey) {
  // k = array of child keys (k[0]..), epic = epic key
  const jiraMacro = (key) => `<ac:structured-macro ac:name="jira" ac:schema-version="1"><ac:parameter ac:name="key">${key}</ac:parameter></ac:structured-macro>`;
  const jqlMacro = (jql) => `<ac:structured-macro ac:name="jira" ac:schema-version="1"><ac:parameter ac:name="jqlQuery">${jql}</ac:parameter><ac:parameter ac:name="maximumIssues">20</ac:parameter></ac:structured-macro>`;
  return [
    page('KIT: Store {{STORE}} opening runbook', `
<h2>Runbook for {{STORE}} ({{CITY}})</h2>
<p>R1 single-issue macro:</p>${jiraMacro(k[0])}
<p>R2 JQL table:</p>${jqlMacro(`parent = ${epic} ORDER BY duedate`)}
<p>R3 JQL with function: </p>${jqlMacro(`issue in linkedIssues(&quot;${k[1]}&quot;) OR key in (${k[2]}, ${k[3]})`)}
<p>R4 hyperlink: <a href="${base}/browse/${k[4]}">${k[4]} task</a></p>
<p>R5 inline card: <a href="${base}/browse/${k[5]}" data-card-appearance="inline">${base}/browse/${k[5]}</a></p>
<p>R7 plain text: see ${k[6]}</p>
<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[R8 code block ${k[7]}]]></ac:plain-text-body></ac:structured-macro>
<p>R11 outside the kit: <a href="${base}/browse/${outsideKey}">${outsideKey}</a></p>`),
    page('KIT: Supplier checklist', `<p>R6 block card:</p><p><a href="${base}/browse/${k[8]}" data-card-appearance="block">${base}/browse/${k[8]}</a></p>${jiraMacro(k[9])}`),
    page('KIT: Staffing plan for {{STORE}}', `<p>Owner task ${jiraMacro(k[10])}</p><p>{{CITY}} hiring via <a href="${base}/browse/${k[11]}">${k[11]}</a></p>`),
    page('KIT: Launch-day checklist', `<p>R9 see sibling page "KIT: Supplier checklist".</p>${jiraMacro(k[12])}`),
    page('KIT: Post-opening review', `<p>Review ${k[13]} and ${epic}.</p>`),
  ];
}

export async function seed(who, params) {
  const t0 = now();
  const out = { step: 'seed', who, notes: [] };
  const projectKey = params.projectKey;
  const spaceKey = params.spaceKey;
  if (!projectKey || !spaceKey) return { ...out, error: 'need projectKey and spaceKey (run step=reach to list them)' };

  const info = await call(who, 'jira', route`/rest/api/3/serverInfo`);
  const base = info.json?.baseUrl;
  const types = await call(who, 'jira', route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const list = types.json?.issueTypes || types.json?.values || [];
  const epicT = list.find((t) => t.hierarchyLevel === 1) || list.find((t) => /epic/i.test(t.name));
  const stdT = list.find((t) => t.hierarchyLevel === 0 && !t.subtask && /task/i.test(t.name)) || list.find((t) => t.hierarchyLevel === 0 && !t.subtask);
  const subT = list.find((t) => t.subtask || t.hierarchyLevel === -1);
  out.issueTypes = { epic: epicT?.name, standard: stdT?.name, subtask: subT?.name, createmeta: summary(types).status };
  if (!epicT || !stdT) return { ...out, error: 'project lacks an epic-level or standard issue type', createmeta: summary(types) };

  const anchor = new Date('2027-02-15T00:00:00Z');
  const day = (off) => new Date(anchor.getTime() + off * 86400000).toISOString().slice(0, 10);

  // 1 epic
  const ep = await call(who, 'jira', route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields: { project: { key: projectKey }, issuetype: { id: epicT.id }, summary: 'KIT: Store opening (spike template)', duedate: day(0) } }) });
  out.epicCreate = summary(ep);
  const epicKey = ep.json?.key;
  if (!epicKey) return out;

  // 14 children in ONE bulk call (G4)
  const offsets = [-35, -30, -28, -21, -21, -14, -12, -10, -7, -6, -5, -3, -1, 2]; // includes weekend dates
  const tb = now();
  const bulk = await call(who, 'jira', route`/rest/api/3/issue/bulk`, {
    method: 'POST',
    body: JSON.stringify({ issueUpdates: offsets.map((o, i) => ({ fields: { project: { key: projectKey }, issuetype: { id: stdT.id }, summary: `KIT task ${i + 1} (T${o >= 0 ? '+' : ''}${o})`, duedate: day(o), parent: { key: epicKey } } })) }),
  });
  out.bulkCreate = { ...summary(bulk), ms: now() - tb };
  const childKeys = (bulk.json?.issues || []).map((x) => x.key);
  out.childKeys = childKeys;

  // 2 subtasks
  if (subT && childKeys.length > 1) {
    const sub = await call(who, 'jira', route`/rest/api/3/issue/bulk`, {
      method: 'POST',
      body: JSON.stringify({ issueUpdates: [0, 1].map((i) => ({ fields: { project: { key: projectKey }, issuetype: { id: subT.id }, summary: `KIT subtask ${i + 1}`, parent: { key: childKeys[i] }, duedate: day(offsets[i] + 1) } })) }),
    });
    out.subtaskCreate = summary(sub);
    out.subtaskKeys = (sub.json?.issues || []).map((x) => x.key);
  }
  const outside = await call(who, 'jira', route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields: { project: { key: projectKey }, issuetype: { id: stdT.id }, summary: 'Outside-the-kit issue (must not be rewritten)' } }) });
  const outsideKey = outside.json?.key || 'OUT-1';
  out.outsideKey = outsideKey;

  // Confluence tree
  const sp = await call(who, 'confluence', route`/wiki/api/v2/spaces?keys=${spaceKey}`);
  const spaceId = sp.json?.results?.[0]?.id;
  out.space = { status: sp.status, spaceId, homepageId: sp.json?.results?.[0]?.homepageId };
  if (!spaceId) { out.error = 'space not found / not readable'; out.spaceResp = summary(sp); return out; }

  const pages = fixtures(base, childKeys.length >= 14 ? childKeys : [...childKeys, ...Array(14).fill(epicKey)], epicKey, outsideKey);
  const created = [];
  let rootId = null;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const body = { spaceId, status: 'current', title: `${p.title} [${epicKey}]`, body: { representation: 'storage', value: p.xml } };
    if (i === 0 && out.space.homepageId) body.parentId = out.space.homepageId;
    if (i > 0) body.parentId = rootId;
    const r = await call(who, 'confluence', route`/wiki/api/v2/pages`, { method: 'POST', body: JSON.stringify(body) });
    created.push({ title: body.title, ...summary(r), id: r.json?.id });
    if (i === 0) rootId = r.json?.id;
    if (!r.ok && i === 0) break;
  }
  out.pages = created;
  out.rootId = rootId;

  // link epic -> root page (remote link)
  if (rootId) {
    const rl = await call(who, 'jira', route`/rest/api/3/issue/${epicKey}/remotelink`, { method: 'POST', body: JSON.stringify({ object: { url: `${base}/wiki/pages/viewpage.action?pageId=${rootId}`, title: 'Kit runbook (spike)' } }) });
    out.remoteLink = summary(rl);
  }
  out.ms = now() - t0;
  await kvs.set('seed', { epicKey, childKeys, subtaskKeys: out.subtaskKeys || [], outsideKey, rootId, spaceId, spaceKey, projectKey, base, at: new Date().toISOString(), who });
  return out;
}

// ---------- step: copy (G2) ----------
export async function copy(who, params) {
  const s = (await kvs.get('seed')) || {};
  const rootId = params.rootId || s.rootId;
  const destId = params.destId || (await call(who, 'confluence', route`/wiki/api/v2/spaces/${s.spaceId}`)).json?.homepageId;
  if (!rootId || !destId) return { step: 'copy', error: 'need rootId/destId (seed first)', rootId, destId };
  const t0 = now();
  const req = {
    copyAttachments: false, copyPermissions: false, copyProperties: false, copyLabels: true, copyCustomContents: false,
    destinationPageId: String(destId),
    titleOptions: { search: 'KIT', replace: params.replace || `Store 212 run ${new Date().toISOString().slice(11, 19).replace(/:/g, '')}` },
  };
  const r = await call(who, 'confluence', route`/wiki/rest/api/content/${rootId}/pagehierarchy/copy`, { method: 'POST', body: JSON.stringify(req) });
  const out = { step: 'copy', who, request: req, start: summary(r) };
  const taskId = r.json?.id || r.json?.taskId;
  if (!taskId) return out;
  out.taskId = taskId;
  const polls = [];
  await kvs.set('copytask', { taskId, rootId, destId });
  for (let i = 0; i < 8; i++) {
    await new Promise((res) => setTimeout(res, 2000));
    const p = await call(who, 'confluence', route`/wiki/rest/api/longtask/${taskId}`);
    polls.push({ status: p.status, pct: p.json?.percentageComplete, finished: p.json?.finished, successful: p.json?.successful });
    if (p.json?.finished) { out.final = summary(p); out.finalJson = p.json; break; }
  }
  out.polls = polls;
  out.ms = now() - t0;
  if (!out.final) { out.note = 'copy still running; call step=poll'; return out; }
  return { ...out, ...(await locateCopy(who, s, rootId, destId)) };
}

export async function poll(who) {
  const s = (await kvs.get('seed')) || {};
  const t = (await kvs.get('copytask')) || {};
  if (!t.taskId) return { step: 'poll', error: 'no copy task' };
  const p = await call(who, 'confluence', route`/wiki/rest/api/longtask/${t.taskId}`);
  const out = { step: 'poll', taskId: t.taskId, task: summary(p), finished: p.json?.finished };
  if (p.json?.finished) Object.assign(out, await locateCopy(who, s, t.rootId, t.destId));
  return out;
}


async function subtree(who, id) {
  // BFS via /children (descendants endpoint may be unavailable); returns [{id,title}] excluding root
  const out = []; const queue = [id]; const statuses = [];
  while (queue.length && out.length < 200) {
    const cur = queue.shift();
    const r = await call(who, 'confluence', route`/wiki/api/v2/pages/${cur}/children?limit=250`);
    statuses.push(r.status);
    for (const p of r.json?.results || []) { out.push({ id: p.id, title: p.title }); queue.push(p.id); }
  }
  return { pages: out, statuses };
}

async function locateCopy(who, s, rootId, destId) {
  const out = {};
  // find the copied root by title under dest
  const kids = await call(who, 'confluence', route`/wiki/api/v2/pages/${destId}/children?limit=250`);
  const copiedRoot = (kids.json?.results || []).find((p) => /Store 212/.test(p.title) && new RegExp(s.epicKey || 'x').test(p.title));
  out.copiedRoot = copiedRoot ? { id: copiedRoot.id, title: copiedRoot.title } : null;
  if (copiedRoot) {
    const dc = await subtree(who, copiedRoot.id);
    const ds = await subtree(who, rootId);
    const descTry = await call(who, 'confluence', route`/wiki/api/v2/pages/${rootId}/descendants?limit=250`);
    out.descendantsEndpoint = { status: descTry.status, count: (descTry.json?.results || []).length };
    out.copiedDescendants = dc.pages; out.copiedChildStatuses = dc.statuses;
    out.sourceDescendants = ds.pages.length; out.sourceList = ds.pages;
    await kvs.set('copy', { copiedRootId: copiedRoot.id, ids: [copiedRoot.id, ...out.copiedDescendants.map((d) => d.id)] });
  }
  return out;
}

// ---------- step: capture (fixtures) ----------
export async function capture(who, params) {
  const c = (await kvs.get('copy')) || {};
  const s = (await kvs.get('seed')) || {};
  const which = params.which === 'source' ? 'source' : 'copy';
  let ids = which === 'copy' ? c.ids || [] : [s.rootId];
  if (which === 'source' && s.rootId) {
    ids = [s.rootId, ...(await subtree(who, s.rootId)).pages.map((p) => p.id)];
  }
  if (params.pageId) ids = [params.pageId];
  const pages = [];
  for (const id of ids) {
    const r = await call(who, 'confluence', route`/wiki/api/v2/pages/${id}?body-format=storage`);
    pages.push({ id, status: r.status, title: r.json?.title, version: r.json?.version?.number, storage: r.json?.body?.storage?.value });
  }
  return { step: 'capture', which, who, pages };
}

// ---------- step: rewrite (G3) ----------
function rewriteStorage(xml, map) {
  // token-level: only exact keys in map; inside jira macro params, /browse/ hrefs and text. Unmatched keys untouched.
  const keys = Object.keys(map).sort((a, b) => b.length - a.length);
  if (!keys.length) return { xml, hits: [] };
  const re = new RegExp(`(?<![A-Z0-9_-])(${keys.map((k) => k.replace(/[-]/g, '\\-')).join('|')})(?![0-9])`, 'g');
  const hits = [];
  const out = xml.replace(re, (m, k, off) => { hits.push({ key: k, at: off, ctx: xml.slice(Math.max(0, off - 40), off + 20) }); return map[k]; });
  return { xml: out, hits };
}

export async function rewrite(who, params) {
  const s = (await kvs.get('seed')) || {};
  const c = (await kvs.get('copy')) || {};
  const pageId = params.pageId || c.copiedRootId;
  if (!pageId) return { step: 'rewrite', error: 'need pageId or a completed copy' };
  // create real target issues to map onto (the 'new kit run' items), one per referenced key in the root page
  const tgtProject = params.projectKey || s.projectKey;
  const g = await call(who, 'confluence', route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
  const xml = g.json?.body?.storage?.value || '';
  const referenced = [...new Set((xml.match(new RegExp(`\\b${s.projectKey}-\\d+\\b`, 'g')) || []))].filter((k) => k !== s.outsideKey);
  const types = await call(who, 'jira', route`/rest/api/3/issue/createmeta/${tgtProject}/issuetypes`);
  const stdT = (types.json?.issueTypes || types.json?.values || []).find((t) => t.hierarchyLevel === 0 && !t.subtask);
  const bulk = await call(who, 'jira', route`/rest/api/3/issue/bulk`, {
    method: 'POST', body: JSON.stringify({ issueUpdates: referenced.map((k) => ({ fields: { project: { key: tgtProject }, issuetype: { id: stdT.id }, summary: `NEW RUN copy of ${k} (Store 212)` } })) }),
  });
  const newKeys = (bulk.json?.issues || []).map((x) => x.key);
  const map = Object.fromEntries(referenced.map((k, i) => [k, newKeys[i]]).filter(([, v]) => v));
  let { xml: nx, hits } = rewriteStorage(xml, map);
  nx = nx.replace(/\{\{STORE\}\}/g, '212').replace(/\{\{CITY\}\}/g, 'Pune');
  const title = (g.json?.title || '').replace(/\{\{STORE\}\}/g, '212');
  const put = await call(who, 'confluence', route`/wiki/api/v2/pages/${pageId}`, {
    method: 'PUT',
    body: JSON.stringify({ id: String(pageId), status: 'current', title, body: { representation: 'storage', value: nx }, version: { number: (g.json?.version?.number || 1) + 1, message: 'Kit Rerun spike rewrite' } }),
  });
  // render check: server-side rendered view
  const view = await call(who, 'confluence', route`/wiki/api/v2/pages/${pageId}?body-format=view`);
  const viewHtml = view.json?.body?.view?.value || '';
  const exportView = await call(who, 'confluence', route`/wiki/api/v2/pages/${pageId}?body-format=export_view`);
  const ev = exportView.json?.body?.export_view?.value || '';
  const leak = referenced.filter((k) => new RegExp(`\\b${k}\\b`).test(nx));
  return {
    step: 'rewrite', who, pageId, map, hits: hits.length, hitSample: hits.slice(0, 12),
    bulkTargets: summary(bulk), get: g.status, put: summary(put),
    leakCheckRemainingOldKeys: leak,
    outsideKeptIntact: s.outsideKey ? nx.includes(s.outsideKey) : null,
    viewStatus: view.status,
    viewMentionsNewKeys: newKeys.filter((k) => viewHtml.includes(k)),
    viewMentionsOldKeys: referenced.filter((k) => new RegExp(`\\b${k}\\b`).test(viewHtml)),
    viewHtmlSample: trim(viewHtml, 2500),
    exportViewStatus: exportView.status,
    exportViewSample: trim(ev, 2500),
  };
}

// ---------- step: bulkcap (G4 detail) ----------
export async function bulkcap(who, params) {
  const s = (await kvs.get('seed')) || {};
  const types = await call(who, 'jira', route`/rest/api/3/issue/createmeta/${s.projectKey}/issuetypes`);
  const stdT = (types.json?.issueTypes || types.json?.values || []).find((t) => t.hierarchyLevel === 0 && !t.subtask);
  const n = Number(params.n || 51);
  const r = await call(who, 'jira', route`/rest/api/3/issue/bulk`, { method: 'POST', body: JSON.stringify({ issueUpdates: Array.from({ length: n }, (_, i) => ({ fields: { project: { key: s.projectKey }, issuetype: { id: stdT.id }, summary: `bulk cap probe ${i}` } })) }) });
  return { step: 'bulkcap', n, ...summary(r) };
}

export async function find(who, params) {
  const r = await call(who, 'confluence', route`/wiki/api/v2/pages?title=${params.title}&limit=10`);
  return { step: 'find', status: r.status, results: (r.json?.results || []).map((p) => ({ id: p.id, title: p.title, parentId: p.parentId, authorId: p.authorId, createdAt: p.createdAt })) };
}

export async function view(who, params) {
  const r = await call(who, 'confluence', route`/wiki/api/v2/pages/${params.pageId}?body-format=view`);
  const html = r.json?.body?.view?.value || '';
  const keys = (params.keys || '').split(',').filter(Boolean);
  const ctx = {};
  for (const k of keys) {
    const re = new RegExp(`${k}(?![0-9])`, 'g'); let m; ctx[k] = [];
    while ((m = re.exec(html)) && ctx[k].length < 5) ctx[k].push(html.slice(Math.max(0, m.index - 200), m.index + 60).replace(/\s+/g, ' '));
  }
  return { step: 'view', status: r.status, length: html.length, ctx };
}

export const STEPS = { find, view, reach, seed, copy, poll, capture, rewrite, bulkcap };
