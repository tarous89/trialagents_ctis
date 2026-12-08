# Scope: single final deliverable

Status: proposed, 7 December 2026. Base: `claude/festive-keller-rzm5nn` at `7cbf4bf` (ChatGPT 0.1.22 / Claude 0.1.16).

The assistant runs every step of a document without stopping, each step is stored as a checkpoint, and the user reviews
only the final Word file, then chooses **Approve** or **Revise**. Today every step is a deliverable the user is asked to
review, so a document takes many rounds, and users cannot tell the document's content from the Word file it becomes.

As in 0.1.21 and 0.1.22, every change applies to all three surfaces unless marked otherwise: the browser app (`app/web`,
`/api/ctis`), the Claude plugin (`mcp/tools.mjs`, `plugins/claude`) and the ChatGPT plugin (`mcp/chatgpt-operations.mjs`,
`chatgptInstructions` in `mcp/http.mjs`, `plugins/chatgpt`). When instructions change, change both hosts' texts, both
`SKILL.md` files and the workflow guides in `catalog/workflow/`.

## How to read this document

- Requirements have ids (`RUN-3`) so commits and tests can cite them, as earlier scopes cite section numbers.
- **State** says what the code at the base does: **New** (nothing there), **Change** (there, but must behave differently),
  **Keep** (already there; add the named test if it is missing and change nothing else).
- The source is the product spec of 7 December 2026 and a design review of it. The review's points are folded in; where
  the code already covers one, it is marked Keep.
- Four releases, in [section 12](#12-releases-and-acceptance-tests). Each ends with green CI and new plugin versions.

## 0. Decisions already made (do not reopen)

1. One user-facing version per run (`v1`, `v2`, …); the per-step results become checkpoints under History.
2. Nothing stops a run. A finding that needs a person is a comment on the version, blocking or not.
3. Two review actions, Approve and Revise. "Ignore and continue" and "Discard and continue" are removed.
4. Approve with open blocking comments is allowed after a confirmation. Revise with unanswered assistant comments is
   allowed; they keep their assumed default.
5. One document at a time; a requested revision comes before the next new document.
6. Supplied documents show Supplied or To be supplied, never Waiting.
7. Access tokens stay at 15 minutes; the fix is renewal.
8. Approval stays the owner's click. History is visible to everyone on the project, read-only.
9. Notifications: only when someone is added to a project or mentioned in a comment.
10. The assistant never writes a licensed instrument.

Not in scope: TrialAgents calling a model itself (a run still needs an open chat); sharing, roles and billing; the
checklists and content templates themselves.

## 1. How the new model maps onto the code

| New term | In the code today | Change |
|---|---|---|
| **Run** | Not stored. A document's steps each have their own version numbers (`ctis.version.n`) linked by `basis`. | Add a run number per document. Every step version saved in a run carries it. |
| **Checkpoint** | A step version (`ctis.version` row). | The same row. Shown as `v2·draft`, `v2·checklist`, `v2·source-qc`. |
| **Version** `vN` | The version of the last applicable step. | The last step's version of run N. `vN` is the run number, not the step's own `n`. |
| **Comment** | A thread on a deliverable (`ctis.thread`), `severity` `input_required` or `flagged`. | Threads belong to the document and a run. Blocking = `input_required`; not blocking = `flagged`. |
| **Revision request** | `ctis.revision_request`, one per deliverable. | One per document, on a version; holds the ids of the threads it includes. |

Step order stays as the code has it: **Draft → Checklist → Source QC → Style** (Checklist adds content, so Source QC is
the last step that changes the text). The spec's table lists Source QC before Checklist; see
[open question 1](#14-open-questions).

## 2. Connector session

The token endpoint is not in this repository. It is in the shared web service (`tarous89/intel_agent_app`); this
repository carries `integration/shared-web/host.patch`, `chatgpt.patch` and the routes that `scripts/stage-app.mjs`
installs there. AUTH-1 to AUTH-5 need that repository.

**Hypothesis to confirm.** The shared `/oauth/token` refuses a refresh that omits `resource`. RFC 8707 allows a refresh
to omit it; the server should then use the audience the grant already has. This is the likely cause of sessions failing
at 15 minutes. It has not been confirmed in the code or the logs.

| Id | Requirement | State |
|---|---|---|
| AUTH-1 | Log every token exchange: grant type, whether `resource` was sent, client, outcome and refusal reason. No credentials. | New (shared web) |
| AUTH-2 | A refresh without `resource` gets the grant's own audience. A refresh naming a different `resource` is still refused. | Change (shared web) |
| AUTH-3 | Apply AUTH-2 on the shared `/oauth/token` route, not only on a new CTIS route. Connections made before the release may keep the token endpoint they discovered when they connected. | Change (shared web) |
| AUTH-4 | If refresh tokens rotate, accept the previous refresh token for 60 seconds and return the same new pair. A lost response, or the model call and the view refreshing at once, must not end the session. If they do not rotate, record that and close this item. | Check, then Change (shared web) |
| AUTH-5 | Write down the refresh token's idle and absolute lifetimes in `docs/RELEASE.md`. Both must exceed a tab left overnight. | Check (shared web) |
| AUTH-6 | A missing or invalid token is answered with HTTP 401 and `WWW-Authenticate` naming the resource metadata. | Keep (`mcp/http.mjs`). Add a test that the forwarder in `integration/shared-mcp` passes the status and header through. |
| AUTH-7 | The workspace view reconnects after a failed connection, retries a failed read once, and reopens on the same project and document. Today `app.connect()` runs once (`app/web/host-claude.js`, `chatgpt-entry.js`). | Change |
| AUTH-8 | `workspace_context` does not depend on the access token. | Keep (0.1.22) |
| AUTH-9 | Transient failures are retried on the server; a retried save is answered from its receipt. | Keep (`retrying`, `ctis.receipt`) |

## 3. Run pipeline

| Id | Requirement | State |
|---|---|---|
| RUN-1 | One document runs through all its applicable steps before the next starts. | Keep |
| RUN-2 | **Nothing stops.** `nextStep` no longer skips a document with open `input_required` threads, and `version.save` no longer refuses a later step because an earlier one has issues. `continue_past`, `ctis.continued`, `continue.set` and ChatGPT's `ctis_continue_past` are removed. The run continues with the assumed default or a `[[...]]` placeholder. | Change (`status.mjs`, `store.mjs`, both tool lists) |
| RUN-3 | **Order.** A save is refused unless the step before it has a version in the same run, and `base` matches the step's current version. The refusal returns the document's latest checkpoint and the next step, so a second conversation re-synchronises. | Change: the two checks exist; add the run condition and the returned state |
| RUN-4 | **Idempotent saves.** A repeated `request_id` is answered from its receipt before any other check; the same id with a different payload is refused. | Keep (`execute` in `store.mjs`). Add the test in section 12 |
| RUN-5 | **Resume.** `get_ctis_step` without a deliverable returns the step after the document's latest checkpoint. | Keep |
| RUN-6 | **Follow `next` in one turn.** Instructions tell the assistant to follow `next` across the steps of a document without waiting for the user, and across documents until `stop`. | Change (instructions, skills, `catalog/workflow`) |
| RUN-7 | **Running, Paused.** `run.start` (since round 13, December 2026; before, `step.context` for a run) and every `version.save` record the time on the document (`ctis.run_state`: document, run, step, holder, at). Running = that time is under 10 minutes old and the run is not finished; older = **Paused**. Statuses stay derived; only this row is stored. Recording it must not make reads wait on writes (see the comment at `execute`). | New |
| RUN-8 | **Continue.** A paused run shows Continue on the progress line and in the document view. It posts the continue message into the chat, as the view does today. | Change (the button exists; show it for Paused) |
| RUN-9 | **Quotes are checked.** A Source QC save is refused when a quoted passage is not found in the stored text of its source at the stated locator, after whitespace normalisation. Sources recorded by name only, or with no readable text, are skipped and counted in the result. | New (`evidence.mjs`, `sources.mjs`) |
| RUN-10 | **Style changes no fact.** A Style save is refused when the text of a fact verified at Source QC differs in its content, unless the change is listed in the save's note. | New |
| RUN-11 | **A step that keeps failing.** After three refused saves of the same step in a run, the run's state is **Failed** with the reason; Continue retries it. | New |
| RUN-12 | **Needs source.** A generated document whose required source is a supplied document still To be supplied does not start. It is listed in the stop summary and shows **Needs source**. | New (extends `awaiting_file`) |
| RUN-13 | **Changes, not full text.** Checklist and Source QC may save `changes` (section id → new content) against their input, as a revision does today. The server builds the checkpoint. | Change (`version.save` accepts `changes` outside a revision) |
| RUN-14 | **Fact sheet.** Source QC saves the document's key facts in a fixed structure: names, dates, visit schedule, contacts, compensation, insurance. | New |
| RUN-15 | **Consistency across documents.** The Checklist step's context carries the fact sheets of the documents already finished in the project, not their text. Differences are raised as comments. | New |
| RUN-16 | **Send each thing once.** Within a run of one document, `get_ctis_step` returns the content template and the source manifest in full for the first step only; later steps name them by digest unless the assistant asks. | Change (`step-context.mjs`) |
| RUN-17 | **Revisions first, between documents.** `nextStep` returns an open revision request before the next new document, but not between two steps of a document that is mid-run. | Change |
| RUN-18 | **Dependents.** Each version records the fact sheets it was compared with. When one of those documents gets a newer version, the dependent shows **Outdated** with the reason, next to the existing *source changed* and *reference changed*. | New |
| RUN-19 | **Project answers.** A person's answer to a blocking comment can be marked as applying to the whole project. It is stored on the project (`planning.answers`) and returned in every later step context. | New |
| RUN-20 | **Unapproved reference.** `next` no longer carries `unapproved_reference` as a pause. The version records `approved: false` as today and a non-blocking comment says which reference version was used. `set_reference_use` stays accepted and suppresses that comment. | Change ([open question 2](#14-open-questions)) |

## 4. Versions, checkpoints and anchors

| Id | Requirement | State |
|---|---|---|
| VER-1 | The user sees `v1`, `v2`, …: the run number. Each is the output of the last applicable step. | Change |
| VER-2 | Checkpoints are listed under History as `v2·draft`, `v2·checklist`, `v2·source-qc`; read-only; visible to everyone who can read the document. | Change (the Versions panel becomes History) |
| VER-3 | A version's checklist results, facts and comments belong to that version. The next version starts with open comments carried over. | Change |
| VER-4 | **Anchors.** A thread is anchored to a section id and the quoted text. Section ids are kept across checkpoints and across a revision for sections it does not replace. The same anchor resolves in the rendered Word file and in the text preview. | Change: write each section's id into the .docx (`word.mjs`) so the rendered view can find it |
| VER-5 | **Carrying a comment forward.** If the quoted text changed in the new version, the comment is marked "earlier wording". If its section is gone, it is listed as detached. It is never dropped. | Change |
| VER-6 | **No cascade rule is replaced.** Today a new version of an earlier step leaves later steps showing "Source changed". A revision is now a whole new run, so within a document that state no longer occurs. | Change |
| VER-7 | **Migration.** For each document: existing step versions are grouped into runs by following `basis` back from each version of the last applicable step; versions not reachable form an unfinished run. Threads move to the document with the run of the version they were on. Approvals keep pointing at the same file. `schema.sql` stays additive and safe to rerun. | New |

## 5. Plan board

The board keeps one column per step. Only documents the assistant generates fill them.

| Row type | Step columns | Final column |
|---|---|---|
| Generated | One status per step: Not started · Running · Done `vN` | Not started · Needs source · Running · Paused · Failed · Ready for review (open comments, blocking count) · Revision requested · Revision running · Approved `vN` · Outdated |
| Supplied | One merged cell: **Supplied** (file name and version), **Held outside** `vN`, or **To be supplied** | Redacted `vN` where the document is published |
| Applicability check | One merged cell with the decision and its reason | Not required (with reason) · To be supplied |

| Id | Requirement | State |
|---|---|---|
| BOARD-1 | `WAITING`, `ACTION_REQUIRED` per step and `continued` are removed from `status.mjs`; the statuses above replace them. "Awaiting file" is renamed "To be supplied". | Change |
| BOARD-2 | A progress line above the board while a run is live: "Running: #14 Recruitment and consent — Source QC (step 3 of 4)". "Paused" with Continue when the run state is stale. | New |
| BOARD-3 | Clicking a row opens its latest version. Step cells only show status; checkpoints open from History. | Change |
| BOARD-4 | During a revision the step cells show the running run; the final column shows "Revision running" and still opens the previous version. | New |
| BOARD-5 | No step runs on a supplied document; its Checklist step is no longer applicable. | Change ([open question 3](#14-open-questions)) |
| BOARD-6 | A "Not required" decision shows its reason and can be changed by the owner or an editor. | New |

## 6. Document view

| Id | Requirement | State |
|---|---|---|
| VIEW-1 | The main area renders the stored .docx of the version, in the browser, from the same bytes the user downloads. Today the Style view is HTML drawn from `app/shared/document-style.mjs`. The views make no network requests by design (`connectDomains: []`), so the renderer is bundled and the file arrives through the existing workspace read. | Change (`reader.js`; a bundled .docx renderer) |
| VIEW-2 | The view shows the same content, order and styles as the file. Page breaks are approximate: a browser renderer does not paginate like Word, and the server has no Word-to-PDF converter. The view says so in a tooltip on the page count. | New ([open question 4](#14-open-questions)) |
| VIEW-3 | `[[...]]` placeholders are highlighted. | Keep; make it work in the rendered view |
| VIEW-4 | Top bar: version picker, **Changes since vN**, Download. Approve and Revise stay in the bottom bar, after the comments (agreed with the product owner, December 2026). | Change |
| VIEW-5 | Sidebar tabs: **Checklist** (every item with its result; an unmet item links to its comment), **Source QC** (totals, then the facts, filterable; a fact shows source, locator, quote and status), **Comments** (filters Team, Assistant, Blocking, open or resolved; detached comments on top). One Review list per step exists today; this regroups it per version. | Change |
| VIEW-6 | Comments always show beside the rendered document. Source QC and Checklist may switch the main area to the text preview of the same version, where facts are underlined. | Change |
| VIEW-7 | The view opens at once with the document's name and shows an inline error with **Retry** when a read fails. The loading state never stays after a failure. | Change (`drawLoading` exists; add the error state) |
| VIEW-8 | A download of a version that is not approved, or that contains placeholders, has `DRAFT` in its file name. | New |
| COM-1 | An assistant comment shows the default it assumed and the text it points at. | Change (findings gain `assumed`) |
| COM-2 | Team comments are added by selecting text in the rendered document. | Change |
| COM-3 | Each comment can be answered, resolved or ignored. Resolved and ignored are the same for the assistant and are never raised again. | Keep (0.1.22) |
| COM-4 | Only the Comments tab asks for action. | Change |
| COM-5 | Mentioning a team member notifies them; nothing else notifies except being added to a project. | Check against `mail.mjs`; remove any other notification |

## 7. Review: Approve and Revise

| Id | Requirement | State |
|---|---|---|
| REV-1 | **Approve** is available on the current version when the run is finished, whatever is open. The confirmation shows the open blocking count and the number of `[[...]]` placeholders in the file. Today `canApprove` requires Done or continued. | Change |
| REV-2 | **Revise** is enabled when something is new since the last request on this document: an answer, a team comment, or a changed source or reference. The button says how many assistant comments are unanswered. | Change |
| REV-3 | **The request is a snapshot.** It stores the thread ids and answers it includes. Comments added while the revision runs stay open and carry over. | Change (`revision.request`) |
| REV-4 | A revision is a new run from Draft. Draft receives the previous version's content and the request, and saves `changes` only. Sections it does not name are copied unchanged. | Change (today a revision is one step) |
| REV-5 | Checklist, Source QC and Style run again in that run. | Change |
| REV-6 | **Resolved stays resolved.** A finding saved with the key of a thread a person resolved or ignored is dropped by the server, unless that section's text changed since. Today this relies on the assistant reading `resolved_by_people`. | Change |
| REV-7 | An answered assistant comment closes when the new version reflects the answer (`addressed`). A team comment the revision addressed is marked "Addressed in `vN`" and left for a person to resolve. | Change (today the server resolves it) |
| REV-8 | **Changes since vN** is computed per section between two versions. | Change (per run instead of per step) |
| REV-9 | If nothing needs changing, the request closes without a new version and the user is told why. | Keep (`revision.unchanged`) |
| REV-10 | Approve and Revise name the version they act on and are refused, with the current state, if it moved. | Keep for Approve; add for `revision.request` |
| REV-11 | A requested or running revision can be cancelled. Its checkpoints stay in History; the previous version stays current. | Change (`revision.cancel` exists; cover a running one) |
| REV-12 | Revise is available on an approved version. The approval stays on `vN` until `vN+1` is approved. | Keep |

## 8. Redaction

Redaction already removes the text from Word files and PDFs, clears properties and reads every result back
(`redact.mjs`, TECHNICAL.md §12). That stays.

| Id | Requirement | State |
|---|---|---|
| RED-1 | The board cell "Redacted v1" opens the document view on the redacted file instead of downloading it. | Change |
| RED-2 | The sidebar adds a **Redactions** list: term, category and place. Clicking an entry scrolls to it. | New |
| RED-3 | Download sits in the top bar and Revise in the bottom bar, as in the document view. A team comment on a redaction is answered through Revise, which sends the redaction request with the comments. | Change |
| RED-4 | The Redactions list contains the redacted text. It is returned only to people who can read the unredacted version, and is never in the download. | New (check `access.mjs`) |
| RED-5 | Supplied documents are redacted the same way; the redacted copy is their only generated deliverable. | Keep |
| RED-6 | "Out of date" stays as it is; redaction terms saved for the earlier version are offered again for the new one. | Change |

## 9. Part I source rules

| Source rule | Meaning | Examples |
|---|---|---|
| `supplied` | Only the sponsor can provide it. Never drafted. | Protocol, IB, SmPC, DMC charter; every manufacturing, CMC, preclinical and toxicology document |
| `generate` | Always drafted from sources. | Cover letter, synopsis |
| `generate_if_missing` | Drafted from the protocol when the sponsor gives none; replaced if they do. | Evaluation materials (scales, questionnaires, diaries); recruitment and advertising materials |
| `check_applicability` | The assistant decides from the protocol whether it is needed. | QP GMP declaration, PIP decision |

| Id | Requirement | State |
|---|---|---|
| P1-1 | Every document in `catalog/planning/Part-I.md` has a source rule; `check:catalog` fails without one. The plan stores it per document next to `supplied`. | New |
| P1-2 | Every Part I row is Supplied, To be supplied, generated, or Not required with a reason. | New |
| P1-3 | When a file is supplied for a `generate_if_missing` document that has generated versions, the row becomes Supplied, the generated versions move to History and dependents show Outdated. | New |
| P1-4 | A "Not required" reason is also written into the cover letter by its Draft. | New (`catalog/content/B1_cover-letter.md`) |
| P1-5 | **Licensed instruments.** The Draft names the instrument, version, language and licence holder from the protocol and raises a blocking comment asking for the licensed text. A single-item scale whose wording is in the protocol can be drafted in full. | New (content templates, `catalog/workflow/draft.md`) |

## 10. Opening speed and caching

Server reads took 33–311 ms (median 41 ms) in the logs of 1–7 December, so the delay is in the host bridge, the transfer
or rendering.

| Id | Requirement | State |
|---|---|---|
| PERF-1 | A cold open reads the version's file and its open comments. Facts load when the Source QC tab opens; other versions and History on demand. | Change (`project.read` / reader reads) |
| PERF-2 | The reader's cache is keyed on the document's version and, separately, on its review state. Today it is keyed on the project's stamp (`reader.js`), so any change in the project reloads the open document. | Change |
| PERF-3 | Reopening an unchanged document reads no document body; the existing stamp check tells it whether comments changed. | Change |
| PERF-4 | Timings are recorded in the view (click, bridge reply, first page drawn, sidebar ready, payload size, cache hit) and sent with the next request, logged on the `ctis: 'mcp'` line. | New (extend `scripts/measure-preview.mjs` to print them) |

## 11. Documents and instructions to update

Update with the release that changes the behaviour.

| File | Change |
|---|---|
| `docs/TECHNICAL.md` §1, §2, §3, §6, §12 | Terms, statuses, the loop, versions, the supplied and redacted columns. |
| `docs/MCP.md` §3, §5, §7, §11 | Tools and actions removed or added, the loop, revision as a run, ChatGPT operations. |
| `docs/FEATURES.md`, `docs/CATALOG.md` | Review flow; source rules. |
| `docs/RELEASE.md` | Token lifetimes (AUTH-5); anything a deploy must check. |
| `catalog/workflow/findings.md`, `revision.md`, `draft.md`, `checklist.md`, `source-qc.md`, `planning.md` | No stops; revision from Draft; fact sheet; licensed instruments; source rules. |
| `mcp/tools.mjs` `instructions`, `chatgptInstructions`, both `SKILL.md` | Follow `next`; never stop for a finding; no `continue_past`. |
| `plugins/*/plugin.json`, `.claude-plugin/marketplace.json` | New versions per release, as in earlier releases. |

## 12. Releases and acceptance tests

Tests are `node --test` files in `tests/`, as today. Each line is one test or a small group.

### Release 1: connector and opening

AUTH-1 to AUTH-9, VIEW-7, PERF-2 to PERF-4.

- [x] A refresh without `resource` succeeds with the grant's audience; with a different `resource` it is refused. (AUTH-2, AUTH-3; shared web)
- [x] Two refreshes with the same refresh token inside 60 seconds both succeed. (AUTH-4; shared web)
- [x] The token log line carries grant type, `resource` present, outcome, and no credential. (AUTH-1; shared web)
- [x] The forwarder passes a 401 and its `WWW-Authenticate` header through unchanged. (AUTH-6)
- [x] The view reconnects after a failed connection and lands on the same project and document. (AUTH-7)
- [x] Reopening an unchanged document makes no document read. A comment added by another person shows on reopen. (PERF-2, PERF-3)
- [x] A failed document read shows Retry, and Retry loads it. (VIEW-7)

Cannot be tested here and must be checked by a person after deploy: a ChatGPT session and a Claude session each survive
two token renewals, including an idle tab; a connection made before the release survives a renewal.

### Release 2: pipeline

RUN-1 to RUN-20, VER-1 to VER-3, VER-6, VER-7, BOARD-1 to BOARD-6.

- [x] A document with blocking findings at Draft runs to Style without a person; the findings are comments on `v1`. (RUN-2)
- [x] A run cut off after Checklist resumes at Source QC through `get_ctis_step` and saves each step once. (RUN-5)
- [x] A save repeated with its `request_id` returns the first result; the same id with another payload is refused. (RUN-4)
- [x] A save on a stale `base` is refused and returns the latest checkpoint and the next step. A Style save in a run with no Source QC checkpoint is refused. (RUN-3)
- [x] A Source QC save quoting text that is not in the stored source is refused; one citing a name-only source is accepted and counted. (RUN-9)
- [x] A Style save that changes a verified fact is refused. (RUN-10)
- [x] A run with no save for 10 minutes shows Paused. (RUN-7)
- [x] A revision requested while another document is between two steps is returned after that document's last step. (RUN-17)
- [x] An answer marked for the whole project is in the next document's step context. (RUN-19)
- [x] No supplied row shows Waiting; "To be supplied" replaces "Awaiting file". (BOARD-1)
- [x] A database with 0.1.22 data opens after migration with the same approvals, files and threads, and each document's versions grouped into runs. (VER-7)

### Release 3: document view and review

VIEW-1 to VIEW-6, VIEW-8, COM-1 to COM-5, REV-1 to REV-12, VER-4, VER-5, RED-1 to RED-6, PERF-1.

- [x] The rendered view contains every section of the stored .docx in order, and each section id resolves to an element. (VIEW-1, VER-4)
- [x] After a revision, every section not named in `changes` is byte-identical to the previous version. (REV-4)
- [x] A finding saved with the key of a resolved thread is dropped; it is kept when that section's text changed. (REV-6)
- [x] A comment on rewritten text shows "earlier wording"; one on a removed section shows as detached. (VER-5)
- [x] After `v2`, Revise is disabled until something new is added. (REV-2)
- [x] A comment added during a running revision is open on the new version. (REV-3)
- [x] Approve on a version with open blocking comments succeeds, and the confirmation data carries the blocking and placeholder counts. (REV-1)
- [x] A redacted file opens in the view; the Redactions list is refused to a person who can read only the redacted file. (RED-1, RED-4)

### Release 4: more of Part I

P1-1 to P1-5.

- [x] `check:catalog` fails for a Part I document without a source rule. (P1-1)
- [x] A plan built from the catalogue has no Part I row outside the four states. (P1-2)
- [x] Supplying a file for a generated `generate_if_missing` document moves its versions to History and marks dependents Outdated. (P1-3)

## 13. Risks

- **Migration (VER-7)** changes how every existing version is numbered for the user. Test it on a copy of production data before deploy.
- **The .docx renderer (VIEW-1)** adds to the view's bundle, which both hosts load through the tool bridge. Measure with PERF-4 before and after.
- **RUN-2 removes the only stop** before an unreviewed document feeds the next one. RUN-15, RUN-18 and RUN-19 are what keep that safe; do not ship RUN-2 without them.
- **The token fix is unconfirmed.** If the logs from AUTH-1 show another cause, AUTH-2 and AUTH-3 change.

## 14. Open questions

Each has the answer this scope assumes. Build on the assumption; do not wait.

1. **Step order.** The code runs Checklist before Source QC, decided on 3 December because Checklist adds content. The spec lists Source QC first. Assumed: keep the code's order.
2. **Unapproved reference.** Assumed: no pause; a non-blocking comment (RUN-20).
3. **Checklist on supplied documents.** Today a supplied file is checked. Assumed: no step runs on it (BOARD-5).
4. **Rendering.** Assumed: a bundled browser renderer with approximate page breaks, because the views make no network requests and the server has no converter. A server-made PDF would match pages but needs a converter in the shared web service.
5. **DMC charter.** Assumed: supplied.
6. **Pause after.** Assumed: 10 minutes; revisit with the step times logged in Release 2.
