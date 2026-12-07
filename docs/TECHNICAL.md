# TrialAgents CTIS: technical design

This is the reference for building TrialAgents CTIS: the hosted app, its database and the MCP server used by Claude and ChatGPT. It records the decisions taken while designing the prototype (26 November 2026). The plain-English feature list is in [FEATURES.md](FEATURES.md). The MCP server, Claude plugin and assistant loop are specified in [MCP.md](MCP.md), and the content TrialAgents serves through the MCP in [CATALOG.md](CATALOG.md). The earlier product spec, [product-spec-2026-11-26.md](product-spec-2026-11-26.md), is kept for history. Where the two disagree, this file wins.

## 1. Product model

| Term | Meaning |
|---|---|
| **Project** | One CTIS submission. One project has exactly one plan. A new submission or amendment is a new project, usually created by duplicating one. Duplication copies the details, sources and templates and the plan, not the deliverables. |
| **Plan** | The documents of the project (rows) × the steps (columns), plus the pinned final document. |
| **Document** | One output for a part, country, language and variant, for example "Participant information & consent · Germany · German". Has a code such as `D04`. |
| **Step** | A stage every document goes through. Default: Draft, Checklist, Source QC, Style. Each has one job the user reviews: Draft the structure and what is missing; Checklist completeness (it adds content, so it runs before Source QC); Source QC every fact against its source (the last step that changes the text); Style the Word package. Steps are plan-wide; they can be paused for the plan or marked not applicable for a single document. |
| **Run** | One pass of a document through all its applicable steps, numbered per document (1, 2, …). A revision is a new run from the first step. |
| **Version** | What the user sees: `v1`, `v2`, … is the run number, and the version is the output of the run's last applicable step. |
| **Checkpoint** | One step's saved result within a run, listed under History as `v2·draft`, `v2·checklist`, `v2·source-qc`, `v2·style`. Immutable and read-only. Carries who, when, through which assistant, and the sources and templates used. |
| **Deliverable** | One document at one step, the address of its checkpoints. Has a code such as `D04-QC`. |
| **Final document** | The approved version of the document (its last applicable step's checkpoint of that run). |
| **Source** | A study document used as evidence (protocol, IB, manuals). |
| **Template** | A writing template, checklist, Word layout or SOP recorded by a user. TrialAgents' own planning checklists, naming instructions, content templates, styling instructions and workflow guides form the catalog ([CATALOG.md](CATALOG.md)); they are not listed to users but are recorded in each version's snapshot. |
| **Share** | Access given to one email for one deliverable, document or project, with a role. |

### Codes

- Document code: `D` + two digits, assigned by the plan (`D01` …). Stable within a project and copied by duplication.
- Step code: `DR` Draft, `CL` Checklist (optional), `QC` Source QC, `ST` Style, `TR` Team review, `IG` Internal guidelines, `CS` custom. Compare versions and Compare across documents are dropped as step types; the Versions view already compares versions.
- Deliverable code: `<document>-<step>`, for example `D04-QC`. Shown only inside the opened deliverable and in logs, not in the plan table.
- Document and deliverable naming and codes are part of the plan the assistant proposes.

## 2. Statuses

Statuses are derived, never stored, so they cannot go stale. The one stored input is the run state (`ctis.run_state`: document, run, step, holder, time, refused saves, failed, reason), written by `step.context` for a run and by every `version.save` (RUN-7). Changed 7 December 2026 (single final deliverable, release 2): nothing a person must answer stops a run, so Waiting, Action required and "continued" are gone (BOARD-1).

```
step cell(d, step):
  step paused, not applicable, or d supplied / not required       -> NOT_APPLICABLE (one merged cell for d)
  the latest run saved this step (or the run is finished)         -> DONE vN (N = run)
  the run state is under 10 minutes old and names this step       -> RUNNING
  else                                                            -> NOT_STARTED

final column(d):
  not required                                   -> NOT_REQUIRED (with the reason)
  supplied: no file / held outside / file        -> TO_BE_SUPPLIED / HELD_OUTSIDE / SUPPLIED (APPROVED once approved)
  a run in progress (or just started)            -> RUNNING, REVISION_RUNNING (an earlier run finished),
                                                    PAUSED (state older than 10 minutes), FAILED (3 refused saves)
  no run yet: based_on a supplied document still to be supplied -> NEEDS_SOURCE, else NOT_STARTED
  an open revision request                       -> REVISION_REQUESTED (approved: true when vN stays approved)
  the latest version approved                    -> APPROVED vN
  else                                           -> READY_FOR_REVIEW (open, blocking)
  beside it: outdated (RUN-18: a compared fact sheet has a newer version), reference_changed
```

- **Runs.** `runInfo` gives a document's latest run, its latest finished run (the last applicable step saved), the steps the latest run saved and the step it needs next. A step saves once per run, after the step before it in the same run, on `base` = the step's current checkpoint (RUN-3). Within a document "Source changed" no longer occurs (VER-6): a revision is a whole new run.
- **Progress line** (BOARD-2). `project.read` returns `progress`: the most recent live run ("Running: #7 … — Source QC (step 2 of 3)"), or Paused or Failed with the reason; the board shows Continue (`run.continue`, which clears the refusals) for both (RUN-8, RUN-11).

- **Severity.** Each finding thread has `severity`: `input_required` (default; existing rows keep it) or `flagged`. Neither stops the run (RUN-2): open threads are counted on the document's final column (`open`, `blocking` = input_required) and the run goes on with the default it assumed or a `[[...]]` placeholder. Approval mentions the flagged items carried into the final document.
- **Revision requests.** `ctis.revision_request` keeps a revision a person asked for on the document's final version (`revision.request` on the last step's current checkpoint, refused while a run is in progress; `revision.cancel`). It stores the open threads it includes and the run it revises. `next` returns it with `revise: true` before the next new document, never between two steps of a document mid-run (RUN-17).
- **Reference decisions.** `planning.reference_use` keeps the user's choice to go ahead with unapproved references (`reference.use`, owner or editor; per document or `*` for all). An adapted document never pauses for its reference (RUN-20); its version gets a flagged comment naming the reference version used, left out where the choice is recorded.
- **Project answers** (RUN-19). A person's answer to an open blocking comment can apply to the whole project (`thread.reply` with `project: true`, owner or editor): it is stored in `planning.answers` and returned in every later step context as `project_answers`.
- Approval is the owner's click on the current version of a finished run; open comments do not prevent it. A revision does not remove the previous approval: the final column shows Revision requested or Revision running and the approval (with its redacted version and deviation statement) stays on vN until vN+1 is approved.
- Project "needs action" = documents Ready for review or Failed.

Findings types (shown in the Review list): missing data, conflicting information, decision needed, open comment. On the board they are counts on the final column.

The Review list (one per step) shows each item once, labelled Input required, Comment, Flagged, Passed or Other (not applicable, checked in Source QC), with filters. A checklist item and the finding raised with it share the thread key `check-<id>`; replying to a passed item or a fact (`thread.reply` with `check`) creates that thread as a flagged comment, so the step stays DONE.

## 3. Workflow and the assistant loop

Specified in [MCP.md §5](MCP.md#5-the-loop). In short:

Changed 7 December 2026 (release 2): runs, and nothing stops a run.

1. **Plan.** The assistant reads the planning checklists and naming instructions from the catalog and saves the plan, naming each document by its regulatory code (for example `L1_SIS-ICF`, variant `adults`). It opens in the workspace at once; there is no confirmation step. The user asks for changes in the chat and says when to start.
2. **Order.** Part I first, then each country's documents top to bottom. A document runs through all its steps (one run) before the next document starts (RUN-1). The assistant follows `next` in one turn, across steps and documents, until it says to stop (RUN-6).
3. **One step at a time, context from the server.** Each step's context comes from `get_ctis_step`, never from chat history, so a run can resume in any conversation (RUN-5). Within a run, the content template and the source manifest are sent in full for the first step only; later steps name them by digest unless asked with `full: true` (RUN-16).
4. **Nothing stops.** Findings and comments are comments on the version; the run continues (RUN-2). The server refuses: a save out of order or on a stale `base` (it returns the run, the latest checkpoint and the next step; RUN-3); a Source QC quote not in the stored text of its source (name-only sources are counted, not checked; RUN-9); a Style save that changes a fact verified at Source QC unless the note names it (RUN-10). Three refused saves of a step mark the run Failed; Continue retries it (RUN-11).
5. **Changes, fact sheets and dependents.** Every step after the first may save `changes` against its input (RUN-13). Source QC saves the document's fact sheet (RUN-14); the Checklist context carries the fact sheets of the other finished documents and the version records which it compared with (RUN-15); a newer version of one of them marks the dependent Outdated (RUN-18).
6. **Revise.** A revision is a new run from the first step on the final version: the first step receives the final version, the open comments of every step and source changes, and saves `changes` only; the later steps run again. A revision asked for from the workspace (Revise and continue) is picked up first by the next run, in any conversation.
7. **Approve.** Only the project owner, in the app. Never a tool.

The loop runs inside the conversation. Unattended runs (no chat open) would require TrialAgents to call a model itself. Not in scope for the first release.

## 4. Sources and templates

### Records

A record has: id, category (`source` | `template`), name, type, version, document date, scope (country, document type, language for templates), notes, file mode (`name` | `link` | `stored`), link or stored file, who recorded it, via which client, when.

- The assistant records every source and template it uses, with name, version and date read from the document. Users can correct the metadata.
- Storing the file is the default; the user can choose name only. A name-only record still makes every deliverable traceable. Files are uploaded in the app (browser or the workspace inside Claude), or attached in the chat (ChatGPT file parameters, or base64 from Claude).
- A source keeps its original file and the assistant's text side by side: each passage in `resource_text` has `origin` (`file`, `assistant_extract`, `pasted`). A new file replaces only the file's passages; `resource.complete` adds a file or text (in parts) to a recorded source. Recording the same name and version, or the same bytes, returns the existing source. A source recorded by an editor is attached to the project. `source.list` and the results report `original: stored | pending` and a one-line receipt.

### Project and document level

- **Project-wide list:** `project_resources(project_id, resource_id)`. Edited only in Project details. Every change is logged.
- **Document-level overrides:** `document_resource_overrides(project_id, document_id, resource_id, op)` with `op` = `add` | `remove`.
- **Effective list for a document** = project-wide ∪ adds − removes. Project changes flow into documents that did not override them.
- A record cannot be detached from a project on the Sources or Templates pages. Those pages list where it is used and link to the project.

### Snapshot per version

When a version is saved, store the effective list as an immutable snapshot on the version: `{resource_id, name, version, type}`. The deliverable view shows this snapshot as "Used in this version". Removing a source from a project later never changes existing snapshots.

## 5. Sharing and permissions

Not an organisation model. Every user owns their own projects (free). Sharing is a paid feature of the owner's account (Team plan, €49 per month per owner account, unlimited people; Stripe as in Pipeline).

### Grants

```
share_grants(
  id, owner_user_id, grantee_email, grantee_user_id NULL,
  project_id, scope ENUM('project','document','deliverable'),
  document_id NULL, step_id NULL,
  role ENUM('commenter','editor'),
  created_at, first_opened_at NULL, revoked_at NULL
)
```

- Access is immediate on creation; there is no acceptance step. `grantee_user_id` is filled when the email signs in.
- The grantee can be mentioned as soon as the grant exists.
- Only the owner creates, changes or revokes grants and approves final documents.
- Grants work only while the owner's Team plan is active. When it lapses, shared people lose access; the owner keeps everything and grants come back on renewal.
- A grantee sees sources and templates only with a project-scope grant.
- Commenter: read and comment. Editor: also Revise, Continue and the not-required decision (through their own assistant or the web app).

### Access checks without repeated database reads

- On sign-in (web) or token exchange (MCP), resolve the user's grants once into a compact list, for example `["BX-212:doc:D04:commenter"]`, plus an `access_version` number.
- Every read checks against that in-memory list. No database lookup per request.
- Any grant change increments the owner's `access_version`. Requests carry the version they were resolved with; a cheap comparison triggers a refresh only when it changed.
- Writes (comment, revise, approve, download of stored files) always re-check against the database.

### Billing gate

- `account.plan = individual | team`. Creating a grant requires `team`.
- Team plan: €49 per month per owner account through Stripe Checkout; the customer portal manages cards, invoices and cancellation. Only verified Stripe webhooks change the plan (each event once; the state is read back from Stripe). After cancellation, sharing works until the end of the paid period.

### Email notifications

Changes write to an outbox in the same transaction; a worker delivers them and checks again, at send time, that the recipient still has access and still wants that kind of email. Since release 3 (COM-5, checked against `mail.mjs`) there are two kinds: a mention in a comment or reply, sent to each person mentioned (personal switch "Mentions", id `comment`, on), and being given access to a project (`share`, always sent). Nothing else emails: not a saved draft, a finding, ready for approval, a first opening of what was shared, or a new source version; those show on the board and in the document view. Emails of the earlier kinds still queued are dropped at send time. Emails name documents by number and name and the step ("Sofia Ruiz mentioned you on Cover letter (Draft)"), never by ID, and are sent as plain text and HTML (`renderMail` in mail.mjs).
- Every Invite entry point (deliverable, Settings → Team, @mention) routes an individual-plan owner to Billing with a short notice.

## 6. Versions

- Checkpoints are immutable and kept in full. Each has its step number `n`, its `run`, created_at, created_by, via (`Claude` | `ChatGPT` | `Browser`), content (structured blocks), findings, checks, `facts` (Source QC), `compared` (the fact sheets it was compared with) and the resource snapshot.
- The user sees versions `v1`, `v2`, … (the run, VER-1); History (`document.history`) lists each run with its checkpoints (`v2·draft`, …), read-only, for everyone who can read the document (VER-2). A version's checklist results, facts and comments belong to it; open comments carry to the next run (VER-3).
- Restore applies to a final version only: it creates a new run whose final checkpoint is a copy of the chosen one (`restored_from = n`). History is never rewritten.
- **Migration** (VER-7). `app/server/runs.mjs` groups 0.1.22 versions into runs by following `basis` back from each version of the last applicable step; versions not reached form one unfinished run; threads take the run of their version. It runs at start-up under the schema's advisory lock and touches only rows with no run, so it is safe to rerun; `scripts/migrate-runs.mjs` reports (and with `--apply` makes) the same change on a copy of a database.
- Each version stores a snapshot of its open findings.
- Comment threads are attached to the deliverable and anchored to a version and text range. When wording changes, the anchor is marked as earlier wording.

## 7. MCP tools

Specified in [MCP.md §3](MCP.md#3-tools): three read-only tools (`open_ctis`, `read_ctis`, `get_ctis_step`) and one write tool, `save_ctis`, so a user approves at most four tools. The workspace view has two app-only tools the model never sees: `ctis_workspace_read` (read-only, reads only) and `ctis_workspace_request` (people's actions). `open_ctis` comes first in every conversation: the other tools need the `workspace_context` it returns. Approval, Continue, sharing, billing, deletion, restore, duplication and uploading sources are people-only actions in the app and are not tools. A supplied document's file may come from the assistant (§12).

Writes take an idempotency key and the expected current version number. A stale write returns the current version instead of overwriting.

New store operations in 0.1.21: `resource.complete`, `revision.request`, `revision.cancel` (people), `reference.use`, `document.resources` (a document's effective sources, loaded when the view opens them; `deliverable.read` with `resources: false` leaves them out), and `thread.reply` with `check` instead of `number`.

New in 0.1.22: `workspace.stamp` (a view read: the project's, or without one the owner's, latest activity id; with `since`, `others` says whether anyone but this client, the same person through the same source, changed the plan or a status after it (replies, edits, sources, sharing and billing do not count), so the view redraws only for those; the view checks every 4 s for 3 minutes after a hand-off to the assistant or a change, otherwise once a minute; `project.read` and `project.list` return the `stamp` of what they read). `thread.resolved_source` records through which client a thread was resolved (`system` when a save superseded it). A finding a person resolved is ignored: `version.save` does not reopen it when its key is reported again and returns it in `ignored`; `step.context` lists them in `resolved_by_people` with `resolved_rule`. A requested revision saved with empty `changes` posts the `addressed` answers, closes the request and creates no version (`unchanged: true`, activity `revision.unchanged`). In revise mode `content_template` leaves out its text (`text_left_out` says how to read it). The MCP endpoint retries authorization and the store call up to three times on a dropped database connection (`retrying` in `mcp/http.mjs`) and answers 503 with `Retry-After` when it still fails; a read whose `workspace_context` is from an earlier view of the same person runs and returns the current one.

New with the single final deliverable, release 1: `deliverable.read` takes `known` (the version number whose body the view holds; when it is the version to show, the answer has `version: null` and `version_unchanged: n`) and returns the project's change `stamp`. The view keeps version bodies by project, deliverable and number, and review state by deliverable with the stamp (`app/web/reader.js`); `app/web/timing.js` measures each opening.

Logging: the MCP endpoint writes one JSON line per request (`ctis: 'mcp'`, assistant, method, tool, op, auth outcome, error, status, `duration_ms`, and `view`, the workspace view's timings of its last opening when it sent them); failed calls also write a `request.failed` activity entry with `duration_ms`.

## 8. Hosting

Follow TrialAgents Pipeline (`tarous89/trialagents_pipeline`), which already runs this shape:

- One Node service inside the existing shared Render web service, Frankfurt.
- PostgreSQL for projects, plans, versions, threads, grants and logs. Private object storage for stored files and rendered Word files.
- MCP endpoints for Claude and ChatGPT on the shared MCP hostname, with the shared TrialAgents OAuth issuer and separate audiences per client.
- The embedded widget and the web app use the same backend and the same UI code.

## 9. UI structure

Copied from TrialAgents Pipeline: dark header (sidebar toggle, product name, assistant buttons), dark sidebar (207 px; icons only below 800 px), page area with panels, tables, filters and right-hand drawers. Brand green `#00b482` (from the logo) for the header dot and hover accents; primary buttons `#14644e`.

| Page | Contents |
|---|---|
| Projects | Summary cards, own projects table (edit, duplicate), Shared with you. |
| Project plan | Title, sponsor, country codes, sources and templates links, Project details; Document plan table with filters, Edit steps, Download all. |
| Deliverable (dialog) | Top: status, step, language, version (`v2`, or `v2·draft` for a checkpoint), sources and templates link, Download, History, Invite. Middle: document and the Review list. Bottom: Continue (a paused or failed run), Revise and continue and Approve final document (on the final version of a finished run). A row of the plan opens its latest version; checkpoints open from History. Opens at once with the plan's name and status; a document opened before shows from a cache until the plan changes. The Style step of a document made with the default layout uses the Word file's font and colours (`app/shared/document-style.mjs`). |
| Sources, Templates | Searchable registry with filters; record drawer with used-in projects and deliverables. |
| Settings | Personal, Team, Logs (filters: project, person, document, text), Billing, Notifications, Support. |

Rules agreed during design:

- Top bar of the deliverable changes nothing; bottom bar moves the workflow.
- Helper text under titles is short, thin and grey. Info icons only for long, rarely needed explanations.
- Every action button has a tooltip.
- No document codes in the plan table; deliverable codes only inside the opened deliverable.
- Not applicable is set in the plan, never from inside a deliverable.
- Inside Claude or ChatGPT the header shows **Open TrialAgents app ↗**. In the browser it shows **Open in Claude** and **Open in ChatGPT**, which open the plugin's directory page.
- Assistant-only actions (New project, Continue) are disabled in the browser with the tooltip "Available in Claude or ChatGPT". Revise and continue works in the browser too: it records the request, and the next run picks it up. Inside the assistant, they post the matching message into the chat. See [MCP.md §9](MCP.md#9-workspace-inside-claude-vs-browser).

## 10. The prototype

`prototype/TrialAgents-CTIS.html` is a single self-contained file. It stores its state in the browser (`localStorage`, key `trialagents-ctis-workspace-1`). Downloads work when the file is opened directly, not inside the claude.ai artifact viewer.

It is built from `prototype/source`:

| File | Role |
|---|---|
| `plan-canvas-original.html` | The original plan prototype (table, deliverable reader, comments, ZIP export). |
| `patches.py` | Exact string patches applied to the original script (statuses, reader layout, codes, versions). |
| `shell_new.js` | The new shell: routing, Projects, Sources, Templates, Settings, sharing, drawers, pickers, data upgrade. |
| `extra.css` | Glue styles mapping the plan UI onto Pipeline's look. |
| `vendor/pipeline/` | Pipeline's `shell.html` (its CSS is reused, scoped under `.pl` and `.plh`), assistant marks and logo. |
| `build.py` | Scopes the CSS, assembles the page and writes `../TrialAgents-CTIS.html`. |

Rebuild with `python3 prototype/source/build.py`. The prototype is a design reference, not production code: the production app should be written fresh against the data model above, reusing Pipeline's components.

## 11. Open questions

- Should editors be allowed to share further? Currently owner only.
- Should a shared person see the rest of the plan greyed out for context? Currently they see only what is shared.
- Exact host support for a widget posting a message into the chat, and for file upload from the widget, in Claude and ChatGPT.
- Price and trial for the Team plan beyond €49 per month.

## 12. Supplied documents and redacted documents

Added 28 November 2026.

**Supplied documents.** Most Part I documents (protocol, synopsis, IB, IMPD, GMP documents, labels, scientific advice) and some Part II documents (insurance certificate, CVs) are written by the sponsor long before the submission. TrialAgents does not draft them. The plan marks them `supplied: true`.

- One merged cell over the step columns (BOARD-5): **To be supplied**, then **Supplied vN** with the file name, or **Held outside vN** when the user confirms the final file is ready but kept outside TrialAgents CTIS. The file is recorded on the first applicable step; no step runs on it, and the owner approves the supplied file itself.
- The file arrives three ways: a person uploads it on the document in the workspace; the assistant uploads a file the user gave it in the chat (`save_ctis` `supply_document` with the file); or the assistant records it as held outside. A stored source can also be used.
- The file's text becomes the version's content (one section per page or heading), so it can be read and redacted. Fixes are the user's: they supply a new version.
- A supplied document waiting for its file never blocks the run: the stop summary lists it in `toBeSupplied` (the plan flag is `to_be_supplied`). A generated document `based_on` it does not start and shows **Needs source** (RUN-12).
- **Not required** (BOARD-6): a document the applicability check decided against has one merged cell with the reason; the owner or an editor changes it (`document.requirement`). It is not published, so it needs no redacted version.
- Documents that need writing (a synopsis or label in a member state's language) are normal documents `based_on` the approved English one, with all steps.

**Redacted documents.** CTIS publishes the protocol, synopsis and endpoint patient-facing documents (D1, D4), the SmPC (E2), recruitment documents (K1, K2) and subject information (L1, L2) in a version "for publication" (EMA/194159/2023 Annex I v2.2, Table II). The plan can override per document (`redact`).

- A pinned **Redacted documents** column next to Final document: *Not published*, *After approval*, **Redact** (approved, none yet), **Redacted vN** (made from the approved version N; click to download) or **Out of date vN** (a newer final was approved) with Redact.
- Made only from the approved final version, and needs no approval of its own. Redact in the workspace sends the request to the assistant (like Revise); the user can also ask in the chat. The assistant reads the text (`get_ctis_step` with `redaction`), lists the terms by category (redaction guide in the catalog) and saves them (`save_redaction`); the server redacts.
- Word (.docx): every matching character becomes a solid block in the body, headers, footers, notes, comments and tracked changes; change and comment authors and the file properties are cleared. Content without a file: the same, in the text.
- PDF: the user chooses first: supply the Word version (best), or turn the pages that contain redactions into images with black boxes burned in (`pdf_method: pages_as_images`); other pages are copied unchanged and the file properties are cleared. An overlay alone is never used, because the text under it would remain in the file. Box positions are measured generously (covering a little more is safe).
- Every result is read back; if any term can still be found, nothing is stored.
- Stored in `ctis.redaction` (immutable, numbered per document, with the final version it was made from). Download all holds the final document and, when current, its redacted version.

**Deviation statements** (added 29 November 2026). Where a document's content template declares `national_template` (a national template whose use is required, for example the AKEK model texts in Germany), the Submission notes column shows "Deviation statement of the final document needed". Once the final document is approved, **Create statement** asks the assistant: `get_ctis_step` with `deviation`, then `save_ctis` `save_deviation` (section, template text, change, reason per deviation). The server writes it as a Word file in the default layout, stored in `ctis.deviation` and included in Download all. A newer approved final version makes it out of date.

**Findings are selective.** Every step checks, corrects and saves a better version; what it corrected goes in a one-line note. TrialAgents AI raises a finding (a comment on the document) only when a person must act: missing information only the user can supply, sources that contradict each other, or a decision that is the user's (`comment` is refused from the assistant). Items that passed or were fixed are never findings. The Checklist step records a result per checklist item in `checks` (passed, fixed, finding, not_applicable, or source_qc for a fact comparison left to Source QC); the workspace shows it as the step's checklist (`version.checklist` in `deliverable.read`, from the content template's items and the guide's P/S items). Source QC claims name the exact words in the text and the stored passage; the server adds the source name, version, location and quoted sentence (`evidence.mjs`), and the save result lists claims whose words are not in the text or whose passage was not found. The workspace underlines facts only in Source QC.

**Plan checks:** a document `based_on` another must be for the same population; the plan-save result lists languages the country checklists name for a document that the plan has no document in.

