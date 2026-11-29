import Resolver from '@forge/resolver';
import { STEPS } from './spike.js';

// asUser path: invoked from the jira:issueAction UI (the person clicking is the user).
const resolver = new Resolver();
resolver.define('run', async ({ payload }) => {
  const fn = STEPS[payload?.step];
  if (!fn) return { error: `unknown step ${payload?.step}` };
  try { return await fn('user', payload.params || {}); } catch (e) { return { error: String(e?.stack || e) }; }
});
export const resolverHandler = resolver.getDefinitions();

// asApp path: dynamic web trigger, guarded by a shared token stored as a Forge variable.
export const triggerHandler = async (event) => {
  const q = Object.fromEntries(Object.entries(event.queryParameters || {}).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const json = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body, null, 2) });
  if (!process.env.SPIKE_TOKEN || q.token !== process.env.SPIKE_TOKEN) return json(403, { error: 'bad token' });
  const fn = STEPS[q.step];
  if (!fn) return json(400, { error: `unknown step; use one of ${Object.keys(STEPS).join(', ')}` });
  try { return json(200, await fn('app', q)); } catch (e) { return json(500, { error: String(e?.stack || e) }); }
};
