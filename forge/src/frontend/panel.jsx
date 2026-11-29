import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, { Text, Strong, Lozenge, Stack, Inline, Button, TextArea, Label, SectionMessage } from '@forge/react';
import { invoke } from '@forge/bridge';
import { answerLine } from './answer.js';

const APPEAR = {
  GHOST: 'removed', GHOST_NO_SNAPSHOT: 'removed', CANNOT_DETERMINE: 'moved', NOT_MEASURED: 'moved',
  AUTOMATION_APP: 'inprogress', NO_APPROVAL_RECORD: 'default', STANDARD: 'default', PERSON: 'success',
};

const App = () => {
  const [d, setD] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const load = useCallback(() => invoke('getPanel').then(setD).catch(() => setD({ show: true, sentence: 'Could not load. Reload to try again.' })), []);
  useEffect(() => { load(); }, [load]);
  const send = async (answer) => {
    setBusy(true);
    const r = await invoke('answer', { answer, note }).catch(() => ({ ok: false, sentence: 'Your answer did not reach the app.', action: 'Send it again; nothing is recorded twice.' }));
    setRes(r); setBusy(false);
    await load();
  };
  if (!d) return <Text>Loading…</Text>;
  if (!d.row) return <Text>{d.sentence}</Text>;
  const r = d.row;
  const w = d.wasThisYou;
  const answered = (w && w.answered) || r.answer;
  return (
    <Stack space="space.100">
      <Inline space="space.100"><Lozenge appearance={APPEAR[r.verdict] || 'default'} isBold={r.red}>{r.label}</Lozenge>{answered && <Text>{answerLine(answered)}</Text>}</Inline>
      <Text><Strong>Jira credits:</Strong> {r.credited} · <Strong>Their recorded vote:</Strong> {r.recordedVote}</Text>
      <Text>{r.sentence}</Text>
      {!answered && <Text>{r.action}</Text>}
      {w && !w.answered && (
        <SectionMessage appearance="warning" title={w.question}>
          <Stack space="space.100">
            <Label labelFor="note">Note (optional)</Label>
            <TextArea id="note" name="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: the CAB rule approves this type for me" />
            <Inline space="space.100">
              {w.options.map((o) => <Button key={o.value} appearance={o.value === 'no' ? 'danger' : 'default'} onClick={() => send(o.value)} isDisabled={busy}>{o.label}</Button>)}
            </Inline>
          </Stack>
        </SectionMessage>
      )}
      {w && w.answered && w.answered.note && <Text>Your note: "{w.answered.note}"</Text>}
      {res && <SectionMessage appearance={res.ok ? 'success' : 'warning'}><Text>{res.sentence} {res.action}</Text></SectionMessage>}
      {w && w.answered && !w.answered.complete && !res && <Button onClick={() => send(w.answered.answer)} isDisabled={busy}>Finish the write-back</Button>}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
