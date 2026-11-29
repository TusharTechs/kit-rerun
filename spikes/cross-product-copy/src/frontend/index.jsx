import React, { useState } from 'react';
import ForgeReconciler, { Button, ButtonGroup, Code, Stack, Text, Textfield, Label } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [out, setOut] = useState('Pick a step. These run asUser (as you).');
  const [busy, setBusy] = useState(false);
  const [projectKey, setProjectKey] = useState('');
  const [spaceKey, setSpaceKey] = useState('');
  const run = async (step, params = {}) => {
    setBusy(true); setOut(`Running ${step}…`);
    try { setOut(JSON.stringify(await invoke('run', { step, params }), null, 2)); } catch (e) { setOut(String(e)); }
    setBusy(false);
  };
  return (
    <Stack space="space.100">
      <Text>Kit Rerun day-1 spike (asUser). Throwaway test harness.</Text>
      <Label labelFor="pk">Jira project key</Label>
      <Textfield id="pk" value={projectKey} onChange={(e) => setProjectKey(e.target.value)} />
      <Label labelFor="sk">Confluence space key</Label>
      <Textfield id="sk" value={spaceKey} onChange={(e) => setSpaceKey(e.target.value)} />
      <ButtonGroup>
        <Button isDisabled={busy} onClick={() => run('reach')}>1 Reach</Button>
        <Button isDisabled={busy} onClick={() => run('seed', { projectKey, spaceKey })}>2 Seed</Button>
        <Button isDisabled={busy} onClick={() => run('copy')}>3 Copy tree</Button>
        <Button isDisabled={busy} onClick={() => run('rewrite')}>4 Rewrite</Button>
      </ButtonGroup>
      <Code language="json">{out}</Code>
    </Stack>
  );
};

ForgeReconciler.render(<App />);
