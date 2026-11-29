import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Strong, Lozenge, Stack, SectionMessage } from '@forge/react';
import { invoke } from '@forge/bridge';

const APPEAR = {
  GHOST: 'removed', GHOST_NO_SNAPSHOT: 'removed', CANNOT_DETERMINE: 'moved', NOT_MEASURED: 'moved',
  AUTOMATION_APP: 'inprogress', NO_APPROVAL_RECORD: 'default', STANDARD: 'default', PERSON: 'success',
};

const App = () => {
  const [d, setD] = useState(null);
  useEffect(() => { invoke('getPanel').then(setD).catch(() => setD({ show: true, sentence: 'Could not load. Reload to try again.' })); }, []);
  if (!d) return <Text>Loading…</Text>;
  if (!d.row) return <Text>{d.sentence}</Text>;
  const r = d.row;
  return (
    <Stack space="space.100">
      <Lozenge appearance={APPEAR[r.verdict] || 'default'} isBold={r.red}>{r.label}</Lozenge>
      <Text><Strong>Jira credits:</Strong> {r.credited} · <Strong>Their recorded vote:</Strong> {r.recordedVote}</Text>
      <Text>{r.sentence}</Text>
      <Text>{r.action}</Text>
      {d.wasThisYou && (
        <SectionMessage appearance="warning" title={d.wasThisYou.question}><Text>{d.wasThisYou.note}</Text></SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
