import { route } from '@forge/api';
import { ApiError, confluence } from './http.js';

/** Is Kit Rerun connected to Confluence on this site, and can the user read it? */
export async function status() {
  try {
    await confluence('GET', route`/wiki/api/v2/spaces?limit=1`);
    return { connected: true };
  } catch (e) {
    if (e instanceof ApiError && /not connected/i.test(e.message)) return { connected: false, reason: 'not-installed' };
    return { connected: false, reason: e.message };
  }
}

export async function getPage(id, format = 'storage') {
  return (await confluence('GET', route`/wiki/api/v2/pages/${id}?body-format=${format}`)).body;
}

/** Page or null when the user cannot read it (restricted) or it no longer exists. */
export async function tryGetPage(id, format = 'storage') {
  try {
    return await getPage(id, format);
  } catch (e) {
    if (e instanceof ApiError && [401, 403, 404].includes(e.status)) return null;
    throw e;
  }
}

export async function children(id) {
  const out = [];
  let cursor = null;
  do {
    const path = cursor ? route`/wiki/api/v2/pages/${id}/children?limit=250&cursor=${cursor}` : route`/wiki/api/v2/pages/${id}/children?limit=250`;
    const { body } = await confluence('GET', path);
    out.push(...(body.results || []));
    const next = body._links?.next;
    cursor = next ? new URL(next, 'https://x').searchParams.get('cursor') : null;
  } while (cursor);
  return out;
}

/** The page tree under `rootId` in breadth-first order, root first. */
export async function tree(rootId, max = 60) {
  const ids = [rootId];
  const parents = { [rootId]: null };
  for (let i = 0; i < ids.length && ids.length < max; i += 1) {
    for (const child of await children(ids[i])) {
      if (ids.length >= max) break;
      ids.push(child.id);
      parents[child.id] = ids[i];
    }
  }
  return ids.map((id) => ({ id, parentId: parents[id] }));
}

export async function spaces() {
  const { body } = await confluence('GET', route`/wiki/api/v2/spaces?limit=100&sort=name`);
  return (body.results || []).map((s) => ({ id: s.id, key: s.key, name: s.name, homepageId: s.homepageId }));
}

export async function space(id) {
  return (await confluence('GET', route`/wiki/api/v2/spaces/${id}`)).body;
}

export async function pagesByTitle(spaceId, title) {
  const { body } = await confluence('GET', route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}&limit=5`);
  return body.results || [];
}

export async function createPage({ spaceId, parentId, title, storage }) {
  return (await confluence('POST', route`/wiki/api/v2/pages`, {
    spaceId, parentId, status: 'current', title, body: { representation: 'storage', value: storage },
  })).body;
}

export async function updatePage({ id, title, storage, version, message }) {
  return (await confluence('PUT', route`/wiki/api/v2/pages/${id}`, {
    id: String(id), status: 'current', title, body: { representation: 'storage', value: storage }, version: { number: version, message },
  })).body;
}

/** Start a server-side copy of a page tree. Returns the long-task id. */
export async function copyTree(rootId, destinationPageId, titleOptions) {
  const { body } = await confluence('POST', route`/wiki/rest/api/content/${rootId}/pagehierarchy/copy`, {
    copyAttachments: true,
    copyPermissions: false,
    copyProperties: false,
    copyLabels: true,
    copyCustomContents: false,
    destinationPageId: String(destinationPageId),
    titleOptions,
  });
  return body.id;
}

export async function longTask(id) {
  return (await confluence('GET', route`/wiki/rest/api/longtask/${id}`)).body;
}

export async function addLabel(pageId, label) {
  await confluence('POST', route`/wiki/rest/api/content/${pageId}/label`, [{ prefix: 'global', name: label }]);
}

export function pageUrl(baseUrl, page) {
  const webui = page?._links?.webui;
  return webui ? `${baseUrl}/wiki${webui}` : `${baseUrl}/wiki/pages/viewpage.action?pageId=${page.id}`;
}
