# Ghost Approval: core classifier

The core takes the Jira records of one change and says who really approved it. It compares two records that Jira keeps separately: the History entry that moved the change past approval (who Jira credits) and the approvals record (whose vote is recorded). When they disagree, the row is a ghost: "Jira credits Lee. Lee's own vote is still pending."

`core/src` has no Forge, Node or network imports (the tests use `node:test`, `node:fs` and `node:path`). A test checks that `src/` imports only its own files. The Forge layer (D3) reads Jira and passes plain JSON in.

## What the core does

- Finds the approval transition: the first status change in History from 1 s before to 10 s after the step's `completedDate`. The measured lag is 0.11–0.18 s (106–184 ms) on all 40 records that have an approved step; a test asserts it.
- Reads the credited person's own vote from the best record it has:
  - a full list (admin read, or the approval-time trigger snapshot);
  - or an `asApp` re-read, which on group steps listed only approvers who decided. Measured on 6 records (D1: 2 ghosts, 2 hands, 2 no-records); Atlassian's API reference does not document it.
- Returns one row per change: `verdict`, `credited`, `recordedVote` and its source, `sentence`, `action`, and evidence (transition id, step id, views read, notes).

| Verdict | When |
|---|---|
| PERSON | The credited person's own approved vote is recorded. An agent acting on that person's account would look the same; agent approvals were not tested |
| AUTOMATION_APP | The transition author has `accountType: app`, e.g. Automation for Jira with its default actor. Never a ghost |
| GHOST | Step approved, credited person is a person, their own vote is `pending`, `declined` or missing from a full list. On screen: "Approval not attributable (ghost)" |
| GHOST_NO_SNAPSHOT | Same, seen only on an `asApp` re-read of a group step with the trigger snapshot lost. Copy: "No vote from Lee is recorded on this read", with the 2-of-2 measurement it rests on |
| NO_APPROVAL_RECORD | `404 vpOriginMissing` (not a service request) or `200, size 0` (no approval step) |
| STANDARD | No approval step, and the request type is on the admin's standard-change list |
| CANNOT_DETERMINE | Records disagree, fewer votes than required, condition unknown, author type unknown, transition not found, or a filtered read on an unknown step type |
| NOT_MEASURED | Approvals or History not read, or the read failed (401/403/404/429/5xx). Never PERSON |

Wording follows PLAN §9.2. "Lee's own vote is still pending" appears when the record read shows `pending` (a full list, or a filtered read that still lists the pending vote). `declined` reads "recorded as declined". An absent vote reads "No vote from Lee is recorded". All sentences and actions are in `src/errors.ts` (the §7/§9.6 error table plus copy for every reason code). No raw `err.message` reaches a row.

### Essential and enrichment inputs

- **Essential:** the approvals re-read and History. Either one missing → NOT_MEASURED.
  - A trigger snapshot alone is not enough (C6). The re-read wins when the two disagree.
- **Enrichment:** step type, trigger snapshot, request type, standard-change list, required votes.
  - Missing enrichment never upgrades a row.
  - Without a step type, an absent vote on a filtered read is CANNOT_DETERMINE, not a ghost.
  - Without a required-vote count, the credited person's own approved vote is enough for PERSON. With a count, an unmet count is CANNOT_DETERMINE.

## What the core does not do

- It does not call Jira or read the clock. It does not log, store or send anything.
- It does not decide who set up a rule. Forge apps can't call the Automation rule API today (community reports after its GA; JRACLOUD-95867), so the app infers "likely a rule" and says so.
- It does not check post-approval drift; Change Decision Evidence does that.
- It does not read the workflow approval condition. `requiredVotes` comes in from outside, and its `asApp` read is untested.
- It does not guess step type from the project. It uses the caller's value, or falls back to which approver field (`Approver groups` / `Approvers`) was set in History.
- It treats `accountType: customer` as a person. No fixture has a customer approver.

## Auditor population (Forge layer, D7)

The core stays per change. The Forge page adds what an auditor keeps:

- **Period.** A calendar quarter or a custom range, in whole UTC days, on the date the approval step was decided (JSM `completedDate`). A change with no decided step is placed by its created date; one with neither date is outside every period and counted. The headline names the period.
- **Freeze.** "Freeze this population" stores the rows of the last scan in that period: JQL, the request types in plain words (and how many other request types' changes were left out), count, scan time, "truncated at N" if the scan hit its cap, and a SHA-256 fingerprint over the sorted (key, verdict, credited, recorded vote, approval completed) rows. The frozen view is read-only. Later scans show "changed since freeze: N rows" with the list.
- **Export.** CSV (fingerprint and method in the header) or JSON of a frozen population, one click, for admins and the viewer list (an auditor as a Guest). Only frozen data, only projects on the app's allow-list. Live rows are never exported.
- Freezing populations per period is not new: NexusGRC Compliance for Jira 2.0.0 freezes JQL keys, count and a fingerprint. What is new here is the per-row ghost verdict inside the frozen population.
- Not built: an "implemented while approval pending" rule. A pending or declined step now says what to check in History (copy only; a rule engine is out of scope).

## Result on the 45 real records

The records come from site one-atlas-tgca (dev): spike 4, spike 5, CDE test 2 and D1. They are redacted by `tools/build_fixtures.py`. Ground truth is how each approval was really made in the spike (the builder's own label), not a classifier output. Limits: one site, one human approver (the builder), and every ghost was made on purpose.

**Confusion table (default input, `npm test` prints it): 45/45.**

| Ground truth \ verdict | PERSON | AUTOMATION_APP | GHOST | NO_APPROVAL_RECORD |
|---|---:|---:|---:|---:|
| ghost (11) | 0 | 0 | 11 | 0 |
| hand (22) | 22 | 0 | 0 | 0 |
| app (7) | 0 | 7 | 0 | 0 |
| no-record (5) | 0 | 0 | 0 | 5 |

**Default input.** This is the record the Forge app would hold:
- the D1 `asApp` view where one was measured (6 records), else the admin read;
- the trigger snapshot where one was saved (19 records).

**Caveat.** 39 of 45 records have admin reads only, and those list every approver. To show what the app sees with no snapshot, a second pass applies the D1 rule to every group step (an `asApp` read lists only approvers who decided) and drops the snapshot. That pass is also 45/45:
- 10 ENGS ghosts become GHOST_NO_SNAPSHOT;
- ITO-9652 stays GHOST, because it is a user-field step and its pending vote stays visible;
- hand, app and no-record rows don't change.

The measured `asApp` view exists for 2 ghosts, 2 hands and 2 no-records only. The other 39 `asApp` rows are simulated.

Per record (`npm run report`):

| # | Key | Source | Ground truth | Verdict | Verdict, asApp only (simulated) | Jira credits | Recorded vote (source) |
|---:|---|---|---|---|---|---|---|
| 1 | ENGS-31 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 2 | ENGS-32 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 3 | ENGS-33 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 4 | ENGS-34 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 5 | ENGS-35 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 6 | ENGS-36 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 7 | ENGS-37 | spike5 | app | AUTOMATION_APP | AUTOMATION_APP | Automation for Jira (app) | – |
| 8 | ENGS-38 | spike5 | app | AUTOMATION_APP | AUTOMATION_APP | Automation for Jira (app) | – |
| 9 | ENGS-39 | spike5 | app | AUTOMATION_APP | AUTOMATION_APP | Automation for Jira (app) | – |
| 10 | ENGS-40 | spike5 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 11 | ENGS-41 | spike5 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 12 | ENGS-42 | spike5 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 13 | ENGS-43 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 14 | ENGS-47 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 15 | ENGS-48 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 16 | ENGS-49 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 17 | ENGS-50 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 18 | ENGS-51 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 19 | ENGS-52 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 20 | ENGS-53 | spike5 | app | AUTOMATION_APP | AUTOMATION_APP | Automation for Jira (app) | – |
| 21 | ENGS-54 | spike5 | app | AUTOMATION_APP | AUTOMATION_APP | Automation for Jira (app) | – |
| 22 | ENGS-55 | spike5 | app | AUTOMATION_APP | AUTOMATION_APP | Automation for Jira (app) | – |
| 23 | ENGS-56 | spike5 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 24 | ENGS-57 | spike5 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 25 | ENGS-58 | spike5 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 26 | ENGS-44 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 27 | ENGS-45 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 28 | ENGS-46 | spike5 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 29 | ITO-9642 | spike4 | app | AUTOMATION_APP | AUTOMATION_APP | Automation for Jira (app) | – |
| 30 | ITO-9645 | spike4 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 31 | ITO-9652 | spike4 | ghost | GHOST | GHOST | Roman P. (atlassian) | pending (admin-rest) |
| 32 | ENGS-59 | cde2 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 33 | ENGS-60 | cde2 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (admin-rest) |
| 34 | ENGS-61 | cde2 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 35 | ENGS-62 | cde2 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 36 | ENGS-63 | cde2 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (admin-rest) |
| 37 | SECOPS-165 | spike5 | no-record | NO_APPROVAL_RECORD (not_service_request) | NO_APPROVAL_RECORD | – | – |
| 38 | ENGS-64 | d1 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (asApp) |
| 39 | ENGS-65 | d1 | hand | PERSON | PERSON | Roman P. (atlassian) | approved (asApp) |
| 40 | ENGS-66 | d1 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (snapshot) |
| 41 | ENGS-67 | d1 | ghost | GHOST | GHOST_NO_SNAPSHOT | Roman P. (atlassian) | pending (snapshot) |
| 42 | ENGS-68 | d1 | no-record | NO_APPROVAL_RECORD (not_service_request) | NO_APPROVAL_RECORD | – | – |
| 43 | ENGS-69 | d1 | no-record | NO_APPROVAL_RECORD (not_service_request) | NO_APPROVAL_RECORD | – | – |
| 44 | ITO-9641 | d1-readonly | no-record | NO_APPROVAL_RECORD (no_approval_step) | NO_APPROVAL_RECORD | – | – |
| 45 | ITS-6263 | d1-readonly | no-record | NO_APPROVAL_RECORD (no_approval_step) | NO_APPROVAL_RECORD | – | – |

## Tests

```
cd core
npm install          # typescript 5.6.3, @types/node 22.10.2 (exact pins)
npm test             # node --test, Node 24 type stripping, no network
npx tsc --noEmit -p .
npm run report       # the per-record table above
```

`test/claims.test.ts` covers C1–C8 (PLAN §7, amended §9):

| Claim | What the tests assert |
|---|---|
| C1 | 11/11 ghosts: GHOST, credited Roman P., vote `pending`, exact sentence |
| C1, §9.2 | `asApp`-only: GHOST_NO_SNAPSHOT with "No vote … is recorded" (2/2 measured) |
| C2 | 22/22 hand records are PERSON in the admin and default views; 2/2 on a measured `asApp` view; the other 20 `asApp` rows are simulated (second pass) |
| C3 | 7/7 app records are AUTOMATION_APP |
| C4 | Missing approvals → NOT_MEASURED (45/45). Missing History → NOT_MEASURED (40/40). Every error status → NOT_MEASURED |
| C5 | `requiredVotes: 2` or an unknown condition → CANNOT_DETERMINE (22/22). Ghosts stay GHOST |
| C6 | The re-read wins over a contradicting snapshot (22/22). A snapshot alone → NOT_MEASURED. A snapshot from another transition is ignored. An actor mismatch → CANNOT_DETERMINE |
| C7 | The MCP allow-list guard refuses off-list projects and callers (45 keys × 3) and malformed keys |
| C8 | Every row has a sentence and an action. No raw Jira `errorMessage` appears. No `.message` in `src/` |
| Purity | `src/` imports only `./*.ts`. No `@forge/`, `node:`, `fetch`, clock or randomness |

`test/properties.test.ts` holds the "does not" properties, run as exhaustive enumerations:

| Property | Cases |
|---|---|
| A hand approval is never GHOST | 1,104 |
| An app author is never GHOST, whatever the votes say | 168 |
| Missing approvals is never PERSON or a pass | 540 |
| GHOST_NO_SNAPSHOT on a group step if and only if the credited is a person, `finalDecision` is approved and no vote of theirs shows | 135 synthetic inputs, exactly 4 hits |
| The standard-change list changes only "no approval step" rows | 45 |
| The approval transition is found on 40/40 approved records, never the Review → Authorize entry | 40 |
