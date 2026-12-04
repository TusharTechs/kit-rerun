// Run lifecycle. A run moves forward through its phases; any phase can pause
// (PARTIAL, resumable) or fail. Illegal transitions throw, so a bug can never
// silently skip a phase.

export const PHASES = Object.freeze(['APPROVED', 'CREATING', 'LINKING', 'COPYING', 'REWRITING', 'CHECKING', 'DONE']);

const NEXT = {
  APPROVED: ['CREATING'],
  CREATING: ['LINKING'],
  LINKING: ['COPYING', 'CHECKING'], // CHECKING directly when the kit has no runbook
  COPYING: ['REWRITING'],
  REWRITING: ['CHECKING'],
  CHECKING: ['DONE'],
  DONE: [],
  FAILED: [],
};

export function canTransition(from, to) {
  if (to === 'FAILED') return from !== 'DONE' && from !== 'FAILED';
  return (NEXT[from] || []).includes(to);
}

export function transition(run, to, now = new Date().toISOString()) {
  if (!canTransition(run.status, to)) throw new Error(`Illegal run transition ${run.status} → ${to}`);
  return { ...run, status: to, updatedAt: now, history: [...(run.history || []), { status: to, at: now }] };
}

export const PHASE_LABELS = Object.freeze({
  CREATING: 'Create work items',
  LINKING: 'Link work items',
  COPYING: 'Copy runbook',
  REWRITING: 'Rewrite references',
  CHECKING: 'Leak check',
});

/** Short, human-friendly run id, e.g. "R-7Q2K9". */
export function newRunId(random = Math.random) {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let id = '';
  for (let i = 0; i < 6; i += 1) id += alphabet[Math.floor(random() * alphabet.length)];
  return `R-${id}`;
}
