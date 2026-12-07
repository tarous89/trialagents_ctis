# Scope: single final deliverable

Status: proposed, 7 December 2026. Covers the hosted app, the MCP server and the Claude and ChatGPT plugins.

This scope replaces the step-by-step review with one review per document version. The assistant runs every step of a document without stopping, the server stores each step as a checkpoint, and the user reviews only the final Word file, then chooses **Approve** or **Revise**.

It is the working reference for the four releases in [section 12](#12-releases-and-acceptance-tests). Where it disagrees with [TECHNICAL.md](TECHNICAL.md), this file wins until TECHNICAL.md is updated ([section 13](#13-changes-to-existing-documents)).

## How to read this document

- Requirements have ids (`RUN-3`, `AUTH-2`) so issues, commits and tests can cite them.
- **Spec** marks a requirement taken from the product spec of 7 December 2026. **Review** marks one added by the design review of that spec, with the failure it prevents.
- This repository holds the design, the catalogue content and the prototype, not the server code. Statements about the behaviour of version 0.1.22 come from a review of its code and of logs from 1–7 December 2026 and have not been checked against the code here. Every fix starts by reproducing the problem.
- Tool names are the deployed ones (`open_ctis`, `read_ctis`, `get_ctis_step`, `save_ctis`). TECHNICAL.md section 7 still lists the names proposed in November.

## 1. Problem and goals

Today every step is a deliverable the user is asked to review. Each round brings one or two comments, so a document takes many rounds. Users also cannot tell the document's content from the Word file it becomes. Sessions that last longer than one 15-minute access token fail, and documents open slowly.

| Goal | Measure |
|---|---|
| One review per document version | A document with no findings needs no user action between the start of Draft and "Ready for review". |
| What is reviewed is what is downloaded | The review view is rendered from the stored .docx ([VIEW-1](#7-document-view)). |
| A run survives expiry and loss of the session | A run cut off at any point resumes at the next step and saves each step exactly once. |
| A document opens fast | Targets to be set from the timings in [PERF-5](#11-opening-speed-and-caching); no target is set before they are measured. |

### Not in scope

- TrialAgents calling a model itself. A run still needs an open chat (TECHNICAL.md section 3).
- Changes to sharing, roles or billing. The owner still approves; editors can revise.
- Changes to the plan, the checklists, the content guidelines, or the rules for blocking and non-blocking findings.
- Writing licensed instruments ([P1-5](#10-part-i-source-rules)).

### What stays the same

The plan, the steps, the checklists, the content guidelines, the rule that a person's resolved finding is never raised again, one document at a time, and approval by the owner's click only.

## 2. Terms

| Term | Meaning |
|---|---|
| **Run** | One pass of one document through all its applicable steps, producing one version. |
| **Checkpoint** | The saved output of one step within a run, for example `v2·draft`. Immutable. Hidden by default; listed under History. |
| **Version** (`v1`, `v2`, …) | The output of the document's last step: the Word file the user reviews. One per run. |
| **Comment** | The only thing that asks the user to act. Written by the team, or by the assistant from a finding. Blocking or not. |
| **Finding key** | A stable identity for a finding, so a resolved one can be recognised when a later run produces it again ([REV-7](#8-review-approve-and-revise)). |
| **Block id** | A stable id on each paragraph, table cell or list item of the content, carried from Draft into the .docx ([VER-4](#5-versions-checkpoints-and-anchors)). |
| **Lease** | The server's record of which run holds a document and when it last made progress ([RUN-8](#4-run-pipeline)). |

"Deliverable" changes meaning. In TECHNICAL.md it is one document at one step. Here the user-facing deliverable is the document's version; the per-step results are checkpoints.

## 3. Connector session

Ships first: every later release depends on a run outliving one access token.

**Hypothesis to confirm.** The shared `/oauth/token` route refuses a refresh that omits `resource`. RFC 8707 allows a refresh to omit it; the server should then use the audience the grant already has. This is the likely cause of the failure at 15 minutes, not a confirmed one.

| Id | Requirement | Origin |
|---|---|---|
| AUTH-1 | **Diagnostics first.** Log for every token exchange: grant type, whether `resource` was present, client, outcome and refusal reason. No credentials. Release this before AUTH-2 and read at least one day of logs to confirm the hypothesis. | Spec; order from review |
| AUTH-2 | A refresh without `resource` gets the grant's own CTIS audience. A refresh with a different `resource` is still refused. | Spec |
| AUTH-3 | Apply AUTH-2 on the shared `/oauth/token` route as well as on a dedicated CTIS route. Connections made before the release may keep the token endpoint they discovered when they connected, so a new route alone would not reach them. Verify per host; if a host does re-read the metadata, record that and drop the shared-route change. | Review |
| AUTH-4 | **Refresh grace window.** If refresh tokens rotate, accept the previous refresh token for 60 seconds and return the same new pair. Without it, a lost response or two refreshes at once (model call and widget, or two tabs) is treated as reuse and ends the session. | Review |
| AUTH-5 | Document the refresh token's idle and absolute lifetimes and set them longer than the longest expected gap in a run, including a tab left overnight. | Review |
| AUTH-6 | An expired or invalid access token is answered with HTTP 401 and a `WWW-Authenticate` header naming the resource metadata, never as a tool error inside a 200. Hosts refresh on the first and give up on the second. | Review |
| AUTH-7 | **Workspace reconnect.** The widget reconnects after a failed connection, retries a failed read once, and reopens on the same project and document. | Spec |
| AUTH-8 | Access tokens stay at 15 minutes. | Spec |
| AUTH-9 | An interrupted run resumes from its latest checkpoint ([RUN-6](#4-run-pipeline)). A save cut off mid-write is retried with its original `request_id`; the server makes the retry safe ([RUN-4](#4-run-pipeline)), so the assistant does not need to check first. | Spec; simplified by review |

## 4. Run pipeline

A participant document goes through five steps. Each step works on the checkpoint before it.

| Step | Works on | Saves |
|---|---|---|
| 1. Draft | Sources, template, guidelines; on a revision, the previous version's content and the revision request | Draft checkpoint |
| 2. QC | Draft checkpoint | Changes to the text; QC findings, each fixed or turned into a comment |
| 3. Source QC | QC checkpoint | Changes to the text; fact list: each fact with source, location and exact quote; fact sheet ([RUN-13](#4-run-pipeline)) |
| 4. Checklist | Source QC checkpoint; fact sheets of finished documents | One result per checklist item; unmet items become comments |
| 5. Style | Checklist checkpoint | The Word file = version `vN` |

Other document kinds keep their shorter step lists (TECHNICAL.md section 1: forms are filled in place and have no Style step). "Next step" below always means the next applicable step for that document.

| Id | Requirement | Origin |
|---|---|---|
| RUN-1 | **One document at a time.** A document finishes all its steps before the next starts. Its sources fill much of the context, and the user can review document 1 while document 2 runs. | Spec |
| RUN-2 | **Nothing stops.** A finding that needs the user becomes an assistant comment on the version, blocking or not. The run continues with the assumed default or a `[[...]]` placeholder. | Spec |
| RUN-3 | **The server enforces the order.** A save names the checkpoint it built on. The server accepts it only if (a) that base is the document's latest checkpoint and (b) the step saved is the next applicable step after the base's step. Check (b) is needed because a Style save on a Draft checkpoint passes (a). | Spec (a); review (b) |
| RUN-4 | **Idempotent saves.** The server looks up `request_id` before RUN-3. A known `request_id` with the same payload returns the original result, including `next`. A known `request_id` with a different payload is refused. Checked the other way round, every retry of a save that landed would be refused as stale, because the save itself moved the latest checkpoint. Keys are kept for at least 7 days, per project. | Review |
| RUN-5 | A refused save returns the latest checkpoint, its step and the next step, so a second conversation that lost the race re-synchronises instead of retrying. | Review |
| RUN-6 | **Resume.** `get_ctis_step` without a document returns the document and the step after its latest checkpoint, with that checkpoint's content. | Spec |
| RUN-7 | **Steps run in one turn where they fit.** The assistant follows `next` from each save until the server says the document is done. A step's input is defined by the stored checkpoint, not by the chat. | Spec |
| RUN-8 | **Lease.** `get_ctis_step` and each save renew a lease on the document (holder, step, time). "Running" is derived from a live lease. After 10 minutes without renewal the status is **Paused**, never Running. Statuses stay derived (TECHNICAL.md section 2); only the lease is stored. | Review |
| RUN-9 | **Continue.** A paused run shows **Continue** on the progress line and in the document view. It posts the follow-up message into the chat, as the widget does today after a save. A turn that ends mid-run is the normal case, not an error: the assistant cannot start its own next message. | Review |
| RUN-10 | **Server-side checks at save.** Refuse, with the reason, a save where: a Source QC quote is not an exact substring of the stored source at the stated location (after whitespace normalisation); a checklist item has no result; a fact span verified at Source QC differs in the Style output; the .docx fails to parse. This is what makes "done" verified; RUN-3 alone verifies only the order. | Review |
| RUN-11 | **Failure state.** After three refused saves of the same step the run stops with status **Failed**, the reason, and Continue. A document whose required source is "To be supplied" does not start; its status is **Needs source**. | Review |
| RUN-12 | **Save changes, not full text.** QC, Source QC and a revision's Draft send block-level changes against the base checkpoint; the server applies them. The existing `changes` with sections is the starting point. This cuts output, and on a revision it makes "only commented text changes" true by construction ([REV-5](#8-review-approve-and-revise)). | Review |
| RUN-13 | **Fact sheet.** Source QC also saves the document's key facts in a fixed structure: names, dates, visit schedule, contacts, compensation, insurance. Checklist compares against the fact sheets of finished documents, not their full text, and the server lists the differences. | Review |
| RUN-14 | **Do not resend what the assistant holds.** Within a turn, sources are returned once per document and a save returns the new checkpoint's hash, not its text. Full content is returned only on resume or when the assistant's base hash does not match. | Review |
| RUN-15 | **Revisions first, between documents.** A requested revision runs before the next new document. It does not interrupt a document that is mid-run; it starts when that document's last step is saved. Otherwise two documents' sources share one context, which RUN-1 exists to prevent. | Spec; boundary from review |
| RUN-16 | **Consistency across documents.** Checklist compares names, dates, visit schedules and contacts with finished documents and raises differences as comments. | Spec |
| RUN-17 | **Stale dependents.** Each version records the fact sheets it was compared with. When one of those documents gets a newer version, or a source is replaced, dependent documents get a *source changed* or *reference changed* finding as today, and a consistency-only rerun is offered instead of a full run. | Review, extending TECHNICAL.md section 2 |
| RUN-18 | **Project answers.** An answer to an assistant comment about a project-wide fact (for example the sponsor contact) is stored once on the project and returned in every later step context, so the same question is not raised in each document. | Review |

## 5. Versions, checkpoints and anchors

| Id | Requirement | Origin |
|---|---|---|
| VER-1 | The user sees `v1`, `v2`, … Each is the output of the last step of one run. | Spec |
| VER-2 | Checkpoints are stored as `v2·draft`, `v2·qc`, `v2·source-qc`, `v2·checklist`. Hidden by default; listed under History, read-only, for everyone on the project. | Spec |
| VER-3 | A version's checklist results, fact list and comments belong to that version. The next version starts with open comments carried over and resolved ones closed. | Spec |
| VER-4 | **Block ids.** Every block of the content has a stable id assigned at Draft, kept through every checkpoint and written into the .docx (bookmark or content control). A revision keeps the ids of blocks it does not replace. | Review |
| VER-5 | **One anchor format.** Comments, fact underlines, redactions and "Changes since vN" all anchor to block id + offset + quoted text. The same anchor resolves in the rendered .docx and in the text preview. | Review |
| VER-6 | **Carrying a comment forward.** In the new version an anchor resolves by block id and quote. If the quote changed, the comment is marked "earlier wording" (TECHNICAL.md section 6). If the block is gone, the comment is listed as detached, never dropped. | Review |
| VER-7 | The canonical content of a version is its structured blocks. The .docx is rendered from them. A revision edits the blocks of the previous version, never text extracted from the .docx. | Review |
| VER-8 | **Migration.** For existing projects, the latest version of a document's last step becomes its current `vN`; earlier step versions are listed under History. Threads move from the deliverable to the document and keep their version and anchor. Approvals are kept. | Review |

## 6. Plan board

The board keeps one column per step. Only documents the assistant generates fill them.

### Row types

| Row type | Examples | Step columns | Final column |
|---|---|---|---|
| Generated | Cover letter, synopsis, evaluation materials, recruitment and advertising materials, consent documents | One status per step | See statuses below |
| Supplied | Protocol, IB, SmPC, DMC charter, and every manufacturing, CMC, preclinical or toxicology document (IMPD-Q, IMPD-SE, MIA) | One merged cell: **Supplied** (file name and version) or **To be supplied** | Redacted `vN`, where a redacted copy is needed |
| Applicability check | QP GMP declaration, PIP decision | One merged cell with the assistant's decision and its reason, taken from the protocol | Not required (with reason) · To be supplied |

### Statuses

| Where | Statuses |
|---|---|
| Step cell | Not started · Running · Done `vN` |
| Supplied document | To be supplied · Supplied |
| Final deliverable | Not started · Needs source · Running · Paused · Failed · Ready for review (open comments, blocking count) · Revision requested · Revision running · Approved `vN` · Outdated |

| Id | Requirement | Origin |
|---|---|---|
| BOARD-1 | "Waiting" and "Continued" are removed. No supplied row shows Waiting or Not applicable. | Spec |
| BOARD-2 | A progress line above the board while a run is live: "Running: #14 Recruitment and consent — Source QC (step 3 of 5)". When the lease has lapsed it reads "Paused" with Continue ([RUN-9](#4-run-pipeline)). | Spec; paused state from review |
| BOARD-3 | Clicking a row opens its latest version. Step cells only show status; checkpoints open from History. | Spec |
| BOARD-4 | Not started, Needs source, Paused, Failed and Outdated are added to the final column: the spec's list had no status for a first run before `v1`, a stalled run, or a version whose inputs changed. | Review |
| BOARD-5 | During a revision the step cells show the running version's progress; the final column shows "Revision running" and still opens the previous version. | Review |
| BOARD-6 | A "Not required" decision is shown with its reason and can be overridden by the owner. The decision is also raised as a comment on the cover letter, where the reason is stated. | Spec; override from review |

## 7. Document view

The version opens as the Word file, with a sidebar of three tabs: Checklist, Source QC, Comments.

| Id | Requirement | Origin |
|---|---|---|
| VIEW-1 | The main area is rendered from the stored .docx the user downloads, never from markdown styled to look like it. | Spec |
| VIEW-2 | **Fidelity.** The view shows the same content, order and styles as the file. Page breaks follow the file only if the view is rendered from a server-made PDF with a text layer; a browser .docx renderer does not paginate like Word. Choose one in Release 3 ([open question 2](#14-open-questions)). The spec's test "matches page for page" applies only to the PDF route. | Review |
| VIEW-3 | `[[...]]` placeholders are highlighted. | Spec |
| VIEW-4 | Top bar: version picker, **Changes since vN**, Download, Approve, Revise. | Spec |
| VIEW-5 | Comments always show beside the rendered document. Source QC and Checklist may switch the main area to a text preview of the same version where that reads better. Anchors resolve in both ([VER-5](#5-versions-checkpoints-and-anchors)). | Spec |
| VIEW-6 | **Checklist tab.** Every item with a tick, or N/A with its reason. An unmet item links to the comment it became. No effect on the document. | Spec |
| VIEW-7 | **Source QC tab.** Totals (checked, matched, corrected, unsupported), then the fact list, filterable by status. Each checked fact is underlined; clicking shows source, section or page, exact quote and status. An unsupported fact links to its comment. | Spec |
| VIEW-8 | **Comments tab.** Filters: Team, Assistant, Blocking, open or resolved. A marker in the margin at each anchor; clicking either side scrolls to the other. Detached comments are listed at the top. | Spec; detached from review |
| VIEW-9 | The view opens at once with the document code and shows an inline error with **Retry** if a read fails. "Loading the document…" never stays on screen after a failure. | Spec |
| VIEW-10 | A download of a version that is not approved, or that still contains placeholders, has "DRAFT" in its file name. | Review |

### Comments

| Id | Requirement | Origin |
|---|---|---|
| COM-1 | Assistant comments are questions or decisions only the user can settle. Each shows the default the assistant assumed and the text it points at. | Spec |
| COM-2 | Team comments are added by selecting text in the rendered document. | Spec |
| COM-3 | **Blocking** marks what must be settled before submission. It flags; it does not stop the run. | Spec |
| COM-4 | Each comment can be answered, resolved or ignored. Resolved and ignored comments are never raised again ([REV-7](#8-review-approve-and-revise)). | Spec |
| COM-5 | Only the Comments tab asks for action. Checklist failures and unsupported facts appear there as comments, so nothing is answered twice. | Spec |
| COM-6 | Mentioning a team member notifies them. Apart from being added to a project, nothing else sends a notification. | Spec |

## 8. Review: Approve and Revise

| Action | Available | Effect |
|---|---|---|
| Approve | When the version is Ready for review. Owner only. | Version is marked Approved `vN`. The board keeps showing any open blocking count. |
| Revise | When there is something new since the last revision request: an answer, a team comment, or a changed input. | Answers and team comments are saved as one revision request and a new run starts at Draft. |

"Discard and continue" and "Ignore and continue" are removed.

```
Not started -> Running -> Ready for review -> Approved vN
                  |            |    ^
                  v            v    |
          Paused / Failed   Revision requested -> Revision running
```

| Id | Requirement | Origin |
|---|---|---|
| REV-1 | Approve with open blocking comments is allowed after a confirmation that shows how many remain and how many `[[...]]` placeholders the file still contains. | Spec; placeholder count from review |
| REV-2 | Revise with unanswered assistant comments is allowed. They keep their assumed default, and the button says how many. | Spec |
| REV-3 | Revise is enabled only by something new since the last request. A team comment carried over from the previous version does not enable it by itself; under the spec's wording it would, and Revise would stay enabled after every `v2`. | Review |
| REV-4 | **The request is a snapshot.** It stores the ids of the comments and answers it includes, and is stored before the run starts, so it survives a lost session. Comments added while the revision runs stay open and carry over to the new version ([VER-6](#5-versions-checkpoints-and-anchors)). | Spec; snapshot from review |
| REV-5 | Draft edits the previous version using the request. It does not redraft. Text nobody commented on is unchanged, enforced by RUN-12: blocks outside the changes keep their content hash. | Spec; enforcement from review |
| REV-6 | QC, Source QC, Checklist and Style run again on the edited text. | Spec |
| REV-7 | **Finding keys.** Each finding has a key: the checklist item id; the fact id for Source QC; rule id + block id for QC. The server drops a saved finding whose key matches a comment a person resolved or ignored, unless the block's text changed since. The assistant words findings differently each run, so matching on text or on the assistant's judgement is not reliable. | Review |
| REV-8 | An answered comment closes once the new version reflects the answer. A team comment the revision addressed is marked "Addressed in `vN`" with a link to the change, and is left for a person to resolve. | Spec; team comments from review |
| REV-9 | The new version opens with **Changes since vN** available, computed from blocks. | Spec |
| REV-10 | If no change is needed, the request closes without a new version, the answered comments close, and the user is told why. | Spec |
| REV-11 | **Transitions are guarded.** Approve and Revise name the version and its state; the server refuses either if the state moved (two people acting at once, or Approve during a running revision) and returns the current state. | Review |
| REV-12 | **Cancel.** A requested or running revision can be cancelled by an editor or the owner. Its checkpoints stay in History; the previous version stays current. | Review |
| REV-13 | Revise is available on an approved version. The approval stays on `vN` until `vN+1` is approved (TECHNICAL.md section 2). | Review, confirming the existing rule |

## 9. Redaction

| Id | Requirement | Origin |
|---|---|---|
| RED-1 | A redacted copy opens in the same document view as any version. The board cell "Redacted v1" opens it. | Spec |
| RED-2 | The sidebar adds a **Redactions** list: what was redacted, its category (for example personal data or commercially confidential information) and where. Clicking an entry scrolls to it. | Spec |
| RED-3 | Download, Approve and Revise sit in the same top bar. A team comment on a redaction, such as "keep this visible", is handled through Revise. | Spec |
| RED-4 | Supplied documents can be redacted the same way. The redacted copy is then their only generated deliverable. | Spec |
| RED-5 | **Redaction removes the text.** The redacted file contains no redacted text anywhere: body, headers, footers, footnotes, comments, tracked changes, field codes, alternative text, embedded objects or document properties. A black box over live text is not a redaction. A test extracts all text from the file and searches it for every redacted string. | Review |
| RED-6 | The Redactions list contains the redacted text. It is sent only to people who can read the unredacted document, and is never part of the download. | Review |
| RED-7 | A supplied document that is a PDF needs its own redaction path with the same guarantee as RED-5. Decide whether PDFs are in Release 3 ([open question 5](#14-open-questions)). | Review |
| RED-8 | A redacted copy records the version it was made from. When that version is replaced, the copy is Outdated, and its redaction decisions carry to the new copy by anchor ([VER-5](#5-versions-checkpoints-and-anchors)). | Review |

## 10. Part I source rules

Today most Part I rows are marked "Provided by sponsor" and never drafted. The catalogue gives each document a source rule instead.

| Source rule | Meaning | Examples |
|---|---|---|
| Supplied | Only the sponsor can provide it. Never drafted. | Protocol, IB, SmPC, DMC charter; every manufacturing, CMC, preclinical and toxicology document |
| Generate | Always drafted from sources. | Cover letter, synopsis |
| Generate if missing | Drafted from the protocol when the sponsor gives none; replaced if they do. | Evaluation materials (scales, questionnaires, diaries); recruitment and advertising materials |
| Check applicability | The assistant decides from the protocol whether it is needed. If needed: To be supplied. If not: Not required, with the reason also stated in the cover letter. | QP GMP declaration, PIP decision |

| Id | Requirement | Origin |
|---|---|---|
| P1-1 | Every catalogue document has a source rule. | Spec |
| P1-2 | Every Part I row is Supplied, To be supplied, generated, or Not required with a reason. | Spec |
| P1-3 | **Generate if missing, then supplied.** When the sponsor supplies the document after a version was generated, the row becomes Supplied. The generated versions and their comments move to History, and documents that used the generated version get *source changed*. | Review |
| P1-4 | An applicability decision can be overridden by the owner ([BOARD-6](#6-plan-board)). | Review |
| P1-5 | **Licensed instruments.** The assistant drafts the submission document with the instrument's name, version, language and licence holder from the protocol, and raises a blocking comment asking for the licensed text. It does not write the instrument. A single-item scale whose wording is in the protocol, such as a 0–10 itch rating, can be drafted in full. | Spec |

## 11. Opening speed and caching

Server reads took 33–311 ms (median 41 ms) in the reviewed logs, so the delay is outside the CTIS server: the host bridge, the transfer, or rendering.

| Id | Requirement | Origin |
|---|---|---|
| PERF-1 | **First paint needs little.** A cold open loads the latest version's rendered document and its open comments. Source QC facts load when that tab opens; older versions and History on demand. | Spec |
| PERF-2 | **Cache by what changed.** Version content is immutable and cached by content hash without expiry. Comments and review state are cached separately and revalidated with a sequence number; a write clears only what it changed. Today the cache is keyed on the project's timestamp, so any edit reloads the open document. | Spec; hash keying from review |
| PERF-3 | Reopening an unchanged document makes no read of the document body and at most one small conditional read of its comments. The spec's "zero document reads" would hide a teammate's new comment. | Review |
| PERF-4 | **Render at save.** The server produces the view's render (HTML or PDF) when the version is saved and stores it with the version. | Review |
| PERF-5 | **Timing.** Record click, bridge reply, first page visible and sidebar ready, with payload size and cache hit. Report them with the next server call. Set the opening target from two weeks of these numbers. | Spec |
| PERF-6 | Where the host's content-security policy for the widget allows a declared domain, fetch the render by short-lived signed URL instead of base64 through the tool bridge. Measure both with PERF-5 before choosing. | Review |

## 12. Releases and acceptance tests

Four releases. Each test names the requirements it covers.

### Release 1: connector and opening

Contents: AUTH-1 to AUTH-9, VIEW-9, PERF-2, PERF-3, PERF-5.

AUTH-1 ships alone first; the rest follows once the logs confirm the cause.

- [ ] A ChatGPT session and a Claude session each survive two token renewals, including an idle tab. (AUTH-2, AUTH-7)
- [ ] A connection made before the release survives a renewal without reconnecting. (AUTH-3)
- [ ] Two refreshes sent at the same moment both succeed and the session continues. (AUTH-4)
- [ ] A session left idle for the documented idle lifetime minus one minute renews; one minute after it, the user is asked to sign in and lands on the same project and document. (AUTH-5, AUTH-7)
- [ ] A call with an expired token returns 401 with `WWW-Authenticate`, and the host renews without the user acting. (AUTH-6)
- [ ] The token log shows grant type, `resource` present or not, and outcome for every exchange, with no credential. (AUTH-1)
- [ ] Reopening an unchanged document makes no document-body read. A comment added by another user shows on reopen. (PERF-2, PERF-3)
- [ ] A failed read always shows Retry. (VIEW-9)

### Release 2: pipeline

Contents: RUN-1 to RUN-18, VER-1 to VER-4, VER-7, VER-8, BOARD-1 to BOARD-6.

- [ ] A run cut off after Source QC resumes at Checklist in a new conversation and saves each step exactly once. (RUN-4, RUN-6)
- [ ] A save retried with the same `request_id` after it landed returns the original result. The same `request_id` with a different payload is refused. (RUN-4)
- [ ] A save on a stale checkpoint is refused and returns the latest checkpoint and next step. (RUN-3, RUN-5)
- [ ] A Style save on a Draft checkpoint is refused. (RUN-3)
- [ ] A Source QC save with a quote that is not in the source is refused. (RUN-10)
- [ ] A run whose turn ends mid-document shows Paused within 10 minutes, and Continue resumes it. (RUN-8, RUN-9)
- [ ] Two conversations running the same document produce one set of checkpoints. (RUN-3, RUN-5)
- [ ] A revision requested while document 2 is at step 3 starts after document 2's last step. (RUN-15)
- [ ] A project-wide answer given on document 1 is not asked again on document 2. (RUN-18)
- [ ] No supplied row shows Waiting. (BOARD-1)
- [ ] An existing project opens after migration with its approvals, threads and current versions intact. (VER-8)

### Release 3: document view and review

Contents: VIEW-1 to VIEW-10, COM-1 to COM-6, REV-1 to REV-13, VER-5, VER-6, RED-1 to RED-8, PERF-1, PERF-4, PERF-6.

- [ ] The view shows the same content, order and styles as the downloaded file; page for page if the PDF route is chosen. (VIEW-1, VIEW-2)
- [ ] A revision changes only the blocks named in its changes; every other block keeps its hash. (REV-5, RUN-12)
- [ ] A resolved comment is not raised in `vN+1`, including when the assistant words the finding differently. (REV-7)
- [ ] A comment on text that `vN+1` rewrote shows as "earlier wording"; one on a removed block shows as detached. (VER-6)
- [ ] After `v2`, Revise is disabled until something new is added. (REV-3)
- [ ] Approve and Revise clicked at the same moment by two people: one succeeds, the other is shown the new state. (REV-11)
- [ ] A comment added during a running revision is open on the new version. (REV-4)
- [ ] Approving a version with placeholders shows their count. (REV-1)
- [ ] A redacted copy opens in the full view and downloads from there. Extracting all text from the download finds none of the redacted strings. (RED-1, RED-5)
- [ ] A user with access only to the redacted copy never receives the Redactions list. (RED-6)

### Release 4: more of Part I

Contents: P1-1 to P1-5.

- [ ] Every Part I row is Supplied, To be supplied, generated, or Not required with a reason. (P1-2)
- [ ] A licensed instrument raises a blocking comment instead of invented text. (P1-5)
- [ ] Supplying a document that was generated moves the generated versions to History and flags its dependents. (P1-3)

## 13. Changes to existing documents

To be made with the release that implements them.

| File | Change |
|---|---|
| [TECHNICAL.md](TECHNICAL.md) section 1 | Redefine Deliverable and Version; add Run, Checkpoint, Block id. Add the new step and its code ([open question 1](#14-open-questions)). |
| TECHNICAL.md section 2 | Replace the status derivation: remove WAITING, ACTION_REQUIRED per step and `continued`; add the statuses of [section 6](#6-plan-board) and the lease. |
| TECHNICAL.md section 3 | Items 5 to 8: several steps per turn, no stops, Revise as a snapshot request. Item 7's pause before unapproved inputs: see [open question 3](#14-open-questions). |
| TECHNICAL.md sections 6 and 7 | Threads attach to the document; anchors use block ids. Tool names and the save contract (base checkpoint, `request_id`, changes). |
| [FEATURES.md](FEATURES.md) | "It stops only where a person is needed" and the step status table. |
| [content/playbook/steps.md](../content/playbook/steps.md) | Remove "One step per turn". Add instructions for the QC step, which has none today. Add the fact sheet to Source QC. State that Style changes no verified fact. |
| Plugin skills and server instructions | Follow `next` across steps; never stop for a finding; retry a save with the same `request_id` without checking first. |

## 14. Open questions

Each has the answer this scope assumes until someone decides otherwise.

1. **Step code for the new QC step.** `QC` already means Source QC (TECHNICAL.md section 1), and existing deliverable codes such as `D04-QC` use it. Assumed: Source QC keeps `QC`; the new step gets `GC`.
2. **Rendering route.** Browser .docx renderer (faster to build, pagination approximate) or server-made PDF with a text layer (pagination matches, one more conversion). Assumed: PDF, because the goal is "what you review is what you download".
3. **Unapproved inputs.** Today the run pauses and asks before building on an unapproved document. Under "nothing stops" this is assumed to become a non-blocking comment, with `set_reference_use` kept so a recorded choice is not commented on again.
4. **What the QC step checks.** The spec names its output, not its rules. Assumed: language, internal consistency, template compliance and leftover drafting instructions; everything about sources stays in Source QC.
5. **PDF redaction** in Release 3 or later. Assumed: later; Release 3 redacts .docx only and shows PDFs as "To be supplied" for redaction.
6. **DMC charter:** supplied, or generated from the protocol if missing? Assumed: supplied.
7. **Lease timeout.** Assumed: 10 minutes. Set it from the longest step time measured in Release 2.
