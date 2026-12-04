import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, DatePicker, DynamicTable, EmptyState, Heading, Inline, Label, Link,
  LoadingButton, Lozenge, ProgressBar, RadioGroup, SectionMessage, Select, Spinner, Stack, Strong,
  Tab, TabList, TabPanel, Tabs, Text, Textfield, Toggle,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const PHASES = [
  ['CREATING', 'Create work items'],
  ['LINKING', 'Link work items'],
  ['COPYING', 'Copy runbook'],
  ['REWRITING', 'Rewrite references'],
  ['CHECKING', 'Leak check'],
];
const ORDER = ['APPROVED', 'CREATING', 'LINKING', 'COPYING', 'REWRITING', 'CHECKING', 'DONE'];
const TERMINAL = ['DONE', 'FAILED', 'ABANDONED'];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const FLAG_TEXT = {
  'template-date-on-non-working-day': 'moved off a non-working day',
  'anchor-moved-to-working-day': 'anchor moved to a working day',
  'in-the-past': 'in the past',
};

function Errors({ list }) {
  if (!list?.length) return null;
  return (
    <SectionMessage appearance="error" title="Fix these before running">
      {list.map((e) => <Text key={e}>{e}</Text>)}
    </SectionMessage>
  );
}

function Form({ ctx, params, setParams, onPreview, busy }) {
  // Functional updates so fast typing in several fields never loses a keystroke.
  const set = (patch) => setParams((prev) => ({ ...prev, ...patch }));
  const setVariable = (name, value) => setParams((prev) => ({ ...prev, variables: { ...prev.variables, [name]: value } }));
  const projectOptions = ctx.projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }));
  const anchorValue = params.anchorField === 'startdate' ? ctx.epic.startdate : ctx.epic.duedate;
  return (
    <Stack space="space.200">
      <Text>
        <Strong>{ctx.counts.items}</Strong> work items across {ctx.counts.levels} level{ctx.counts.levels === 1 ? '' : 's'}
        {ctx.runbook ? <> · runbook <Strong>{ctx.runbook.title}</Strong> ({ctx.counts.pages} page{ctx.counts.pages === 1 ? '' : 's'})</> : ' · no linked runbook (work items only)'}
      </Text>
      {!ctx.runbook && (
        <SectionMessage appearance="information" title="Items only">
          <Text>Link a Confluence page to this epic (Link Confluence page) to copy and update a runbook with every run.</Text>
        </SectionMessage>
      )}
      {ctx.runbook && !ctx.confluence.connected && (
        <SectionMessage appearance="warning" title="Connect Kit Rerun to Confluence">
          <Text>Kit Rerun is installed in Jira but not yet in Confluence, so the runbook can't be copied. A site admin can add it from Apps in Confluence.</Text>
        </SectionMessage>
      )}

      <Stack space="space.050">
        <Label labelFor="instance">Instance name</Label>
        <Textfield id="instance" defaultValue={params.instanceName} placeholder="e.g. Store 212 or Release 2.1" onChange={(e) => set({ instanceName: e.target.value })} />
        <Text size="small">Replaces "KIT" in the epic and page titles, or is added in front of titles without it.</Text>
      </Stack>

      {ctx.variables.length > 0 && (
        <Stack space="space.050">
          <Text><Strong>Variables</Strong> found in this kit</Text>
          {ctx.variables.map((v) => (
            <Inline key={v} space="space.100" alignBlock="center">
              <Box><Text>{`{{${v}}}`}</Text></Box>
              <Textfield defaultValue={params.variables[v] || ''} onChange={(e) => setVariable(v, e.target.value)} />
            </Inline>
          ))}
        </Stack>
      )}

      <Stack space="space.050">
        <Label labelFor="anchor">New {params.anchorField === 'startdate' ? 'start' : 'due'} date for the epic</Label>
        <Text size="small">Template anchor: {anchorValue || 'not set'}. Every other date moves with it.</Text>
        <DatePicker id="anchor" value={params.newAnchor} onChange={(v) => set({ newAnchor: v })} />
      </Stack>

      {ctx.hasStartField && (
        <RadioGroup name="anchorField" value={params.anchorField}
          options={[{ name: 'anchorField', value: 'duedate', label: 'Anchor on the epic due date' }, { name: 'anchorField', value: 'startdate', label: 'Anchor on the epic start date' }]}
          onChange={(e) => set({ anchorField: e.target.value })} />
      )}

      <RadioGroup name="mode" value={params.mode}
        options={[{ name: 'mode', value: 'working', label: 'Keep working-day gaps (skip weekends)' }, { name: 'mode', value: 'calendar', label: 'Keep calendar-day gaps' }]}
        onChange={(e) => set({ mode: e.target.value })} />

      <Stack space="space.050">
        <Label labelFor="project">Create the new work items in</Label>
        <Select inputId="project" options={projectOptions} value={projectOptions.find((o) => o.value === params.targetProjectKey)}
          onChange={(o) => set({ targetProjectKey: o?.value })} />
      </Stack>
      {ctx.runbook && ctx.runbook.parentTitle && (
        <Text>The copied runbook goes under <Strong>{ctx.runbook.parentTitle}</Strong>, next to the template.</Text>
      )}

      <Inline space="space.100" alignBlock="center">
        <Toggle id="assignees" isChecked={params.keepAssignees} onChange={() => setParams((prev) => ({ ...prev, keepAssignees: !prev.keepAssignees }))} />
        <Label labelFor="assignees">Keep assignees from the template</Label>
      </Inline>

      <Inline alignInline="end">
        <LoadingButton appearance="primary" isLoading={busy} onClick={onPreview}>Preview changes</LoadingButton>
      </Inline>
    </Stack>
  );
}

function dateCell(d) {
  if (!d) return '—';
  const flags = d.flags.map((f) => FLAG_TEXT[f]).filter(Boolean);
  return `${d.from} → ${d.to}${flags.length ? ` (${flags.join(', ')})` : ''}`;
}

const STATUS_LOZENGE = { rewritten: ['success', 'rewrite'], kept: ['default', 'kept'], 'not-rewritten': ['moved', 'not rewritten'], flagged: ['removed', 'flagged'] };
const KIND = { 'macro-key': 'Jira macro', jql: 'JQL', link: 'link', 'link-text': 'link text', text: 'text', code: 'code block', title: 'title' };

function Preview({ plan, onBack, onApprove, busy }) {
  const itemRows = plan.items.map((it) => ({
    key: it.key,
    cells: [
      { key: 'k', content: it.key },
      { key: 's', content: it.newSummary },
      { key: 'd', content: dateCell(it.dates.duedate) },
    ],
  }));
  const pageRows = plan.pages.map((pg) => ({
    key: pg.id,
    cells: [
      { key: 'o', content: pg.title },
      { key: 'n', content: pg.restricted ? 'skipped: no access' : pg.newTitle },
      { key: 'r', content: String(pg.references.length) },
    ],
  }));
  const refRows = plan.pages.flatMap((pg) => [...pg.references, ...pg.kept, ...pg.notRewritten, ...pg.flagged].map((r, i) => {
    const [appearance, label] = STATUS_LOZENGE[r.status] || ['default', r.status];
    return {
      key: `${pg.id}-${i}`,
      cells: [
        { key: 'p', content: pg.newTitle },
        { key: 'k', content: KIND[r.kind] || r.kind },
        { key: 'f', content: r.from },
        { key: 's', content: <Lozenge appearance={appearance}>{label}</Lozenge> },
        { key: 'r', content: r.reason || '' },
      ],
    };
  }));

  return (
    <Stack space="space.200">
      <Text>
        Plan for <Strong>{plan.params.instanceName}</Strong>: {plan.counts.items} work items, anchor {plan.anchor.from} → {plan.anchor.to}
        {plan.counts.pages ? `, ${plural(plan.counts.pages, 'page')}, ${plural(plan.counts.references, 'reference')} to rewrite` : ''}. Nothing has been written yet.
      </Text>
      <Errors list={plan.errors} />
      {plan.warnings.length > 0 && (
        <SectionMessage appearance="warning" title="Check before you approve">
          {plan.warnings.map((w) => <Text key={w}>{w}</Text>)}
        </SectionMessage>
      )}
      <Tabs id="preview-tabs">
        <TabList>
          <Tab>{`Items (${plan.counts.items})`}</Tab>
          <Tab>{`Pages (${plan.counts.pages})`}</Tab>
          <Tab>{`References (${refRows.length})`}</Tab>
        </TabList>
        <TabPanel>
          <DynamicTable rowsPerPage={10} head={{ cells: [{ key: 'k', content: 'Template' }, { key: 's', content: 'New summary' }, { key: 'd', content: 'Due date' }] }} rows={itemRows} />
        </TabPanel>
        <TabPanel>
          {pageRows.length
            ? <DynamicTable head={{ cells: [{ key: 'o', content: 'Template page' }, { key: 'n', content: 'New page' }, { key: 'r', content: 'References' }] }} rows={pageRows} />
            : <EmptyState header="No runbook" description="This kit has no linked Confluence pages. Only work items will be created." />}
        </TabPanel>
        <TabPanel>
          {refRows.length
            ? <DynamicTable rowsPerPage={12} head={{ cells: [{ key: 'p', content: 'Page' }, { key: 'k', content: 'Where' }, { key: 'f', content: 'Reference' }, { key: 's', content: 'Action' }, { key: 'r', content: 'Why' }] }} rows={refRows} />
            : <EmptyState header="No references" description="The runbook doesn't mention any work item in this kit." />}
        </TabPanel>
      </Tabs>
      <Text size="small">New keys are assigned when the work items are created; the result lists every one.</Text>
      <Inline space="space.100" alignInline="end">
        <Button onClick={onBack}>Back</Button>
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={plan.errors.length > 0} onClick={onApprove}>Approve and run</LoadingButton>
      </Inline>
    </Stack>
  );
}

function phaseState(run, phase) {
  if (run.status === 'FAILED') return ORDER.indexOf(phase) < ORDER.indexOf(run.failedAt || 'CREATING') ? 'done' : 'failed';
  const i = ORDER.indexOf(run.status);
  const j = ORDER.indexOf(phase);
  if (j < i || run.status === 'DONE') return 'done';
  return j === i ? 'active' : 'waiting';
}

function phaseDetail(run, phase) {
  const p = run.progress;
  switch (phase) {
    case 'CREATING': return `${p.items.done}/${p.items.total}${p.items.failed ? `, ${p.items.failed} failed` : ''}`;
    case 'LINKING': return `${p.links.done}/${p.links.total} links`;
    case 'COPYING': return !run.hasRunbook ? 'no runbook' : p.copy.copied != null ? `${p.copy.copied} pages` : p.copy.started ? `${p.copy.percent ?? 0}%` : '';
    case 'REWRITING': return run.hasRunbook ? `${p.pages.done}/${p.pages.total} pages` : 'no runbook';
    case 'CHECKING': return run.result.leak ? `${run.result.leak.pagesChecked} pages checked` : '';
    default: return '';
  }
}

function Progress({ run }) {
  const done = PHASES.filter(([ph]) => phaseState(run, ph) === 'done').length;
  return (
    <Stack space="space.150">
      <Text>Run <Strong>{run.id}</Strong> · {run.instanceName} · plan {run.planDigest}</Text>
      <ProgressBar value={done / PHASES.length} ariaLabel="Run progress" />
      {PHASES.map(([ph, label]) => {
        const s = phaseState(run, ph);
        const lozenge = { done: ['success', 'done'], active: ['inprogress', 'running'], waiting: ['default', 'waiting'], failed: ['removed', 'failed'] }[s];
        return (
          <Inline key={ph} space="space.100" alignBlock="center">
            <Lozenge appearance={lozenge[0]}>{lozenge[1]}</Lozenge>
            <Text>{label}</Text>
            <Text size="small">{phaseDetail(run, ph)}</Text>
          </Inline>
        );
      })}
      {run.errors.length > 0 && run.status !== 'FAILED' && <Text size="small">Retrying after: {run.errors[run.errors.length - 1].message}</Text>}
      <Text size="small">You can close this dialog. Opening Run kit on the template again resumes this run.</Text>
    </Stack>
  );
}

function Result({ run }) {
  if (run.status === 'ABANDONED') {
    return (
      <SectionMessage appearance="warning" title={`Run ${run.id} was abandoned`}>
        <Text>It was left unfinished for more than 12 hours, so its plan was deleted.</Text>
        <Text>Anything it created is labelled kitrerun-{run.id.toLowerCase()} so it can be found and cleaned up.</Text>
      </SectionMessage>
    );
  }
  const r = run.result;
  const leak = r.leak;
  if (run.status === 'FAILED') {
    return (
      <SectionMessage appearance="error" title={`Run ${run.id} stopped`}>
        <Text>{run.errors[run.errors.length - 1]?.message || 'The run could not finish.'}</Text>
        <Text>Everything created so far is labelled kitrerun-{run.id.toLowerCase()} so it can be found and cleaned up.</Text>
      </SectionMessage>
    );
  }
  const notes = [
    ...r.degraded.map((d) => `${d.newKey}: created without some fields (${d.reason}).`),
    ...r.failedItems.map((f) => `${f.key}: not created (${f.reason}).`),
    ...r.linkErrors.map((l) => `Link ${l.inwardKey || ''} → ${l.outwardKey || ''}: ${l.reason}`),
    ...r.pageFailures.map((p) => `"${p.title}": not rewritten (${p.reason}).`),
  ];
  return (
    <Stack space="space.200">
      <SectionMessage appearance={leak && leak.leaks === 0 ? 'success' : 'warning'} title={`${run.instanceName} is ready`}>
        <Text>
          {plural(run.progress.items.done, 'work item')} created{run.hasRunbook ? `, ${plural(run.progress.pages.total, 'runbook page')} copied, ${plural(r.references, 'reference')} updated` : ''}.
        </Text>
        {leak && (
          <Text>
            <Strong>Leak check:</Strong> {leak.leaks} reference{leak.leaks === 1 ? '' : 's'} to template items remain
            {leak.kept ? ` · ${leak.kept} outside the kit kept` : ''}{leak.notRewritten ? ` · ${leak.notRewritten} in code blocks left as written` : ''}.
          </Text>
        )}
      </SectionMessage>
      <Inline space="space.200">
        {r.newEpicUrl && <Link href={r.newEpicUrl} openNewTab>Open new epic {r.newEpicKey}</Link>}
        {r.newRunbookUrl && <Link href={r.newRunbookUrl} openNewTab>Open new runbook</Link>}
      </Inline>
      {leak?.details?.length > 0 && (
        <DynamicTable rowsPerPage={8}
          head={{ cells: [{ key: 'w', content: 'Where' }, { key: 'k', content: 'Kind' }, { key: 'f', content: 'Reference' }, { key: 'n', content: 'Note' }] }}
          rows={leak.details.map((d, i) => ({ key: String(i), cells: [{ key: 'w', content: d.page || d.item }, { key: 'k', content: KIND[d.kind] || d.kind }, { key: 'f', content: d.from }, { key: 'n', content: d.note || 'still points at the template' }] }))} />
      )}
      {notes.length > 0 && (
        <SectionMessage appearance="warning" title="Notes">
          {notes.map((n) => <Text key={n}>{n}</Text>)}
        </SectionMessage>
      )}
    </Stack>
  );
}

const App = () => {
  const [ctx, setCtx] = useState(null);
  const [error, setError] = useState(null);
  const [params, setParams] = useState(null);
  const [plan, setPlan] = useState(null);
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [approveErrors, setApproveErrors] = useState([]);

  useEffect(() => {
    invoke('runContext').then(async (res) => {
      if (res.error) { setError(res.error); return; }
      if (res.activeRunId) {
        const r = await invoke('getRun', { runId: res.activeRunId });
        if (r.run) setRun(r.run); else setError(r.error);
        return;
      }
      setCtx(res);
      setParams({
        instanceName: '',
        variables: Object.fromEntries(res.variables.map((v) => [v, ''])),
        newAnchor: res.epic.duedate || res.today,
        anchorField: 'duedate',
        mode: 'working',
        targetProjectKey: res.defaultProjectKey,
        keepAssignees: true,
      });
    });
  }, []);

  // Drive the run: one bounded step per call until it finishes.
  useEffect(() => {
    if (!run || TERMINAL.includes(run.status)) return undefined;
    let cancelled = false;
    const wait = run.status === 'COPYING' ? 1500 : 200;
    const t = setTimeout(async () => {
      const res = await invoke('step', { runId: run.id });
      if (cancelled) return;
      if (res.error) { setError(res.error); return; }
      setRun(res.run);
    }, wait);
    return () => { cancelled = true; clearTimeout(t); };
  }, [run]);

  const doPreview = async () => {
    setBusy(true);
    const res = await invoke('preview', { params });
    setBusy(false);
    if (res.error) setError(res.error); else setPlan(res.plan);
  };

  const doApprove = async () => {
    setBusy(true);
    const res = await invoke('approve', { params, digest: plan.digest });
    setBusy(false);
    if (res.error) { setError(res.error); return; }
    if (!res.ok) {
      setApproveErrors(res.errors || []);
      if (res.plan) setPlan(res.plan);
      return;
    }
    const r = await invoke('getRun', { runId: res.runId });
    setRun(r.run);
  };

  if (error) return <SectionMessage appearance="error" title="Kit Rerun couldn't continue"><Text>{error}</Text></SectionMessage>;
  if (run) {
    return (
      <Stack space="space.200">
        <Heading size="small">{TERMINAL.includes(run.status) ? 'Result' : 'Running'}</Heading>
        {TERMINAL.includes(run.status) ? <Result run={run} /> : <Progress run={run} />}
      </Stack>
    );
  }
  if (!ctx || !params) return <Inline alignInline="center"><Spinner label="Reading the kit" /></Inline>;
  return (
    <Stack space="space.200">
      <Heading size="small">{plan ? 'Preview' : `Run kit: ${ctx.epic.key} ${ctx.epic.summary}`}</Heading>
      <Errors list={approveErrors} />
      {plan
        ? <Preview plan={plan} busy={busy} onBack={() => { setPlan(null); setApproveErrors([]); }} onApprove={doApprove} />
        : <Form ctx={ctx} params={params} setParams={setParams} onPreview={doPreview} busy={busy} />}
    </Stack>
  );
};

ForgeReconciler.render(<App />);
