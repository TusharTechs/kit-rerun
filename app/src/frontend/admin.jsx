import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  DynamicTable, EmptyState, Heading, Inline, Label, Link, LoadingButton, Lozenge, SectionMessage,
  SectionMessageAction, Select, Spinner, Stack, Strong, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

function ConfluenceStatus({ status }) {
  if (status.connected) {
    return (
      <SectionMessage appearance="success" title="Connected to Jira and Confluence">
        <Text>Kit Rerun can copy runbooks and rewrite their Jira references on this site.</Text>
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance="warning" title="Not connected to Confluence yet">
      <Text>Work items can be re-run, but runbooks can't be copied until Kit Rerun is also added to Confluence on this site.</Text>
      <Text>As a site admin, open the Kit Rerun installation link again, choose this site, tick Confluence and install. Then reload this page.</Text>
    </SectionMessage>
  );
}

function SampleKit({ ctx }) {
  const projectOptions = ctx.projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }));
  const spaceOptions = ctx.spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id }));
  const [project, setProject] = useState(null);
  const [space, setSpace] = useState(null);
  const [state, setState] = useState({ busy: false });

  const load = async () => {
    setState({ busy: true, message: 'Creating work items…' });
    const issues = await invoke('sampleIssues', { projectKey: project.value });
    if (issues.error) { setState({ error: issues.error }); return; }
    if (issues.alreadyExists) { setState({ done: true, epicKey: issues.epicKey, existed: true }); return; }
    if (!space || !ctx.confluence.connected) { setState({ done: true, epicKey: issues.epicKey }); return; }
    setState({ busy: true, message: 'Creating the runbook pages…' });
    const book = await invoke('sampleRunbook', { ...issues, spaceId: space.value });
    if (book.error) { setState({ error: `Work items created (${issues.epicKey}) but the runbook failed: ${book.error}` }); return; }
    setState({ done: true, epicKey: issues.epicKey, rootUrl: book.rootUrl });
  };

  return (
    <Stack space="space.150">
      <Heading size="xsmall">Load the sample kit</Heading>
      <Text>Creates a "store opening" template: an epic with 14 dated tasks, 2 sub-tasks and a dependency, plus a 5-page Confluence runbook that references them in every supported way. Everything is labelled kitrerun-sample.</Text>
      <Stack space="space.050">
        <Label labelFor="sample-project">Jira project</Label>
        <Select inputId="sample-project" options={projectOptions} value={project} onChange={setProject} />
      </Stack>
      {ctx.confluence.connected && (
        <Stack space="space.050">
          <Label labelFor="sample-space">Confluence space for the runbook</Label>
          <Select inputId="sample-space" options={spaceOptions} value={space} onChange={setSpace} />
        </Stack>
      )}
      <Inline>
        <LoadingButton appearance="primary" isLoading={!!state.busy} isDisabled={!project} onClick={load}>Create sample kit</LoadingButton>
      </Inline>
      {!state.busy && !state.done && project && !space && ctx.confluence.connected && (
        <Text size="small">No space chosen: only the Jira work items will be created.</Text>
      )}
      {state.busy && <Text size="small">{state.message}</Text>}
      {state.error && <SectionMessage appearance="error"><Text>{state.error}</Text></SectionMessage>}
      {state.done && (
        <SectionMessage appearance="success" title={state.existed ? 'A sample kit already exists in this project' : 'Sample kit ready'}>
          <Text>Open the template epic <Strong>{state.epicKey}</Strong>, then choose ••• → Run kit.</Text>
          {state.rootUrl && <Link href={state.rootUrl} openNewTab>Open the template runbook</Link>}
        </SectionMessage>
      )}
    </Stack>
  );
}

const STATUS = { DONE: 'success', FAILED: 'removed', ABANDONED: 'moved' };
const STATUS_TEXT = { DONE: 'done', FAILED: 'failed', ABANDONED: 'abandoned' };

const issueLink = (baseUrl, key) => (key ? <Link href={`${baseUrl}/browse/${key}`} openNewTab>{key}</Link> : '—');

function leakCell(r) {
  if (r.leaks == null) return '—';
  return <Lozenge appearance={r.leaks === 0 ? 'success' : 'removed'}>{r.leaks === 0 ? '0 left' : `${r.leaks} left`}</Lozenge>;
}

function History({ rows, baseUrl }) {
  if (!rows.length) return <EmptyState header="No runs yet" description="Runs started from any epic's Run kit action appear here." />;
  return (
    <DynamicTable rowsPerPage={10}
      head={{ cells: [['Run', 12], ['Template', 12], ['Instance', 20], ['New epic', 12], ['Approved (UTC)', 18], ['Status', 12], ['Leak check', 14]].map(([c, width]) => ({ key: c, content: c, width })) }}
      rows={rows.map((r) => ({
        key: r.id,
        cells: [
          { key: 'id', content: r.id },
          { key: 't', content: issueLink(baseUrl, r.template) },
          { key: 'i', content: r.instance },
          { key: 'e', content: issueLink(baseUrl, r.newEpicKey) },
          { key: 'a', content: r.approvedAt ? r.approvedAt.slice(0, 16).replace('T', ' ') : '' },
          { key: 's', content: <Lozenge appearance={STATUS[r.status] || 'inprogress'}>{STATUS_TEXT[r.status] || 'running'}</Lozenge> },
          { key: 'l', content: leakCell(r) },
        ],
      }))} />
  );
}

const App = () => {
  const [ctx, setCtx] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    invoke('adminContext').then((res) => (res.error ? setError(res.error) : setCtx(res)));
  }, [attempt]);
  if (error) {
    return (
      <SectionMessage appearance="error" title="Kit Rerun settings couldn't load"
        actions={[<SectionMessageAction key="retry" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>Try again</SectionMessageAction>]}>
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  if (!ctx) return <Inline alignInline="center"><Spinner label="Loading Kit Rerun" /></Inline>;
  return (
    <Stack space="space.300">
      <Text>Re-run a template epic and its Confluence runbook as a new, re-dated instance with every Jira reference updated. Open any epic and choose ••• → Run kit.</Text>
      <ConfluenceStatus status={ctx.confluence} />
      <SampleKit ctx={ctx} />
      <Stack space="space.100">
        <Heading size="xsmall">Run history</Heading>
        <History rows={ctx.history} baseUrl={ctx.baseUrl} />
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(<App />);
