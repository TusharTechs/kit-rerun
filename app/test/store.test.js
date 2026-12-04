import { beforeEach, describe, expect, it, vi } from 'vitest';

const kv = vi.hoisted(() => new Map());
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k) => kv.get(k),
    set: async (k, v) => { kv.set(k, structuredClone(v)); },
    delete: async (k) => { kv.delete(k); },
  },
}));

const store = await import('../src/services/store.js');

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2027-01-10T12:00:00Z');
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();

async function seedRun(id, status, hoursAgo) {
  const run = { id, templateKey: 'KIT-1', instanceName: id, status, approvedAt: at(hoursAgo), ledger: { itemMap: {} } };
  await store.saveRun(run);
  await store.savePlan(id, { items: [{ key: 'KIT-1', assigneeId: 'acc-1' }] });
  await store.recordHistory(run);
}

describe('purgeStalePlans', () => {
  beforeEach(() => kv.clear());

  it('deletes plans of runs left unfinished for more than 12 hours and marks them abandoned', async () => {
    await seedRun('R-OLD', 'CREATING', 13);
    await seedRun('R-NEW', 'COPYING', 1);
    await store.purgeStalePlans(NOW);

    expect(await store.getPlan('R-OLD')).toBeNull();
    expect((await store.getRun('R-OLD')).status).toBe('ABANDONED');
    expect(await store.getPlan('R-NEW')).not.toBeNull();
    expect((await store.getRun('R-NEW')).status).toBe('COPYING');
    const statuses = Object.fromEntries((await store.history()).map((h) => [h.id, h.status]));
    expect(statuses).toEqual({ 'R-OLD': 'ABANDONED', 'R-NEW': 'COPYING' });
  });

  it('leaves finished runs alone', async () => {
    await seedRun('R-DONE', 'DONE', 48);
    await store.purgeStalePlans(NOW);
    expect((await store.getRun('R-DONE')).status).toBe('DONE');
  });

  it('removes every chunk of a large plan', async () => {
    await store.savePlan('R-BIG', { blob: 'x'.repeat(450_000) });
    expect(kv.get('plan:R-BIG:parts')).toBe(3);
    await store.deletePlan('R-BIG');
    expect([...kv.keys()].filter((k) => k.startsWith('plan:R-BIG'))).toEqual([]);
  });
});
