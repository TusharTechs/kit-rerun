// Builds the run plan shown in the preview and stored at approval. Pure: it takes a
// snapshot of the template (read from Jira and Confluence by the caller) plus the
// form inputs, and returns every change the run will make before anything is written.

import { redate, toDay, DEFAULT_WEEKEND } from './dates.js';
import { adfText, scanAdf } from './adf.js';
import { findVariables, rewriteTitle, scanStorage } from './storage.js';

export const LIMITS = Object.freeze({ maxItems: 500, maxPages: 50 });

/**
 * snapshot: {
 *   baseUrl,
 *   epic:  { key, summary, duedate, startdate },
 *   items: [{ key, parentKey, level, summary, issueType, duedate, startdate, description }],  // excludes the epic
 *   links: [{ type, inwardKey, outwardKey }],
 *   pages: [{ id, title, parentId, storage, restricted }],                                    // first = runbook root
 * }
 * params: {
 *   instanceName, variables, anchorField: 'duedate'|'startdate', newAnchor (ISO),
 *   mode: 'working'|'calendar', weekend, titleSearch, targetProjectKey, targetParentPageId,
 *   keepAssignees, today
 * }
 */
export function buildPlan(snapshot, params) {
  const errors = [];
  const warnings = [];
  const p = normaliseParams(params, errors);
  const { epic, items = [], links = [], pages = [], baseUrl } = snapshot;

  if (items.length + 1 > LIMITS.maxItems) errors.push(`The kit has ${items.length + 1} items; the limit is ${LIMITS.maxItems}.`);
  if (pages.length > LIMITS.maxPages) errors.push(`The runbook has ${pages.length} pages; the limit is ${LIMITS.maxPages}.`);

  const oldAnchor = epic[p.anchorField];
  if (!oldAnchor) errors.push(`The template epic ${epic.key} has no ${p.anchorField === 'duedate' ? 'due date' : 'start date'} to anchor the schedule.`);

  const redateField = (value) => {
    if (!value || !oldAnchor || !p.newAnchor) return null;
    return redate(value, oldAnchor, p.newAnchor, { mode: p.mode, weekend: p.weekend, today: p.today });
  };

  const titleOf = (s) => instanceTitle(s, p);
  const fill = (s) => String(s).replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (w, n) => (n in p.variables ? String(p.variables[n]) : w));

  const planItem = (it, isEpic = false) => ({
    key: it.key,
    parentKey: isEpic ? null : it.parentKey,
    level: isEpic ? 0 : it.level,
    issueType: it.issueType,
    summary: it.summary,
    newSummary: fill(isEpic ? titleOf(it.summary) : it.summary),
    dates: {
      duedate: redateField(it.duedate),
      startdate: redateField(it.startdate),
    },
  });

  const planItems = [planItem(epic, true), ...items.map((it) => planItem(it))];
  const templateKeys = new Set(planItems.map((i) => i.key));

  // Variables used anywhere in the kit.
  const used = new Set([
    ...planItems.flatMap((i) => findVariables(i.summary)),
    ...items.flatMap((i) => findVariables(adfText(i.description))),
    ...pages.flatMap((pg) => [...findVariables(pg.title), ...findVariables(pg.storage || '')]),
  ]);
  const undeclared = [...used].filter((v) => !(v in p.variables));
  if (undeclared.length) warnings.push(`Variables without a value: ${undeclared.map((v) => `{{${v}}}`).join(', ')}`);

  const planPages = pages.map((pg, i) => {
    const copiedTitle = titleOf(pg.title);
    const { title: newTitle } = rewriteTitle(copiedTitle, { variables: p.variables });
    if (pg.restricted) {
      return { id: pg.id, title: pg.title, newTitle, root: i === 0, restricted: true, references: [], notRewritten: [], kept: [], flagged: [] };
    }
    const scan = scanStorage(pg.storage || '', { templateKeys, baseUrl, where: pg.title });
    return {
      id: pg.id,
      title: pg.title,
      newTitle,
      root: i === 0,
      restricted: false,
      references: scan.leaks.map(strip),
      notRewritten: scan.notRewritten.map(strip),
      kept: scan.kept.map(strip),
      flagged: scan.flagged.map(strip),
    };
  });
  if (pages.length && newTitleCollision(planPages)) warnings.push('Two pages would get the same title.');
  planPages.filter((pg) => pg.restricted).forEach((pg) => warnings.push(`"${pg.title}" can't be read with your permissions and will be skipped.`));

  // Work-item descriptions that mention kit items; listed in the preview next to the page references.
  const descriptions = items
    .map((it) => ({ key: it.key, references: scanAdf(it.description, { templateKeys, baseUrl }).map(strip) }))
    .filter((d) => d.references.length);
  const descriptionRefs = descriptions.reduce((n, d) => n + d.references.length, 0);
  const dates = (n) => (n === 1 ? '1 date' : `${n} dates`);

  const flagged = [
    ...planItems.filter((i) => i.dates.duedate?.flags.includes('in-the-past') || i.dates.startdate?.flags.includes('in-the-past')),
  ];
  if (flagged.length) warnings.push(`${dates(flagged.length)} would land in the past.`);
  const snapped = planItems.filter((i) => [i.dates.duedate, i.dates.startdate].some((d) => d?.flags.includes('template-date-on-non-working-day')));
  if (snapped.length) warnings.push(`${dates(snapped.length)} in the template ${snapped.length === 1 ? 'falls' : 'fall'} on a non-working day and ${snapped.length === 1 ? 'moves' : 'move'} to the next working day.`);

  const internalLinks = links.filter((l) => templateKeys.has(l.inwardKey) && templateKeys.has(l.outwardKey));

  const plan = {
    version: 1,
    template: { epicKey: epic.key, epicSummary: epic.summary, rootPageId: pages[0]?.id || null },
    params: p,
    anchor: { field: p.anchorField, from: oldAnchor || null, to: p.newAnchor || null },
    items: planItems,
    links: internalLinks,
    pages: planPages,
    descriptions,
    counts: {
      items: planItems.length,
      pages: pages.length,
      references: planPages.reduce((n, pg) => n + pg.references.length, 0) + descriptionRefs,
      notRewritten: planPages.reduce((n, pg) => n + pg.notRewritten.length, 0),
      kept: planPages.reduce((n, pg) => n + pg.kept.length, 0),
      links: internalLinks.length,
    },
    variables: { used: [...used], undeclared },
    warnings,
    errors,
  };
  plan.digest = digest({ items: plan.items, pages: plan.pages.map(({ id, newTitle, references }) => ({ id, newTitle, references })), params: p });
  return plan;
}

/**
 * The title a copied page or new epic gets: the title marker (default "KIT") replaced by
 * the instance name, or the instance name as a prefix when the marker is absent. This
 * mirrors the title options passed to Confluence's page tree copy.
 */
export function instanceTitle(title, { titleSearch, instanceName }) {
  const s = String(title);
  if (titleSearch && s.includes(titleSearch)) return s.split(titleSearch).join(instanceName);
  return `${instanceName}: ${s}`;
}

function strip(r) {
  return { kind: r.kind, where: r.where, from: r.from, status: r.status, reason: r.reason };
}

function newTitleCollision(pages) {
  const seen = new Set();
  return pages.some((pg) => (seen.has(pg.newTitle) ? true : (seen.add(pg.newTitle), false)));
}

function normaliseParams(params = {}, errors) {
  const instanceName = String(params.instanceName || '').trim();
  if (!instanceName) errors.push('Give the new instance a name, for example "Store 212".');
  const newAnchor = params.newAnchor ? String(params.newAnchor).slice(0, 10) : null;
  if (!newAnchor) errors.push('Choose the new anchor date.');
  else {
    try { toDay(newAnchor); } catch { errors.push(`"${newAnchor}" is not a valid date.`); }
  }
  if (!params.targetProjectKey) errors.push('Choose the project for the new work items.');
  const mode = params.mode === 'calendar' ? 'calendar' : 'working';
  const weekend = Array.isArray(params.weekend) && params.weekend.length < 7 ? params.weekend : [...DEFAULT_WEEKEND];
  const variables = Object.fromEntries(Object.entries(params.variables || {})
    .filter(([k]) => /^[A-Za-z][A-Za-z0-9_]*$/.test(k))
    .map(([k, v]) => [k, String(v ?? '')]));
  return {
    instanceName,
    variables,
    anchorField: params.anchorField === 'startdate' ? 'startdate' : 'duedate',
    newAnchor,
    mode,
    weekend,
    titleSearch: params.titleSearch === undefined ? 'KIT' : String(params.titleSearch),
    targetProjectKey: params.targetProjectKey || null,
    targetParentPageId: params.targetParentPageId || null,
    keepAssignees: params.keepAssignees !== false,
    rewritePlainText: params.rewritePlainText !== false,
    today: params.today || null,
  };
}

// FNV-1a over canonical JSON: a short, stable plan identifier ("Plan ID").
export function digest(value) {
  const json = canonical(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i += 1) {
    h ^= json.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
