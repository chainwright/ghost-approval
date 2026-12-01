// D16 (D14 todo #3, r4 hound): one change's approvals read answered 403 once (ITO-173, 2026-12-01T14:10:23Z) and the row
// said "The app can't read approvals in this project", a claim about the whole project from one refused read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRecords, errorRowFor, REASON_COPY } from '../src/index.ts';

const VARS = { name: 'x', key: 'CHG-1', requestType: '', required: '', approved: '', step: '', status: '' };

test('D16: a 401 or 403 on one change is said about that change, not about the project', () => {
  for (const status of [401, 403]) {
    assert.equal(errorRowFor({ kind: 'error', status }).reason, 'no_access');
    const r = classifyRecords({ key: 'CHG-1', approvals: { kind: 'error', status }, changelog: [] });
    assert.deepEqual([r.verdict, r.reason], ['NOT_MEASURED', 'no_access']);
    assert.equal(r.sentence, "Jira refused the app's read of this change's approvals record (401 or 403). That is one refused read: the app cannot tell from it whether the whole project is closed to it.");
    assert.doesNotMatch(`${r.sentence} ${r.action}`, /can't read approvals in this project/);
    assert.match(r.action, /re-check reads it again/);
    assert.match(r.action, /many changes of one space/);
  }
  // the asUser fallback keeps its own, narrower sentence
  assert.match(REASON_COPY.no_access_as_user.sentence(VARS), /Your own Jira account can't open this service space/);
});
