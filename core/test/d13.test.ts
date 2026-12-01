// D13 (judges round build-r4, hound D3 / ADV-05-9): a 404 on the approvals read says only "not found". Jira answers 404
// for a deleted change, a moved one and one hidden from the app alike, so the row must not assert a deletion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRecords, errorRowFor, ERROR_TABLE, REASON_COPY } from '../src/index.ts';

const VARS = { name: 'x', key: 'CHG-1', requestType: '', required: '', approved: '', step: '', status: '' };

test('D13: a plain 404 is "not found" (deleted, moved or hidden), never "This change was deleted"', () => {
  const row = errorRowFor({ kind: 'error', status: 404 });
  assert.equal(row.reason, 'not_found');
  assert.equal(row.verdict, 'NOT_MEASURED');
  const r = classifyRecords({ key: 'CHG-1', approvals: { kind: 'error', status: 404 }, changelog: [] });
  assert.equal(r.verdict, 'NOT_MEASURED');
  assert.equal(r.reason, 'not_found');
  assert.equal(r.sentence, 'Jira answered 404 (not found) for this change: it was deleted, moved, or is hidden from the app. The app cannot tell which.');
  assert.doesNotMatch(`${r.sentence} ${r.action}`, /was deleted after the scan|why it was deleted/);
  assert.match(r.action, /Open the change in Jira/);
});

test('D13: no reason code or sentence asserts a deletion the app cannot observe', () => {
  assert.ok(!ERROR_TABLE.some((x) => (x.reason as string) === 'issue_deleted'));
  assert.ok(!('issue_deleted' in REASON_COPY));
  for (const [code, c] of Object.entries(REASON_COPY)) assert.doesNotMatch(`${c.sentence(VARS)} ${c.action(VARS)}`, /\bThis change was deleted\b/, code);
  // the 404 that does mean something specific keeps its own row
  assert.equal(errorRowFor({ kind: 'error', status: 404, i18nKey: 'sd.customerview.error.vpOriginMissing' }).reason, 'not_service_request');
});
