import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, { Heading, Text, Strong, Lozenge, DynamicTable, Button, Stack, Inline, Textfield, SectionMessage, Tabs, TabList, Tab, TabPanel, Select, Label, ErrorMessage } from '@forge/react';
import { answerLine } from './answer.js';
import { invoke } from '@forge/bridge';

const APPEAR = {
  GHOST: 'removed', GHOST_NO_SNAPSHOT: 'removed', CANNOT_DETERMINE: 'moved', NOT_MEASURED: 'moved',
  AUTOMATION_APP: 'inprogress', NO_APPROVAL_RECORD: 'default', STANDARD: 'default', PERSON: 'success',
};

const LABEL = {
  GHOST: 'Ghost', GHOST_NO_SNAPSHOT: 'Ghost (no snapshot)', CANNOT_DETERMINE: 'Cannot determine', NOT_MEASURED: 'Not measured',
  AUTOMATION_APP: 'Automation (app)', NO_APPROVAL_RECORD: 'No approval record', STANDARD: 'Standard', PERSON: 'Person',
};
const byVerdict = (c) => Object.keys(LABEL).filter((k) => c && c.byVerdict && c.byVerdict[k]).map((k) => `${LABEL[k]} ${c.byVerdict[k]}`).join(' · ');

const head = { cells: [
  { key: 'key', content: 'Change' }, { key: 'verdict', content: 'Verdict' }, { key: 'credited', content: 'Jira credits' },
  { key: 'vote', content: 'Their recorded vote' }, { key: 'sentence', content: 'What the records say' }, { key: 'rt', content: 'Request type' },
] };

function rowsFor(rows) {
  return rows.map((r) => ({ key: r.key, cells: [
    { key: 'key', content: <Strong>{r.key}</Strong> },
    { key: 'verdict', content: <Stack space="space.050"><Lozenge appearance={APPEAR[r.verdict] || 'default'} isBold={r.red}>{r.label}</Lozenge>{r.answer && <Text size="small">{answerLine(r.answer)}</Text>}</Stack> },
    { key: 'credited', content: r.credited },
    { key: 'vote', content: r.recordedVote },
    { key: 'sentence', content: <Text>{r.sentence} {r.action}</Text> },
    { key: 'rt', content: r.requestType },
  ] }));
}


const rtLabel = (r) => `${r.projectKey} · ${r.name} (${r.issueTypeName || 'issue type ' + r.issueTypeId})`;

const Settings = ({ onSaved }) => {
  const [s, setS] = useState(null);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const [newId, setNewId] = useState('');
  const load = useCallback(() => invoke('getSettings').then((r) => {
    setS(r);
    if (r && r.ok) setForm({
      periodDays: r.periodDays == null ? '' : String(r.periodDays),
      changeRequestTypes: r.changeRequestTypes, standardRequestTypes: r.standardRequestTypes,
      exceptionProjectKey: r.exception ? r.exception.projectKey : '', exceptionIssueTypeId: r.exception ? r.exception.issueTypeId : '',
      viewers: r.viewers,
    });
  }).catch(() => setMsg({ sentence: 'Settings could not load. Reload to try again.' })), []);
  useEffect(() => { load(); }, [load]);
  if (!s || !form) return <Text>{msg ? msg.sentence : 'Loading settings…'}</Text>;
  if (!s.ok) return <SectionMessage appearance="warning" title={s.sentence}><Text>{s.action}</Text></SectionMessage>;
  const opts = s.requestTypes.map((r) => ({ label: rtLabel(r), value: r.id }));
  const changeOpts = s.requestTypes.filter((r) => form.changeRequestTypes.length ? form.changeRequestTypes.includes(r.id) : (r.systemChange && r.changeLike)).map((r) => ({ label: rtLabel(r), value: r.id }));
  const pick = (list, ids) => list.filter((o) => ids.includes(o.value));
  const err = (f) => (msg && msg.errors ? msg.errors.filter((e) => e.field === f) : []).map((e, i) => <ErrorMessage key={f + i}>{e.sentence}</ErrorMessage>);
  const set = (k, v) => setForm({ ...form, [k]: v });
  const save = async () => {
    setSaving(true);
    const r = await invoke('saveSettings', form).catch(() => ({ ok: false, sentence: 'Nothing was saved: the app did not answer.', action: 'Try again in a minute.', errors: [] }));
    setMsg(r); setSaving(false);
    if (r.ok) { await load(); onSaved && onSaved(); }
  };
  const typeOpts = (s.exceptionTypes || []).map((t) => ({ label: t.name, value: t.id }));
  return (
    <Stack space="space.200">
      {s.failure && <SectionMessage appearance="warning"><Text>{s.failure}</Text></SectionMessage>}
      <Stack space="space.050">
        <Label labelFor="periodDays">Scan period (days; empty = all time)</Label>
        <Textfield id="periodDays" name="periodDays" value={form.periodDays} onChange={(e) => set('periodDays', e.target.value)} />
        {err('periodDays')}
      </Stack>
      <Stack space="space.050">
        <Label labelFor="changeRequestTypes">Request types that are changes</Label>
        <Text size="small">Leave empty for the default: request types on the "[System] Change" issue type whose name reads like a change (change, deploy, release). Others (laptop operations, an HR "Change request") count only if you choose them.</Text>
        <Select inputId="changeRequestTypes" isMulti options={opts} value={pick(opts, form.changeRequestTypes)} onChange={(v) => set('changeRequestTypes', (v || []).map((o) => o.value))} placeholder={`Default: ${s.requestTypes.filter((r) => r.systemChange && r.changeLike).length} change-like request types`} />
        {err('changeRequestTypes')}
      </Stack>
      <Stack space="space.050">
        <Label labelFor="standardRequestTypes">Standard (pre-approved) changes</Label>
        <Text size="small">A change of one of these request types with no approval step reads "Standard", not "No approval record".</Text>
        <Select inputId="standardRequestTypes" isMulti options={changeOpts} value={pick(changeOpts, form.standardRequestTypes)} onChange={(v) => set('standardRequestTypes', (v || []).map((o) => o.value))} />
        {err('standardRequestTypes')}
      </Stack>
      <Stack space="space.050">
        <Label labelFor="exceptionProjectKey">Exception project (key)</Label>
        <Text size="small">When the credited person answers "No, this was not me", the app opens a linked work item here. Empty = no item; the answer is still recorded.</Text>
        <Textfield id="exceptionProjectKey" name="exceptionProjectKey" value={form.exceptionProjectKey} onChange={(e) => set('exceptionProjectKey', e.target.value.toUpperCase())} placeholder="e.g. EXC" />
        {err('exceptionProjectKey')}
        {typeOpts.length > 0 && <Select inputId="exceptionIssueTypeId" options={typeOpts} value={typeOpts.find((o) => o.value === form.exceptionIssueTypeId) || null} onChange={(v) => set('exceptionIssueTypeId', v ? v.value : '')} />}
        {err('exceptionIssueTypeId')}
      </Stack>
      <Stack space="space.050">
        <Label labelFor="viewer">Who else can open this page (and ask the Rovo tool)</Label>
        <Text size="small">Jira admins always can. Add others, for example an auditor with the Guest role, by Atlassian account id.</Text>
        {form.viewers.length === 0 && <Text>No other viewers yet.</Text>}
        {form.viewers.map((id) => (
          <Inline key={id} space="space.100"><Text>{id}</Text><Button appearance="subtle" onClick={() => set('viewers', form.viewers.filter((x) => x !== id))}>Remove</Button></Inline>
        ))}
        <Inline space="space.100">
          <Textfield id="viewer" name="viewer" placeholder="Atlassian account id" value={newId} onChange={(e) => setNewId(e.target.value)} />
          <Button onClick={() => { set('viewers', [...form.viewers, newId.trim()]); setNewId(''); }} isDisabled={!newId.trim()}>Add viewer</Button>
        </Inline>
        {err('viewers')}
      </Stack>
      <Inline space="space.100"><Button appearance="primary" onClick={save} isDisabled={saving}>{saving ? 'Saving…' : 'Save settings'}</Button></Inline>
      {msg && msg.sentence && <SectionMessage appearance={msg.ok ? 'success' : 'warning'}><Text>{msg.sentence} {msg.action}</Text></SectionMessage>}
    </Stack>
  );
};

const App = () => {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const load = useCallback(() => invoke('getPage').then(setD).catch(() => setNote('The page could not load. Reload to try again.')), []);

  const scan = useCallback(async (force) => {
    setBusy('Scanning…');
    let first = true;
    for (let i = 0; i < 200; i++) {
      const p = await invoke('scanNow', { force: first && force }).catch(() => null);
      first = false;
      if (!p) { setNote('The scan stopped. The hourly re-check will continue it.'); break; }
      if (p.allowed === false || p.error) { setNote(p.sentence); break; }
      setBusy(p.sentence);
      if (p.phase === 'done' || p.phase === 'failed') { if (p.phase === 'failed') setNote(p.sentence); break; }
      if (p.busy) await new Promise((r) => setTimeout(r, 3000));
    }
    setBusy('');
    await load();
  }, [load]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (d && d.allowed && d.admin && !d.scan && !busy) scan(false); }, [d]);

  if (!d) return <Text>Loading…</Text>;
  if (d.error || d.allowed === false) return <SectionMessage appearance="warning" title={d.sentence}><Text>{d.action}</Text></SectionMessage>;

  const h = d.health || {};
  const last = h.lastScan;
  const main = (
    <Stack space="space.200">
      <Text><Strong>{d.countsLine}</Strong></Text>
      {d.counts && d.counts.total > 0 && <Text>{byVerdict(d.counts)}</Text>}
      <Text>Each row compares who Jira credits with the approval (History) against that person's own vote in the approvals record.</Text>
      {busy && <SectionMessage appearance="information"><Text>{busy}</Text></SectionMessage>}
      {note && <Text>{note}</Text>}
      <DynamicTable head={head} rows={rowsFor(d.rows)} rowsPerPage={50} emptyView="No changes scanned yet." />
      <Heading as="h3">About</Heading>
      <Text>Version {h.build} · mode: {h.mode}</Text>
      <Text>Last scan: {last ? `${last.finishedAt} · ${last.total} changes · ${last.jql}` : 'none yet'}</Text>
      <Text>Approval-time events seen: {h.trigger ? h.trigger.events : 0} · snapshots stored: {h.trigger ? h.trigger.snapshots : 0}</Text>
      {d.schedule && <Text>Hourly re-check: {d.schedule.runs} run{d.schedule.runs === 1 ? '' : 's'} · last {d.schedule.lastStartAt}{d.schedule.last ? ` (${d.schedule.last.phase}, ${d.schedule.last.done} of ${d.schedule.last.total})` : ''}</Text>}
      {!d.schedule && <Text>Hourly re-check: not run yet</Text>}
      {d.admin && d.mcpCalls && d.mcpCalls.length > 0 && <Text>Rovo tool calls: {d.mcpCalls.slice(0, 5).map((c) => `${c.at} ${c.key} ${c.outcome}`).join(' · ')}</Text>}
      {d.admin && <Inline space="space.100"><Button onClick={() => scan(true)} isDisabled={!!busy}>Scan now</Button></Inline>}
    </Stack>
  );
  if (!d.admin) return main;
  return (
    <Tabs id="ghost-tabs">
      <TabList><Tab>Changes</Tab><Tab>Settings</Tab></TabList>
      <TabPanel>{main}</TabPanel>
      <TabPanel><Settings onSaved={load} /></TabPanel>
    </Tabs>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
