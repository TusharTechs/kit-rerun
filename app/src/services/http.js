// Thin request layer over @forge/api. Every call runs as the signed-in user so Jira and
// Confluence permissions apply exactly as they would in the product UI.

import api from '@forge/api';

export class ApiError extends Error {
  constructor(product, status, message, body) {
    super(message);
    this.name = 'ApiError';
    this.product = product;
    this.status = status;
    this.body = body;
  }
}

function friendly(product, status, body) {
  const detail = body && (body.errorMessages?.[0] || Object.values(body.errors || {})[0] || body.message || body.data?.errors?.[0]?.message?.translation);
  if (status === 401 || status === 403) {
    if (product === 'confluence' && /not installed/i.test(detail || '')) return 'Kit Rerun is not connected to Confluence on this site yet.';
    return `You don't have permission for this in ${product === 'jira' ? 'Jira' : 'Confluence'}${detail ? `: ${detail}` : '.'}`;
  }
  if (status === 404) return `Not found in ${product === 'jira' ? 'Jira' : 'Confluence'}${detail ? `: ${detail}` : '.'}`;
  if (status === 409) return 'The page was edited by someone else at the same time.';
  if (status === 429) return 'Atlassian is rate limiting requests; the run will continue on the next step.';
  return detail || `${product} request failed with status ${status}`;
}

async function request(product, method, path, body, { asApp = false, okStatuses = [] } = {}) {
  const actor = asApp ? api.asApp() : api.asUser();
  const fn = product === 'jira' ? actor.requestJira : actor.requestConfluence;
  const res = await fn.call(actor, path, {
    method,
    headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok && !okStatuses.includes(res.status)) {
    throw new ApiError(product, res.status, friendly(product, res.status, json), json ?? text?.slice(0, 500));
  }
  return { status: res.status, body: json };
}

export const jira = (method, path, body, opts) => request('jira', method, path, body, opts);
export const confluence = (method, path, body, opts) => request('confluence', method, path, body, opts);
