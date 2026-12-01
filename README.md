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
| PERSON | The credited person's own approved vote is recorded. An agent acting on that person's account would look the same: 3 approvals through the Atlassian Rovo MCP tool `decideJsmRequestApproval` on a person's account (our own script as the MCP client, not an LLM) matched 4 hand approvals in the changelog, approvals record, trigger payload and portal (`../d6_agent/AGENT_SPIKE_2026-11-29.md`) |
| APPROVED_AFTER_START | D10. The first History entry that moved the change into an implementation-like status (same name rule as below; a status that is an approval step's own name never counts) is earlier than the earliest approved step's `completedDate`, by more than the 1 s transition window. Replaces PERSON, SELF_APPROVED or AUTOMATION_APP only; a ghost stays a ghost and gets a note. A change approved once before it started and re-approved later is not flagged. Copy: "This change first moved into "Implementing" on …, and its approval step was approved on …: it was approved after it went ahead." On screen: "Approved after it went ahead" |
| NO_APPROVAL_IMPLEMENTED | D10. `200, size 0` (no approval step), the request type is not on the standard-change list, and the current status reads like implementation. On screen: "Implemented with no approval step". Unknown status → stays NO_APPROVAL_RECORD |
| SELF_APPROVED | D8. The credited person's own approved vote is recorded, and that person is the change's reporter (approver = reporter). Only replaces PERSON; a ghost stays a ghost. Needs the reporter, which the population search already reads; unknown → never flagged |
| PROCEEDED_UNAPPROVED | D8. No approval step is approved (pending or declined), yet the change's current status reads like implementation (name contains implement, deploy, releas or complet, and is not the approval step's own status). A name rule, said as such; Jira has no "implementation" flag on a status. Unknown status → stays CANNOT_DETERMINE |
| AUTOMATION_APP | The transition author has `accountType: app`, e.g. Automation for Jira with its default actor. Never a ghost |
| GHOST | Step approved, credited person is a person, their own vote is `pending`, `declined` or missing from a full list. On screen: "Approval not attributable (ghost)" |
| GHOST_NO_SNAPSHOT | On screen: "Approval not attributable (ghost, read after the approval)". Same, seen only on an `asApp` re-read of a group step with the trigger snapshot lost. Copy: "No vote from Lee is recorded on this read", with the 2-of-2 measurement it rests on |
| NO_APPROVAL_RECORD | `404 vpOriginMissing` (not a service request) or `200, size 0` (no approval step) and not in an implementation-like status |
| STANDARD | No approval step, and the request type is on the admin's standard-change list |
| CANNOT_DETERMINE | Records disagree, fewer votes than required, condition unknown, author type unknown, transition not found, a filtered read on an unknown step type, or a step still pending while the change waits in the approval status. An open question, not an exception |
| NOT_MEASURED | Approvals or History not read, or the read failed (401/403/404/429/5xx). Never PERSON. A 401 or 403 reads "Jira refused the app's read of this change's approvals record (401 or 403). That is one refused read: the app cannot tell from it whether the whole project is closed to it." (D16; it used to say the app can't read approvals in this project). A plain 404 reads "Jira answered 404 (not found) for this change: it was deleted, moved, or is hidden from the app. The app cannot tell which." (D13; it used to assert a deletion) |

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

## Auditor population (Forge layer, D7–D9)

The core stays per change. The Forge page adds what an auditor keeps:

- **Exceptions.** Ghost, ghost read after the approval, went ahead without approval, approved after it went ahead, self-approved, and implemented with no approval step. The Exceptions chip counts exactly these rows, and the counter's breakdown adds up to it. Cannot determine and Not measured are listed under them as open questions and are not counted.
- **Period.** A calendar quarter or a custom range, in whole UTC days, on the date the approval step was decided (JSM `completedDate`). A change with no decided step is placed by its created date; one with neither date is outside every period and counted. The headline names the period.
- **Population and the cap (D8).** The scan searches `issuetype in (…) ORDER BY updated DESC, key DESC` and stops at 2,000 changes, so a cap drops the changes untouched the longest, never the current quarter. The admin's scan window is on the updated date. When the cap is hit, the scan records the updated time of the last change it kept. A period is **complete** when every change updated since the period's first day was read, since a change approved (or created) in the period was updated in it too. The page, the freeze and the CSV say complete or incomplete for the chosen period.
- **Freeze.** "Freeze this population" stores the rows of the last scan in that period, with a JQL you can re-run, the request types in plain words and by id, count, scan time, completeness and the fingerprint. The fingerprint covers the header fields (period, JQL, request-type ids, count, truncated, complete, period closed (v4, D13), rows read (v5, D16), the account id that froze it, when) and the first 13 of the 26 columns of every row (22 until 0.13.0-d13; D15 added four rule-candidate columns after them). One display name is in it: the credited person's (column 3, `credited`). Not in it: the scan time, approvers' display names (`approver_names`), the name of who set a disposition (`disposition_by`) or froze the population, `created`, `period_basis`, the `request_type` column, the two self-attested columns, `exception`, `sentence` and the four `rule_candidate…` columns (D15); the page lists both (D13: until 0.12.0-d12 it said "display names" were not hashed, which was false for the credited name; `test/d13.test.ts` edits each field and checks the hash). "Complete" is as of the freeze: a period whose last day has not ended reads "Complete as of <frozen_at>; period still open" (D13). The frozen view is read-only; later scans show "changed since freeze: N rows" with the list. **No freeze is ever deleted automatically (D8):** a site keeps up to 20, and a 21st freeze is refused with a sentence.
- **Reproducible JQL (D8).** For example `issuetype in (10009) AND (cf[10010] in ("Request a change", …) OR cf[10010] is EMPTY) AND updated >= "2026-09-30" AND created < "2027-01-02" ORDER BY key ASC`. Jira's JQL does not match request types by id (`cf[10010] in (108)` returns nothing, measured), so they are matched by name and the ids are printed beside the JQL. The dates are one day wider than the period on each side, because JQL reads dates in the time zone of whoever runs it. The result is a superset of the frozen rows; on our prod Q4 freeze it returned the same 6 keys.
- **Export.** CSV (fingerprint, method, header line, worked example and a 9-line Python recompute in the header) or JSON of a frozen population, one click, for admins and the viewer list. Only frozen data, only projects on the app's allow-list. Live rows are never exported. If projects leave the allow-list after a freeze, their rows are withheld from the file and the header says the fingerprint will not match until they are back.
- Freezing populations per period is not new: NexusGRC Compliance for Jira 2.0.0 freezes JQL keys, count and a fingerprint. What is new here is the per-row ghost verdict inside the frozen population.

### Fingerprint method (v3: freezes made by builds 0.9.0-d9 to 0.12.0-d12; v4, builds 0.13.0-d13 to 0.15.0-d15, adds one header value and v5, from 0.16.0-d16, one more: see the end of this section)

SHA-256, hex, of the UTF-8 bytes of N + 1 lines joined by LF (`\n`), no final newline.

1. Line 1, the header: `["ghost-approval-freeze-v3", period_from, period_to, jql, request_type_ids, count, truncated, complete, frozen_by_account_id, frozen_at]`. The CSV prints it as `# fingerprint_header_line:`, and each value also has its own header line, so editing the period, JQL, ids, count, flags, who froze it or when breaks the hash.
2. Then one line per row, sorted by key (project in code-point order, then the number): the first 13 CSV columns in file order, `[key, verdict, credited, credited_account_id, recorded_vote, approval_completed, approver_decisions, approval_transition_id, approval_step_id, disposition, disposition_reason, disposition_by_account_id, disposition_at]`.
3. Every line is compact JSON: no space after `,` or `:`; non-ASCII characters (for example `—`, `ü`) written as themselves, not as `\u` escapes; every value a string; an empty cell is `""`, never `null`.
4. Undo the spreadsheet guard first: a cell that starts with `= + - @`, tab, CR or `'` got one extra leading `'`; remove that one character.

In Python: `json.dumps(cells, separators=(",", ":"), ensure_ascii=False)` per line. Python's defaults (`", "` separators, `\u2014` escapes) give a different hash.

**Worked example** (made-up account ids; CHG-9 sorts before CHG-10):

```
["ghost-approval-freeze-v3","2026-10-01","2026-12-31","issuetype in (10009) ORDER BY key ASC","108","2","false","true","712020:00000000-0000-4000-8000-0000000000a1","2027-01-04T10:00:00.000Z"]
["CHG-9","NO_APPROVAL_RECORD","—","","—","","","","","","","",""]
["CHG-10","GHOST","Lee Müller","712020:00000000-0000-4000-8000-0000000001ee","pending (approval-time snapshot)","2026-11-03T09:15:00.000Z","step 7 approved: 712020:00000000-0000-4000-8000-0000000001ee=pending@snapshot 2026-11-03T09:15:01.000Z","10457","7","exception","Rule “CAB auto-approve” ran as Lee; no CAB minute.","712020:00000000-0000-4000-8000-0000000000c3","2026-11-04T08:00:00.000Z"]
```

SHA-256: `01797f4b04c527b6eb3576bce24d64c984a204547e568331c97bec13b50644d8` (a forge test recomputes it; so does plain Python with the line above).

Recompute from a CSV alone (the same lines are printed in the file, prefixed `# py| `):

```python
import csv, hashlib, io, json, sys  # usage: python3 recompute.py <this file.csv>
text = open(sys.argv[1], encoding='utf-8', newline='').read(); nl = '\r\n' if '\r\n' in text else '\n'  # LF: the file was copied as text
head = [l for l in text.split(nl) if l.startswith('# ')]
line1 = next(l for l in head if l.startswith('# fingerprint_header_line: ')).split(': ', 1)[1]
body = nl.join(l for l in text.split(nl) if not l.startswith('#'))
rows = list(csv.reader(io.StringIO(body)))[1:]  # rows are already sorted by key in this file
u = lambda c: c[1:] if c.startswith("'") else c  # undo the spreadsheet guard
lines = [line1] + [json.dumps([u(c) for c in r[:13]], separators=(',', ':'), ensure_ascii=False) for r in rows if r]
print(hashlib.sha256('\n'.join(lines).encode('utf-8')).hexdigest())
```

On four Q4 freezes labelled build 0.9.0-d9 (dev as admin, viewer and Guest; prod as admin; 6 rows each; the dev admin and viewer freezes were made on deploy 3.16.0, the last card change came in 3.17.0) this printed the stored fingerprint (`d9/export/b0.9.0-d9_*`). The fingerprint is an unkeyed hash kept next to the data: it shows a change, not who made it. Keep your own copy of it at freeze time.

**v4 (D13, builds 0.13.0-d13 to 0.15.0-d15).** The header line gets one more value, `period_closed`, after `complete`: `["ghost-approval-freeze-v4", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, frozen_by_account_id, frozen_at]`. `complete` is as of `frozen_at`; `period_closed` is `"true"` only when the period's last day (UTC) had ended at `frozen_at`, and `"false"` for an open period and for all dates. The row lines, the 22 columns and the nine Python lines are unchanged (the Python reads the header line as the file prints it). The same two example rows under the v4 header `["ghost-approval-freeze-v4","2026-10-01","2026-12-31","issuetype in (10009) ORDER BY key ASC","108","2","false","true","true","712020:00000000-0000-4000-8000-0000000000a1","2027-01-04T10:00:00.000Z"]` give SHA-256 `f3d0b851f805cb03f4758b3c4b6932e420ac3109b704c0f72383df4673f96785`. A v3 freeze keeps its 10-value header, its own stored method text and the example above, and still verifies; its file and frozen view print "Complete as of …; period still open / closed" worked out from the period and `frozen_at` (comment lines are not hashed).

**v5 (D16, build 0.16.0-d16 and later).** One more header value, `rows_read`, after `period_closed`: `["ghost-approval-freeze-v5", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, rows_read, frozen_by_account_id, frozen_at]`. `rows_read` is `"N of M"`: of the M changes in the scanned population (all periods, not only the frozen one), N had a row read in or after the last finished scan. The app refuses to freeze unless N = M, so a stored v5 freeze always reads "M of M"; what the value adds is the size of the population the rows were checked against, inside the hash. Row lines, the 26 columns and the nine Python lines are unchanged. The same two example rows under the v5 header `["ghost-approval-freeze-v5","2026-10-01","2026-12-31","issuetype in (10009) ORDER BY key ASC","108","2","false","true","true","2 of 2","712020:00000000-0000-4000-8000-0000000000a1","2027-01-04T10:00:00.000Z"]` give SHA-256 `73006707c9d640f55383c009e94bab3096f370786fbb43002780f8c4def276fe`. v3 and v4 freezes keep their own header, method text and example, still verify, and their files say `# rows_read: not recorded: this population was frozen by build …`.

**Older freezes still verify.** A freeze made by build 0.8.0-d8 (v2) hashes an 8-value header (no frozen-by) and the 5 columns `[key, verdict, credited, recorded_vote, approval_completed]`; its CSV keeps the 5-column layout, its own method text, the v2 worked example (`17c3361ae15923fedc281808c12f57277a9754223791cc1c31d9b06f6cc4c362`) and `r[:5]` in the Python. A 0.7.0-d7 freeze hashes the rows only. A test builds a v2 freeze and recomputes it from its file.

### Identity columns, disposition and the follow-up question (D9)

- **Identity (P0 10).** Each exported row carries `credited_account_id`, `approval_transition_id` (the History entry), `approval_step_id` and `approver_decisions`: per step, `step <id> <final decision>: <account id>=<decision>; …`. No mark means the app's read of the approvals record at scan time; Jira's approvals record has no time per approver, so the only time there is the step's `approval_completed`. `@snapshot <time>` means the vote was read from the copy taken at the approval moment. On a group step read later by the app only approvers who decided are listed, so a pending approver appears only with `@snapshot`. `approver_names` repeats the cell with display names (not fingerprinted).
- **Frozen by.** The freeze stores the account id (in the fingerprinted header line) and a display name. The app has no user-read scope: the name comes from records it already read (History authors, approvers) or from one work-item search for a change that account reported, created or is assigned to. No hit → "no display name on record", with the id.
- **Disposition (P0 9).** On every exception row (the six exception verdicts: ghost, ghost read after the approval, went ahead without approval, approved after it went ahead, self-approved, implemented with no approval step) a Jira admin or an account on the admin-set change-manager list records one of: exception, control documented, standard change (pre-approved), with a reason of 3–300 characters. The app stores who and when and keeps earlier dispositions when one is changed. The person Jira credits on the row cannot record it (D16, below); a disposition that person recorded on a build up to 0.15.0-d15 stays as stored and is flagged "also the person Jira credits". It is tied to the approval transition, so a later approval needs its own. Stored in app storage only; nothing is written to Jira. A population frozen earlier keeps what it held; the frozen view lists a later disposition under "changed since freeze".
- **"How did you approve?"** After "Yes, this was me" or "I set up this rule" the credited person picks one of five answers and may add a line (required for "Another way"). It is stored, written to the change as a second internal comment that says self-attested, and exported in `how_approved_self_attested` (not fingerprinted). It never changes the verdict. The answer then names the change manager's next step: record a disposition.
- **First screen with no ghost (P0 11; D10).** The first-screen facts hang on the whole site's scan, so they show in any period and before the first scan. After a scan the recipe card plays the two boards on one of the site's own changes where the credited person's own approved vote is recorded and nothing else is flagged (a PERSON row: the viewer's own latest approval if there is one; otherwise the newest whose approver is not a deleted account). A self-approved change, or one approved after it went ahead, is never that example. It lists up to 5 changes whose approval step is pending. A scan that failed shows "The scan failed." with its reason.

### First screen, more rows, plain words (D10, build 0.10.0-d10)

- **Two more exception rows** from records already read: `APPROVED_AFTER_START` and `NO_APPROVAL_IMPLEMENTED` (table above). No extra Jira call: History is read for every approved change anyway, and the status comes with the population search. A forge test compares the number of Jira calls with and without the two rows.
- **Ghost action.** "Ask ‹name› "Was this you?" on ‹key›. If the answer is no, open an exception item. A Yes is self-attested and does not clear it: the change manager still records a disposition." The same line reaches the page, the CSV and the MCP tool.
- **First screen.** One plain line each for the change manager and the auditor, above the counter. The split-flap counter shows only when there is a ghost; beside it the exceptions in total with a breakdown that adds up to the Exceptions chip. With no ghost: a plain count and "Most serious finding on this site" (the highest-severity exception row of the site's own scan), then the recipe behind one line. More than five "implemented with no approval step" rows fold into one counted line with the request types.
- **Live.** While the first scan runs the headline is its count. A ghost that lands while the list is open opens its own two boards (re-measured once on our production install, 2026-12-01: boards 7.2 s after the comment, ≠ lit at 8.2 s; `../d10r/d10_live_prod_flip.json`).
- **A site with nothing to scan yet** (no Approvals field, so no service space with an approval step; or no change-like request type) is a setup state, not a failure: `scan.setup` is `no_approvals_field` or `no_change_types`, and the page says what to create. A read that fails (service spaces, fields, the search) stays "The scan failed."
- **Plain words.** One chip for both ghost kinds; the vote caption reads "copied at the approval" or "read after the approval"; `GHOST_NO_SNAPSHOT` is labelled "ghost, read after the approval".
- **MCP tool name.** On a production install the external name is `classify-approval`; on a development install `classify-approval_development` (measured 2026-12-01, `../d10r/mcp/mcp_transcript_prod.jsonl`).

### Fixes from a clean install on a fresh free site (D11, build 0.11.0-d11)

Found on 2026-12-01 by installing the production app on a brand-new free Jira site and following the judges' guide word for word (`../d11_site2/SITE2_REPORT.md`).

- **The change issue type may be named "Change".** The IT service management template on that site names it "Change" (untranslated name "Change" too), not "[System] Change". An issue type whose name or untranslated name matches `/^(\[System\] )?Change$/` is now the change issue type; "Change request", "Emergency Change" and the like are not. When no request type reads like a change, the sentence names what the scan did find and the next step, for example: `No request type on this site reads like a change (change, deploy, release). 2 request types on issue type "Change": "Upgrade a server", "Add capacity". Tick them in Settings if they are changes.` The same sentence shows on the setup state and under the field in Settings.
- **An empty request-type catalogue is never cached.** The first visit can happen before the service space exists; that empty list was kept for an hour, so Settings showed no request types. It is no longer stored or served from the cache, "Scan now" / "Scan again" read the catalogue from Jira, and so does opening Settings. A failed read is still never cached.
- **A freeze is never older than Jira.** Before a freeze the app runs one search for the population's newest-updated changes and re-reads every change whose stored row is older than its last update (a change raised after the last scan joins the population). Up to 20; with more, when the population is at its cap, or when Jira does not answer, the freeze is refused: `Scan now first: 23 changes were created or updated after the last scan (finished 2026-12-01 12:33 UTC), for example CHG-1. …` with the next step. The frozen view and the CSV say what the check found ("Checked at the freeze: no change was created or updated after the last scan." or "2 changes … were re-read at the freeze (CHG-1, CHG-2)."). So "complete" is not said over a scan that predates changes in the period. A change created after the period's last day cannot be in it and does not block.
- **The detail board fits its box.** Its tiles were sized from the window width, 160 px too wide whenever they were below their 26 px maximum; inside Jira at a 1415 px window with the sidebar open (the app gets about 990 px) the right board was cut. The board is now a size container: tiles take what is left of its real width, the label columns narrow below 1000 px, below 700 px of board the two boards sit on one line under the question, and below 340 px (Jira leaves the app 310 px in a 390 px window) one under the other. Checked at 18 widths from 1600 down to 280 px with a 12-tile and a 9-tile name: nothing past the box, no tile under 11 px (`../d11/d11_shoot_local.py`).
- **A third way to take the file.** Under "Download CSV" and "Copy the file instead" there is "Or show the file as text": a read-only box with the whole file to select and copy by hand. It opens by itself when the clipboard copy fails. A file copied that way has LF line ends, so the nine Python lines now read both CRLF and LF; a test runs them on both.
- **"All dates" freezes on a site with hundreds of changes.** Found while recording on our own site: freezing all 582 changes answered "Something went wrong on our side." A frozen row is about 0.8 KB of JSON and the freeze wrote 400 rows into one stored value (about 310 KB); Forge KVS holds at most 240 KiB per value. Rows are now cut by size (150 KB per value) as well as by count, and a write the storage refuses returns a sentence and removes the half-written values. The test store refuses values over 240 KiB, as KVS does, and a test freezes 600 rows. Live on build 0.11.0-d11 (2026-12-01, dev and production): 582 changes frozen in 5–7 s, and the file's own Python printed the stored fingerprint.
- **"No" with no exception project** says whose step it is: "No exception item was opened, because this site has no exception project set in Ghost Approval." with "A Jira admin sets it in Apps → Ghost Approval → Settings → "Exception project". Then press "Open the exception item" here". The panel says the same after a reload (`exceptionState: not_configured`), and its button reads "Open the exception item".
- Found by arithmetic while fixing the freeze, fixed in D12 (below): the resumable scan kept its whole queue in one stored value, about 165 B per change, which passes 240 KiB near 1,450 changes.

### Scan queue by size, the recipe card in today's Jira words (D12, build 0.12.0-d12)

- **A scan of 2,000 changes fits the storage.** First proved: with the test store that refuses values over 240 KiB (as Forge KVS does), a scan of 2,000 changes failed on build 0.11.0-d11 ("value too large"; a queue entry measured 166 B, so the one value would be 331,702 B). The queue now lives in its own stored values (`scan:q:<scan id>:<n>`), cut by size (150 KB) and, as a second guard, by count (1,000); the scan state itself is a few hundred bytes. Only the last part is written again when a search page adds changes. A new scan removes the previous scan's queue values. A write the storage refuses ends the scan with a sentence ("The scan stopped: the app's storage did not take the list of N changes it had found. …"), removes what that scan had written, and leaves the last finished scan's rows and population as they were. A scan state written by build 0.11.0-d11 (queue inside the state) still reads, finished or stopped half-way. With 2,001 or more changes the scan stops at 2,000, newest-updated first, with the same words as before ("it stopped at 2000 changes"). Limit of this proof: it is a test against a simulated store. Our own site had 582 changes when this was measured (583 since 2026-12-01 midday), so the cap, a scan of that length and a page of 2,000 rows (about 1.7 MB of page data in the test) have never been seen on a live site.
- **The recipe card says what the judges' guide says.** Space settings → Automation → Create flow → Create from scratch; the actor under ⋯ → Settings, with "User who triggered the event" as the fallback (not Automation for Jira); Save and enable; alone on the site, raise the change yourself; one line for the Free plan (turn the change approval step on, then raise a NEW change); "Scan now before Freeze". The UI check fails if the older words come back.

### Judges' round 4, the "today" list (D13, build 0.13.0-d13)

- **What is hashed, said exactly.** See "Freeze" above. The freeze box, the README, the judges' guide and the Devpost page had said display names are not hashed; the credited person's is.
- **"Complete" for an open period.** A Q4 2026 freeze taken on 1 December printed "Complete" and hashed `complete=true` with 30 days of the quarter to come. New freezes are v4 (`period_closed` in the header line), and the freeze note, the frozen view, the CSV and the JSON say "Complete as of <frozen_at>; period still open (its last day is …, UTC), so changes approved or created after this freeze are not in it", "…; period closed", or, for all dates, "…; all dates has no last day, …". Files of v3 freezes get the same words and still recompute.
- **The recipe card carries every Free-plan click**, from "Space settings → Workflows" to "Add → Update workflow" (the D12 card stopped at "Update approval"). The UI check compares the whole ordered list; `../d13/card_vs_guide.py` compares the card, the guide and the Devpost row step by step and fails on the D12 card. The card no longer says "90 s" or "never gave": its heading is "Make Jira credit you with an approval while your own vote is still pending", with the times of the one timed run (4.5 min to build the rule; about 25 min from install to the first ghost on a fresh Free site). The delete step is said once.
- **The live watch is visible and restartable** (`ui/src/watch.js`). It runs 30 minutes from page load, says so with its end time, then says "Watching for new approvals… stopped after 30 min." with "Watch again". It used to stop silently.
- **The fixture mock never loads inside Jira** (`ui/src/bridge.js`). With no Forge bridge the mock loads only on a developer's own machine (vite dev or localhost); anywhere else the page says "Could not reach Jira." and shows nothing.
- **A 404 no longer asserts a deletion** (reason `not_found`, table above).
- **The tool description says what the tool writes.** The manifest and the skill no longer say "read-only": the tool never writes to Jira, and it writes the classified row (when the change has none) and a log of its last 20 calls to the app's own storage. The manifest sentence is short because Forge allows 255 characters for an action description (the first D13 deploy was refused by `forge lint` for a longer one); the skill has the long form. A test checks the text and its length against what a call stores.
- **Deploy stamp.** The footer reads `Ghost Approval build <build> · <short commit> · <env> <app version>`, for example `0.13.0-d13 · fd2f28a · prod 2.17.0`. The commit is written to `forge/src/gen/stamp.json` (not in git) by `scripts/stamp.mjs` right before a deploy (`npm run deploy:dev` / `deploy:prod`); environment and version come from Forge's app context at run time. A part that is not known reads "unknown".
- **Not changed: the MCP refusal still comes back with `isError: false`.** The action returns a string and Atlassian's gateway builds the MCP result; its documentation does not say how a Forge action marks an error, and throwing would replace our refusal sentence with whatever the gateway prints. That needs one try with an MCP client on the development install before it ships.

### Which rule, and who owns it (D15, build 0.15.0-d15)

Judges' round 4, P0 9: both user walks dead-ended at "which Automation flow did it, and who owns it?".

- **What Jira lets an app read (measured 2026-12-01, `../d15/SPIKE.md`).** The History entry of the approval and the JSM approvals record carry no rule reference. Automation's audit log does name the rule per work item, and Atlassian's Rule Management API lists rules with owner and actor, but neither is open to a Forge app: the API page says "Forge and OAuth2 apps cannot access this REST resource", and our install got 401 "scope does not match" and INVALID_TARGET_URL. No scope was added (still four), no egress.
- **What the app does instead.** A Jira admin exports the rules from Automation (Jira settings → System → Global automation → More actions → Export flows → Next → Done) and chooses that file in Settings. The page reads it in the browser (`ui/src/rules.js`) and sends only the rules that hold an approve/decline action (`jira.auto.approve.action`), eleven fields each: id, name, state, owner account id, actor type and account id, created, last edited, scope, trigger type, Approve/Decline. Conditions, connections and all other rules stay in the browser. The server checks every field again and keeps at most 300 rules (`src/rules.ts`, storage key `cfg:rules`).
- **Candidates, not proof.** On a ghost row, and on an approval authored by an app account, "Which rule?" lists the rules in the file that: have an approve/decline action; are scoped to the change's project or the whole site; run as the very account Jira's History credits (or have an actor setting that is not one fixed account); and were created before the approval. Each shows the rule's owner, actor setting and last edit, and "edited after this approval" when so. The box points to Automation's audit log with the approval time: that log is the proof, and a person can open it. The file is a copy from the day it was exported, so a rule deleted since is not in it (our demo ghosts up to ENGS-87 were made by rules deleted seconds later: they read "none in the loaded file"). Seen live on 2026-12-01, dev 3.26.0 and prod 2.18.0: ENGS-89, a ghost whose rule we kept, names "D15 demo: a comment approves an ENGS change labelled d15-live (runs as a person)", owner and actor Roman P., on the detail, the list row and the issue panel; Automation's own list agrees on name, owner, actor, state and edit minute, and its audit log shows that rule succeeding on that change (`../d15/d15b_panel_audit.json`).
- **"Not measured", never a blank.** No file loaded, or the project id not read from Jira yet (rules are scoped by project id; one `GET /rest/api/3/project/{key}` per project, then kept): the row and the CSV say "Not measured" with what to do.
- **In the file.** Four columns after all older ones: `rule_candidates`, `rule_candidate_owners`, `rule_candidate_actor_settings`, `rule_candidate_last_edited`, recorded at the freeze, with a `# rules_file:` line saying which export they came from. They are not in the fingerprint (still the first 13 columns; v4 is unchanged, v3 and v4 files of older builds still recompute and read "Not measured" in the new cells).
- **Not built.** The rule's name from Automation's audit log (no access); a rule that moves a change with a plain Transition action is not listed; actor settings other than a fixed account are shown by their raw type name (none exists in our export to check the wording against); the MCP tool does not return the candidates.

### A second person, and no silent gaps (D16, build 0.16.0-d16)

Judges' round 4, P0 8 and P0 7 (seat 13, a SOC 2 auditor's reading), plus three leftovers from D14.

- **The credited person cannot dispose their own change.** Until 0.15.0-d15 the person Jira credits could record the disposition of their own ghost; the record said so but did not stop it (ENGS-71 on our site, by Roman P.). `setDisposition` now refuses: "A second person must record the disposition of a change Jira credits to you." with "Ask another Jira admin or a change manager on the list in Settings to record it. Your own account of this approval goes in "Was this you?" on the change." The detail shows that sentence in place of the form (`getRow` returns `disposeBlocked`). Nothing stored is rewritten: an older self-disposition keeps `byIsCredited: true`, is shown and exported with the flag, and stays in the history when a second person changes it. On a one-person site this means no disposition can be recorded on a ghost you made yourself until a second account is a Jira admin or on the Change managers list. That is the control, and the judges' guide says so.
- **A change the scan could not read is counted, said, and blocks the freeze.** A classify that threw was only logged; the change then had no row (and dropped out of the list and the counts), or kept the row of an earlier scan. `readCheck` (scan.ts) compares the scan's own list with the stored rows: a change is read when its row was read at or after the start of the last finished scan (by that scan, by the trigger at an approval, or by the re-read before a freeze). The scan ends with "Scan finished: 44 of 45 changes read; 1 could not be read (ENGS-40). …", the page shows "Not read. 1 of the 45 changes in the population could not be read in the last scan (ENGS-40). …", and the freeze answers "1 change could not be read; Scan now, then freeze. …" for every period, because the app cannot know which period an unread change belongs to. The check is made from the rows, so it also holds on an install whose last scan was made by an older build.
- **`rows_read` in the hashed header (v5).** See "Fingerprint method" above. The CSV has a `# rows_read:` line, the JSON `rowsRead`, the frozen view a "Rows read" fact.
- **What this does not cover.** A read that Jira answered with an error status was never silent: it is a Not measured row, counted as read here and listed under the open questions. A change that throws on every scan keeps every freeze refused until it reads; we have not seen one (Jira calls never throw in this app, `forge.ts` turns a failed call into status 0; the storage write is what can). The freeze does not try to re-read an unread change itself. Outside tests the read check has run only on our own site, where nothing was unread (583 of 583 on both installs, 2026-12-01), so the refusal and the "Not read" line have not been seen on real Jira.
- **Seen live (2026-12-01, dev 3.27.0 and prod 2.19.0, footer "0.16.0-d16 · 74e6938").** As Roman P., the account Jira credits on ENGS-89: the sentence in place of the form, and a disposition sent anyway refused with nothing stored; his older self-disposition on ENGS-71 still shown and flagged; the form still offered to him on rows that do not credit him (ITO-5, ITO-85, prod). The 0.11.0-d11 Q4 freeze exported as JSON on both installs with the new words, fingerprint recomputed from the JSON. On dev one new Q4 freeze, v5, `rows_read` "583 of 583"; a v3, a v4 and the v5 file each recomputed by their own nine Python lines (`../d16/`). Not seen live: a second account recording a disposition on a ghost (every ghost on our site credits Roman P.).
- **JSON export of an older freeze.** For a freeze made before 0.13.0-d13 the JSON download printed the stored sentence ("Complete: the scan read every change…"). It now carries the same words as the CSV and the frozen view ("Complete as of <frozen_at>; period still open …"), built by the same function. The stored freeze is not changed and the sentence is not hashed, so the fingerprint still recomputes.
- **Small ones.** One refused read (401/403) is said about that change, not the project. The skill example says "Lee", the name the page and the guides use. `npm test` in `core/` prints the 45/45 table; `npm run report` prints each record.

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
npm test             # 38 tests (claims, properties, d8, d10, d13, d16); node --test, Node 24 type stripping, no network; prints the 45/45 table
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
| A hand approval is never GHOST | 1,104 (22 fixtures × 2 views, 3 where an asApp view was measured, × 3 step types × snapshot on/off × 4 required-vote settings; asserted) |
| An app author is never GHOST, whatever the votes say | 168 |
| Missing approvals is never PERSON or a pass | 540 |
| GHOST_NO_SNAPSHOT on a group step if and only if the credited is a person, `finalDecision` is approved and no vote of theirs shows | 135 synthetic inputs (asserted), exactly 4 hits |
| The standard-change list changes only "no approval step" rows | 45 |
| The approval transition is found on 40/40 approved records, never the Review → Authorize entry | 40 |

`test/d8.test.ts` (core, D8) derives every case from the real records: approver = reporter on the 22 hand records → SELF_APPROVED, another reporter → PERSON; ghosts and app authors never relabelled; every step of the 40 approved records set back to pending (or declined) with the change's own last status (Awaiting implementation) → PROCEEDED_UNAPPROVED, and no flag in the approval status, Declined, Canceled or an unknown status; with real statuses and an unrelated reporter the 45 verdicts are unchanged; the GHOST_NO_SNAPSHOT sentence never says a later answer clears it.

`test/d10.test.ts` (core, D10) also derives every case from the real records, adding one History entry or setting the status: a hand approval decided after the change first moved into implementation → APPROVED_AFTER_START (22/22); no flag inside the transition window, after the approval, for a non-implementation status or the step's own status; ghosts stay ghosts with a note, app approvals are relabelled, late outranks self-approved; re-approval and a step with no time are not flagged; the 45 real records keep their verdicts; no approval step + an implementation-like status → NO_APPROVAL_IMPLEMENTED, unless open, standard or not a service request; the ghost action says a Yes does not clear it.

Forge (`app/forge`, `npm test`): 130 tests at build 0.16.0-d16. `test/d16.test.ts` (10) covers the D16 list: the credited person refused as an admin and as a listed change manager, a second person accepted, rows that credit nobody or somebody else not refused, the detail's `disposeBlocked`, a self-disposition stored by an older build left byte for byte and still flagged in the page, the freeze and the CSV; the JSON export of a v3 freeze with the new words, the stored freeze untouched and its fingerprint recomputed from the JSON alone; a classify that fails (the row's storage write throws) counted, said on the page and refused by the freeze, then cleared by the next scan; a stale row not passing for a fresh one; the v5 header (12 values, `rows_read` hashed, the comment line not), the v5 worked example, and v3, v4 and v5 files side by side, each recomputed by the nine Python lines (CRLF and LF); and a health record written by 0.15.0-d15. Seven older assertions changed with the behaviour: the freeze version in d8, d9 and d13 (v4 → v5, header 11 → 12 values), the v4 example now asked for by version, the header-has-no-scan-time check in d10 (the v5 method text says "scanned population"), the self-disposition case in d9 (now refused) and the 403 sentence in shell.test. `test/d15.test.ts` (12) covers the rule candidates: no new scope and no call to an Automation endpoint, what the server keeps of a loaded file and what it refuses, admin-only load and removal, a storage refusal, "Not measured" with no file or no project id, which rules are candidates (project or site scope, the credited account as actor, created before the approval, edited-after flagged), an app-authored approval, one project-id read then kept, and the four CSV columns outside the fingerprint (a freeze frozen by an older build still verifies and reads "Not measured"). The UI check runs the browser-side cut of the export file on a made-up file. `test/d13.test.ts` (8) covers the D13 list: which fields the fingerprint covers (each of the 13 columns edited breaks it, the credited display name among them; each of the other 13 does not (9 until D15); the freeze-box sentence names both lists), the v4 header with `period_closed` and the "Complete as of …; period still open / closed / no last day" words in the freeze, the CSV, the JSON and the frozen view, the v4 worked example, a v3 freeze that still verifies and whose file the nine Python lines recompute (CRLF and LF, next to a v4 file), the tool description against what a call stores, and the deploy stamp. `test/d12.test.ts` (6) covers the scan queue: 2,000 changes scanned and frozen with a store that refuses values over 240 KiB, the stop at 2,000 for 2,001 and 2,150 changes, budget-limited runs and the removal of the previous scan's queue values, a queue written by build 0.11.0-d11, and a refused queue write. `test/d11.test.ts` (11) covers the D11 fixes: the "Change" issue type and the sentence that names what was found, the catalogue that is never cached empty and is read from Jira on "Scan again" and when Settings opens, the freeze that re-reads newer changes or refuses with "Scan now first" (too many, population at its cap, a failed re-read, no answer from Jira), the nine Python lines run on a downloaded (CRLF) and a copied (LF) file, a 600-row "all dates" freeze under the 240 KiB value limit, and the "No" answer on a site with no exception project. `test/d10.test.ts` (8) covers the two new rows end to end with no extra Jira call, dispositions and the CSV on them, the standard-change answer, the first-screen facts (only a clean Person row as the matching example; the most serious finding leads), the ghost action on the page and from the MCP tool, the freeze-box sentence against the code's own column counts, the skill text, and the fresh-site setup state against real failures. `test/d9.test.ts` (11) covers the disposition (who may set it, refusals, history, the credited setter), "How did you approve?" (refusals, a failed comment retried without a duplicate, the manager's next step), the v3 worked example and every new field breaking the hash, approver decisions merged from re-read and snapshot, an auditor's recompute of a real export with the 13 columns, a v2 freeze that still verifies, the change-manager setting, and the first-screen facts (site-wide, period-independent, failed scan). `test/d8.test.ts` adds the worked example, header tampering, an auditor's own recompute of a real export (undated rows, `—`, a guarded `'` and `=`), the reproducible JQL, no eviction (the 21st freeze refused, nothing deleted), the newest-first cap with per-period completeness, and Exceptions = ghost + went ahead + self-approved end to end. The UI check (`app/forge/ui`, `npm run check`) asserts the D9 rules too (card not tied to the period or a finished scan, failed-scan wording, disposition control, self-attested wording in the panel, identity in the frozen view). It also asserts the D13 rules: the full ordered Free-plan steps on the card, no "90 s" / "never gave" / the old fingerprint sentence anywhere in the UI source, the watch's rules run with a fake clock (30 min, stops by itself, says so, "Watch again" runs another 30 min), the bridge modes (no mock without a bridge off a developer's machine), and the footer stamp. It also asserts the reveal budget (a line ≤ ~400 ms, ≠ and headline at 810 ms, done 1,010 ms), no looping animation, no side stripe, no overshoot easing, and the banned copy.
