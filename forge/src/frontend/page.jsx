import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, { Heading, Text, Strong, Lozenge, DynamicTable, Button, Stack, Inline, Textfield, SectionMessage } from '@forge/react';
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
    { key: 'verdict', content: <Lozenge appearance={APPEAR[r.verdict] || 'default'} isBold={r.red}>{r.label}</Lozenge> },
    { key: 'credited', content: r.credited },
    { key: 'vote', content: r.recordedVote },
    { key: 'sentence', content: <Text>{r.sentence} {r.action}</Text> },
    { key: 'rt', content: r.requestType },
  ] }));
}

const App = () => {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [newId, setNewId] = useState('');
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

  const saveViewers = async (ids) => { const r = await invoke('setViewers', { accountIds: ids }); setNote(r.sentence); await load(); };
  const h = d.health || {};
  const last = h.lastScan;
  return (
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
      {d.admin && (
        <Stack space="space.100">
          <Inline space="space.100">
            <Button onClick={() => scan(true)} isDisabled={!!busy}>Scan now</Button>
          </Inline>
          <Heading as="h3">Who can open this page</Heading>
          <Text>Jira admins always can. Others (for example an auditor with the Guest role) need their account id here.</Text>
          {d.viewers.length === 0 && <Text>No other viewers yet.</Text>}
          {d.viewers.map((id) => (
            <Inline key={id} space="space.100"><Text>{id}</Text><Button appearance="subtle" onClick={() => saveViewers(d.viewers.filter((x) => x !== id))}>Remove</Button></Inline>
          ))}
          <Inline space="space.100">
            <Textfield name="accountId" placeholder="Atlassian account id" value={newId} onChange={(e) => setNewId(e.target.value)} />
            <Button onClick={() => { saveViewers([...d.viewers, newId]); setNewId(''); }} isDisabled={!newId}>Add viewer</Button>
          </Inline>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
