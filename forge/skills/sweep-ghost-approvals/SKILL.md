---
name: sweep-ghost-approvals
description: Sweep Jira Service Management changes for ghost approvals before audit fieldwork. A ghost is a change that Jira credits to a person whose own approval vote is not recorded as approved (for example, an Automation rule set to act as that person). In audit terms, the approval is not attributable to the approver of record. Uses the Ghost Approval app's classify-approval tool (it never writes to Jira), one change key at a time.
license: MIT
allowed-tools: classify-approval classify-approval_development
metadata:
  app: Ghost Approval (Forge app on Jira Cloud)
  tool: classify-approval (rovo:mcp, never writes to Jira)
---

# Sweep changes for ghost approvals before fieldwork

Use this skill when someone asks who really approved a change, wants to check changes before an audit (SOC 2 CC8.1, SOX ITGC change management), or asks to "sweep", "check" or "classify" change approvals in Jira.

## What the tool does

**Tool name.** Inside Rovo the tool is `classify-approval`. Through the Atlassian MCP server (`mcp.atlassian.com/forge/<appId>`) the name carries the install's environment: on a production install it is `classify-approval`, and on a development install it is `classify-approval_development` (both measured, 2026-12-01 and 2026-11-29). Use whichever tool your client lists whose name starts with `classify-approval`; they behave the same.

`classify-approval` takes one Jira work item key (`issueKey`, for example `CHG-212`) and returns the app's stored verdict for that change. It compares two Jira records:

- **Jira credits:** the History entry that moved the change past its approval step.
- **Recorded vote:** that person's own vote in the Jira Service Management approvals record.

It never changes Jira. It writes only to the app's own storage: the classified row when the change has none yet, and a log of its last 20 calls (time, shortened caller id, key, outcome). It refuses keys from projects the app does not scan and callers who are neither Jira admins nor on the app's viewer list.

## Steps

1. **Get the keys.** Use the keys the user gives you. If they give a project and a period instead, list the change keys with whatever Jira search tool you have (for example a JQL search such as `project = CHG AND created >= -90d`). Ghost Approval does not search; it classifies one key per call.
2. **Classify each key** with `classify-approval`. Call it once per key. Do not guess a verdict for a key you did not classify.
3. **Read the result.** A JSON result has `verdict`, `jiraCredits`, `recordedVote`, `sentence`, `action`, `wasThisYou` and `evidence`. A text result that starts with `Refused:` or `Not measured:` is not a verdict.
4. **Report exceptions first**, in this order: `GHOST`, `GHOST_NO_SNAPSHOT`, `PROCEEDED_UNAPPROVED`, `APPROVED_AFTER_START`, `SELF_APPROVED`, `NO_APPROVAL_IMPLEMENTED`. Then the open questions, `CANNOT_DETERMINE` and `NOT_MEASURED`, which are not exceptions. Then give one count line for every other verdict.
5. **For each exception**, quote `sentence` and `action` exactly as returned. Give `jiraCredits` and `recordedVote`. If `wasThisYou` is set, say what the credited person answered (confirmed, which is a self-attestation and not approval evidence; disputed, with an exception item key; or "a rule I set up").

## Verdicts

| Verdict | Say |
|---|---|
| `GHOST` | Jira credits a person, the step is approved, and that person's own vote is pending or declined. Exception. |
| `GHOST_NO_SNAPSHOT` | Same, seen on a re-read that lists only decided votes; no vote from that person is recorded. Exception. |
| `PROCEEDED_UNAPPROVED` | The approval step is pending or declined, but the change is already in a status whose name reads like implementation. Exception. |
| `APPROVED_AFTER_START` | The approval step was approved after the change had already moved into a status whose name reads like implementation. Exception. |
| `SELF_APPROVED` | The person Jira credits has their own approved vote recorded, and is also the change's reporter. Exception if the change policy forbids requesters approving their own changes. |
| `NO_APPROVAL_IMPLEMENTED` | The change has no approval step, its request type is not on the admin's standard-change list, and it is already in a status whose name reads like implementation. Exception unless that kind of change is pre-approved. |
| `CANNOT_DETERMINE` | The records don't settle it (for example, the step is still pending). Review by hand. Not an exception, and never report it as approved. |
| `NOT_MEASURED` | The app could not read one of the records. Never report it as approved. |
| `NO_APPROVAL_RECORD` | The change has no approval step (and is not implemented yet), or is not a service request. Not an exception, but an auditor may still ask why. |
| `AUTOMATION_APP` | An app or rule account moved it past approval under its own name. Not a ghost. |
| `STANDARD` | A pre-approved standard change type, as set by the Jira admin. |
| `PERSON` | The person Jira credits has their own approved vote recorded. An agent acting on that person's account would look the same, so do not call it proof that a human decided. |

## Rules

- Do not call a change "approved by <name>" unless the verdict is `PERSON`. Even then, say "<name>'s own approved vote is recorded".
- Do not soften a ghost. Use the returned sentence, for example: "Jira credits Lee with the approval. Lee's own vote is still pending."
- A ghost is not closed by the credited person saying "Yes, this was me". That answer is self-attested; the row stays an exception until the change manager records a disposition.
- Do not blame anyone. A ghost means the two records disagree; the credited person may not know. The app asks them "Was this you?".
- If a call is refused, pass the refusal sentence on as it is and stop for that key. Don't retry with another key format.
- Say what you did not check: keys you were not given, and any key that was refused or not measured.

## Example

User: "Before fieldwork, check CHG-210 to CHG-214."

You call `classify-approval` five times. You answer:

> 1 ghost in 5 changes.
> **CHG-212 · Approval not attributable (ghost).** Jira credits Lee Park with the approval. Lee Park's own vote is still pending. Action: Ask Lee Park "Was this you?" on CHG-212. If the answer is no, open an exception item. A Yes is self-attested and does not clear it: the change manager still records a disposition.
> Others: 3 with the credited person's own approved vote recorded, 1 with no approval step.
