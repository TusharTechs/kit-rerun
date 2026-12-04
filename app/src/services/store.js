// Persistence for runs, locks and settings in Forge storage (KVS). Large values are
// split into chunks to stay under the per-value size limit.

import { kvs } from '@forge/kvs';

const CHUNK = 200_000;

export async function putLarge(key, value) {
  const json = JSON.stringify(value);
  const parts = Math.ceil(json.length / CHUNK) || 1;
  for (let i = 0; i < parts; i += 1) await kvs.set(`${key}:${i}`, json.slice(i * CHUNK, (i + 1) * CHUNK));
  await kvs.set(`${key}:parts`, parts);
}

export async function deleteLarge(key) {
  const parts = await kvs.get(`${key}:parts`);
  for (let i = 0; i < (parts || 0); i += 1) await kvs.delete(`${key}:${i}`);
  await kvs.delete(`${key}:parts`);
}

export async function getLarge(key) {
  const parts = await kvs.get(`${key}:parts`);
  if (!parts) return null;
  let json = '';
  for (let i = 0; i < parts; i += 1) json += (await kvs.get(`${key}:${i}`)) || '';
  return JSON.parse(json);
}

export const getRun = (id) => kvs.get(`run:${id}`);
export const saveRun = (run) => kvs.set(`run:${run.id}`, { ...run, updatedAt: new Date().toISOString() });
export const savePlan = (id, plan) => putLarge(`plan:${id}`, plan);
export const getPlan = (id) => getLarge(`plan:${id}`);
// Plans include the template's assignee account ids, so they are kept only while a run is active.
export const deletePlan = (id) => deleteLarge(`plan:${id}`);

const LOCK_TTL_MS = 30 * 60 * 1000;

/** One active run per template epic. Returns the existing lock if another run holds it. */
export async function acquireLock(templateKey, runId) {
  const key = `lock:${templateKey}`;
  const current = await kvs.get(key);
  if (current && current.runId !== runId && Date.parse(current.expiresAt) > Date.now()) return { ok: false, lock: current };
  const lock = { runId, expiresAt: new Date(Date.now() + LOCK_TTL_MS).toISOString() };
  await kvs.set(key, lock);
  return { ok: true, lock };
}

export const renewLock = (templateKey, runId) => acquireLock(templateKey, runId);
export const releaseLock = (templateKey) => kvs.delete(`lock:${templateKey}`);
export const currentLock = (templateKey) => kvs.get(`lock:${templateKey}`);

export async function recordHistory(run) {
  const list = (await kvs.get('history')) || [];
  const entry = {
    id: run.id, template: run.templateKey, instance: run.instanceName, status: run.status,
    approvedAt: run.approvedAt, newEpicKey: run.ledger?.itemMap?.[run.templateKey] || null,
    leaks: run.leak?.leaks ?? null,
  };
  await kvs.set('history', [entry, ...list.filter((e) => e.id !== run.id)].slice(0, 50));
}

export const history = async () => (await kvs.get('history')) || [];

// Runs normally finish within minutes. With the hourly purge, an abandoned plan is gone
// well inside 24 hours.
const STALE_MS = 12 * 60 * 60 * 1000;

/** Delete plans of runs left unfinished for more than 12 hours, and mark those runs abandoned. */
export async function purgeStalePlans(now = Date.now()) {
  const list = await history();
  let changed = false;
  for (const entry of list) {
    if (['DONE', 'FAILED', 'ABANDONED'].includes(entry.status)) continue;
    if (now - Date.parse(entry.approvedAt) < STALE_MS) continue;
    await deletePlan(entry.id);
    const run = await getRun(entry.id);
    if (run && !['DONE', 'FAILED'].includes(run.status)) await saveRun({ ...run, status: 'ABANDONED' });
    entry.status = 'ABANDONED';
    changed = true;
  }
  if (changed) await kvs.set('history', list);
}
