# TrialAgents CTIS: MCP server, Claude plugin and ChatGPT plugin

This file defines what Claude and ChatGPT see: the plugins, their one skill, the MCP tools and their permissions, the assistant loop and Word filling. It replaces the tool list in [TECHNICAL.md §7](TECHNICAL.md#7-mcp-tools). The ChatGPT plugin uses the shared store and workspace with its own operation names; [§11](#11-chatgpt) lists the few differences.

## 1. Goals

1. **Few permission prompts.** A user approves one write tool once ("Always allow") and can then run a whole submission. Reads are marked read-only so they can be allowed together.
2. **Claude always knows what to do next.** Every result says the next call. Every step's context comes from the server, never from chat history, so a run can resume in any conversation.
3. **People decide.** Approval, the not-required decision, sharing and billing are not tools. Only a person can do them, in the app.

## 2. Plugin

| | |
|---|---|
| Plugin | `trialagents-ctis` |
| Skill | `ctis` (one skill) |
| MCP | `https://mcp.trialagents.com/ctis/claude` (HTTP, TrialAgents OAuth) |
| App | `https://ctis.trialagents.com` |
| Layout | `plugins/claude/.claude-plugin/plugin.json`, `plugins/claude/.mcp.json`, `plugins/claude/skills/ctis/SKILL.md`, `plugins/claude/README.md`, `.claude-plugin/marketplace.json` (as in Pipeline) |

### Skill

The skill is [`plugins/claude/skills/ctis/SKILL.md`](../plugins/claude/skills/ctis/SKILL.md). A test checks that every tool it names exists on the server.

All detailed instructions (planning, steps, QC, Word, revision) come from the server, so they can change without a plugin release.

## 3. Tools

### Model tools

| Tool | Read only | Purpose |
|---|---|---|
| `open_ctis` | Yes | Show the workspace: projects, a project's plan, or one deliverable. Called first in every conversation; returns the `workspace_context` the other tools need. |
| `read_ctis` | Yes | Every read except a step, chosen with `what`: `projects`, `project` (a plan with statuses), `deliverable` (versions and threads), `logs`; the catalog: `planning` (planning checklists for Part I and each country, naming instructions, planning guide), `catalog_item`, `catalog_search` (content templates, styling instructions, workflow guides by regulatory code, country and language); and `sources`: search or read passages of a stored source (protocol, IB, manuals) with locators for quoting. Text answers without opening the workspace. |
| `get_ctis_step` | Yes | Everything for one deliverable, or for the next one in a project (`next: true`): see §4. With `revise: true` it returns the revision context. With `redaction: "D01"` it returns what the assistant needs to prepare that document's redacted version (TECHNICAL.md §12): since release 3 also the terms of the earlier redacted version (`previous.terms`, offered again) and the team's comments on it (`comments`); only for people who can read the final version. |
| `save_ctis` | **No** | The only write tool. One `action` per call: `create_project`, `update_project`, `save_plan`, `record_resource`, `complete_resource` (adds the original file, a newer file or the assistant's extract, in parts if long, to a source already recorded), `save_version`, `reply`, `supply_document` (a supplied document's file: uploaded from the chat, a stored source, or held outside; for a drafted `generate_if_missing` document the sponsor's file replaces the drafts, which move to History, P1-3), `save_redaction` (the redacted version of an approved final document, from a list of terms), `save_deviation`, `set_reference_use` (the user chose to go ahead with an unapproved reference document; remembered for one adapted document or all of them, `use: ask` forgets it). Returns the saved IDs, versions and `next_hint`. Its input is one flat object (Claude does not accept a top-level choice of schemas); the server checks the fields each action needs. |

Annotations: the three read tools have `readOnlyHint: true`, `openWorldHint: false`. `save_ctis` has `readOnlyHint: false`, `destructiveHint: false` (everything it writes is a new version or a new record; nothing is overwritten or deleted), `idempotentHint: true` (every call carries a `request_id`; a retry returns the first result), `openWorldHint: false`. Saves email nobody: the only emails are a mention in a comment and being given access to a project (COM-5).

Why one write tool: Claude asks per tool, so each extra write tool is another prompt before anything useful happens. One `action` field with a strict schema per action is as clear for Claude as separate tools (Pipeline's `edit_pipeline_records` works the same way).

Why only three read tools: claude.ai asks once per tool, read-only tools included (testing 0.1.6 took five prompts before the first plan). `read_ctis` therefore holds every lookup, chosen with `what`, while `open_ctis` (it displays the view) and `get_ctis_step` (the run loop) keep their own jobs. A conversation asks at most four times, three before the first plan; users can also set the connector's tools to Always allow.

Workspace first (as Pipeline): `open_ctis` and every `save_ctis` result carry a `workspace_context`, an HMAC of the user (and ChatGPT's session), never of the access token, so it survives a token renewal (AUTH-8) that the model cannot guess. `read_ctis`, `get_ctis_step` and `save_ctis` run only with it; without it (or a `save_ctis` with one from another conversation or an older view) they return an error naming the `open_ctis` arguments (project, deliverable) and asking the assistant to reopen the workspace and repeat the call itself, without asking the user; nothing runs. So the workspace is always shown before the first read or save of a conversation. Since 0.1.22 a read (`read_ctis`, `get_ctis_step`) that carries a well-formed context from an earlier view runs, and its result carries the current `workspace_context` with a `workspace_context_note`: the comments of a Revise and continue sent from an older view are read at once instead of failing. One view (December 2026): only `open_ctis` shows the workspace (`ui://trialagents-ctis/claude-workspace-v4.html`; v1 to v3 still read, and ChatGPT's view is `chatgpt-workspace-v2.html`). A save shows no view of its own; the view already open follows the saves through its change check (`workspace.stamp`), and on the projects page it opens the plan of a project the assistant has just created. The address changes whenever the view does, because Claude keeps a view it has read under its address (release 4 under v3 showed "undefined" statuses). Planning asks only for the protocol (or its synopsis) and the countries; sponsor documents are offered as optional.

Connector session (single final deliverable, release 1): the shared web service's token endpoint accepts a refresh without `resource` (the grant's own audience), answers a replaced refresh token with the same new pair for 60 seconds and logs every exchange; lifetimes are in [RELEASE.md §5](RELEASE.md#5-connector-sessions-and-token-lifetimes). A missing or invalid token gets 401 with `WWW-Authenticate` naming the resource metadata, passed through unchanged by the shared MCP forwarder. The workspace view's requests may carry `timings` (its last opening: `bridge_ms`, `document_ms`, `sidebar_ms`, `payload_bytes`, `cache_hit`, `failed`), logged as `view` on the `ctis: 'mcp'` line and never stored.

Retries (0.1.22): the endpoint retries sign-in and the store call up to three times when the database connection drops, and answers 503 with `Retry-After: 2` if it still fails. A store error says to call again with the same arguments and `request_id`, and carries `retry: true`. Both hosts' instructions, the skills and the revision guide tell the assistant to retry a call that fails with a connector, network or session error or times out, up to three times, then reopen the workspace and try once more, and never to ask the user to click again.

Resolved means ignored (0.1.22): `get_ctis_step` lists the comments and findings a person resolved on this document in `resolved_by_people` with `resolved_rule`. The assistant does not raise them again, does not ask about them, keeps the default wording and leaves details only the user can give blank. A finding reported again with the key of one a person resolved stays resolved and is returned in `ignored`; since release 3 this holds for a key resolved on any step of the document, unless the text of that section changed since (REV-6). A finding may carry `assumed`: the default the assistant wrote in where a person must answer; the workspace shows it with the comment (COM-1). A requested revision with nothing to change is saved with empty `changes` and the answers in `addressed`: the request closes without a new version.

Sources are kept the first time: a `record_resource` whose attachment cannot be fetched or read still stores the name, version and any text, says `original: pending` and why, and logs the failed check. Each passage keeps its origin (`file`, `assistant_extract`, `pasted`), so a later file replaces only the file's passages; recording the same name and version, or the same bytes (`duplicate_of`), returns the source already there. Every result carries a one-line receipt ("Protocol v5.0 · text: extract (sections 1-9) · original: pending").

Every request: the MCP endpoint writes one JSON log line per request: `{ctis:'mcp', assistant, method, tool, op, auth, error, status, duration_ms}` (`auth` is `missing`, `failed` or `unavailable` when sign-in did not pass; a streamed answer is logged when it ends). Never arguments, text or files.

Failed calls: every call that is refused (workspace_context, arguments) or fails (an attachment that cannot be fetched, a store error) writes one server log line and a `request.failed` entry in the activity log (`read_ctis` `what: logs`, Settings → Logs), on the project when the person can open it: tool, stage, status, message, and for attachments the check that failed (reference, link, host, download, size, redirects) with the file's name, type and host, and how long the call ran (`duration_ms`). Never the download link or file contents. Only an assistant connection writes these entries.

### Not tools (people only)

Done in the app (browser or the workspace inside Claude) through the app's own API, never by Claude:

- Approve final document
- Continue a paused or failed run (`run.continue`); in the chat, the user asks the assistant to continue
- Mark a document not required, with the reason, or required again (`document.requirement`)
- Answer a blocking comment for the whole project (`thread.reply` with `project: true`)
- Share, change or revoke access, invite, billing
- Delete or archive a project, restore a version, duplicate a project
- Upload source and template files (a supplied document's file can also come from the assistant, see `supply_document`)

The workspace inside Claude is one bundled file (an MCP App) and makes no requests to `ctis.trialagents.com`. It reads through `ctis_workspace_read` and saves through `ctis_workspace_request`, two app-only tools on the same MCP connection, as in Pipeline. The host keeps both from the model. `ctis_workspace_read` is marked read-only (`readOnlyHint: true`, `openWorldHint: false`) and refuses anything but a read (account, preferences, projects, deliverables, document sources, sources, sharing list, logs, files, next step) or any call with a `request_id`, so opening documents in the workspace asks for no approval. It runs as the signed-in person and is recorded as "Claude workspace" in Logs, so people's own clicks (approve, Continue, comments) work there; creating projects and recording sources stay with the assistant. Word files download through Claude; other links open in the browser.

## 4. Step context

`get_ctis_step` returns one bundle, so Claude never needs chat history:

| Part | Contents |
|---|---|
| `deliverable` | Code (`D04-QC`), document, part, country, language, variant, step, filename; `run` and `version` (`v2`). The document carries its Part I `source_rule` (release 4), and for `generate_if_missing` `if_supplied`: a sponsor file given later is recorded with `supply_document` instead of drafting |
| `not_required` | Cover letters only (P1-4): every document the plan marks Not required, with code, name and reason, to write under Documents not submitted |
| `instructions` | The workflow guide for this step type, plus any plan-level instruction for the step |
| `content_template` | The matching content template (by code, variant, country, language): sections, fill levels, standard wording, template checklist. In full for the first step of a run; later steps get its `digest` and `text_left_out` unless asked with `full: true` (RUN-16) |
| `styling` | Draft and Style steps: the styling instructions, general first and specific last (specific wins), and for the Style step the Word file's kind (layout or form) and slots |
| `planning_checklist` | The planning checklist row(s) for this document, with national notes. Not sent when revising; nor is the template checklist's separate list (it is in the template text) |
| `input` | The checkpoint this step works on: the step before it in the same run, or the final version for a revision |
| `sources` | Effective sources and user templates, with handles for `read_ctis` (`what: sources`); after the first step of a run, `sources_digest` and `sources_left_out` instead unless `full: true` |
| `threads` | Open findings and comments on this step; `earlier_issues` lists the open ones of earlier steps in the run. In a revision, the open threads of every step, each with its `deliverable` |
| `revision` | When revising: `version` (`v1`), `new_version`, `requested_by`, open and flagged threads, threads resolved since, sources and templates added or removed |
| `fact_sheets` | Checklist steps: the fact sheets of the project's other finished documents (RUN-15) |
| `project_answers` | Answers a person gave for the whole project (RUN-19) |
| `revise` | `true` when the run picked up a revision the user asked for in the workspace (Revise; Revise and continue before December 2026), §7 |
| `output_schema` | What `save_ctis` `save_version` expects for this step |
| `next` | What to do after saving |

## 5. The loop

**Default steps:** Draft → Checklist → Source QC → Style. Each step shows the user what it is about: Draft the text with what is missing highlighted; Checklist the checklist with a result per item; Source QC every fact underlined, with its source and passage; Style the Word package. Comments can be added on any deliverable at any step. Optional steps: Team review, Internal guidelines, and custom steps.

**Who does a step (December 2026).** Each step of `save_plan` has `performer`: `assistant` (default; the assistant runs it) or `person` (human intervention: done on the final version and marked done in the workspace with `step.signoff`; `get_ctis_step` never returns it). Only `custom`, `team` and `guide` can be done by a person, and a new one goes at the end. A custom step the assistant runs may have `view` (`comments`, `checklist`, `qc`); the step context gives it, and otherwise the assistant chooses: `checks` with a `label` each for a checklist, `claims` for Source QC facts, findings only for comments.

**Plan.** Claude reads the planning guide, the planning checklists and the naming instructions, then saves the plan with `save_ctis` `save_plan`. With the plan it saves `planning`: the study's populations (id, label, description, reason), the Part I scope (`in_plan`, `completed_outside`, `later`), the reference package (country and language) and the format choice (`sponsor_format`, `country_format`). Each document may name its `population` and the document it is adapted from (`based_on`, another document of the plan, no cycles). The planning guide (`catalog/workflow/planning.md`) says how to decide populations and recommends the reference-package order. The plan opens in the workspace straight away. There is no separate confirmation: the user asks for changes in the chat (each saves a new plan revision), and says when to start.

Changed 7 December 2026 (single final deliverable, release 2): a document's steps form a **run**; the user sees `v1`, `v2`, … (one per run), and nothing a person must answer stops a run.

**Order.** Part I top to bottom, then the reference package's documents, then each other country's Part II documents top to bottom. One document runs through all its steps (one run) before the next document starts. The assistant follows `next` in the same turn, across steps and documents, without waiting for the user, until it says to stop.

**Adapted documents.** For a document with `based_on`, the first step's context includes `reference`: the reference document's approved version (or its latest, marked `approved: false`) with its content. Nothing waits for that approval and nothing pauses (RUN-20): the run drafts from the reference's current version and the server adds a non-blocking comment to the new version naming the reference version used. `set_reference_use` (for that document, or for all adapted documents) records that the user chose to go ahead, and the comment is then left out. The version records which reference version it was drafted from; when the reference later gets a different approved version, the adapted document's final column shows **Reference changed** until a revision redrafts it.

**Running a step.** `get_ctis_step` (next) → do the work → `save_ctis` `save_version`. Findings Claude can fix from what it already has are fixed before saving. The save result returns `next`:

- the next step of the same document (the document just saved goes on first), or
- a revision the user asked for in the workspace (`revise: true`), before the next new document but never between two steps of a document mid-run (RUN-17), or
- the first step of the next document, or
- `stop`, with a summary of what a person can now do: `readyForReview`, `revisionRequested`, `approved`, `failed`, `needsSource`, `toBeSupplied`, `toRedact`, `outdated`.

**Order and idempotence.** A step saves once per run, after the step before it in the same run, on `base` = the step's current checkpoint; otherwise the save is refused with the run, the latest checkpoint and the next step, so a second conversation re-synchronises (RUN-3). A repeated `request_id` is answered from its receipt before any other check; the same id with another payload is refused (RUN-4). `get_ctis_step` without a deliverable returns the step after the document's latest checkpoint (RUN-5).

**Checks on save.** Source QC: every quote must be in the stored text of its source at the passage named, after whitespace normalisation; a source recorded by name only or without readable text is skipped and counted in the result's `quotes` (RUN-9). Style: a fact verified at Source QC must still read the same unless the save's `note` names the change (RUN-10). Three refused saves of a step in a run mark it **Failed** with the reason; a person's Continue clears it (RUN-11). Every step after the first may send `changes` against its input (RUN-13); Source QC sends the fact sheet in `facts` (RUN-14).

**Nothing stops** (RUN-2). Findings and comments are comments on the version: `input_required` ones count as blocking on the final column, `flagged` ones are completed later; neither stops the run, which continues with the default the assistant assumed or a `[[...]]` placeholder. `continue_past`, Ignore and continue and ChatGPT's `ctis_continue_past` are removed. Empty Word fields and images that could not be added after a Style save are flagged. A person answers in the thread (optionally for the whole project, RUN-19), resolves, or asks for a revision.

**Running, Paused, Failed** (RUN-7). `run.start` (save_ctis action `start_run`, ChatGPT `ctis_start_run`, called when the user says to start, continue or resume) and every `version.save` record the run state; `step.context` (get_ctis_step) only reads (round 13, December 2026) (`ctis.run_state`: document, run, step, holder, time). Under 10 minutes old the run shows Running; older, **Paused**; after three refused saves, **Failed**. The progress line shows only a run that is moving; Paused (yellow) and Failed show on the document's final column and in the document view, with a tooltip naming the step where it stopped and asking the user to have the assistant resume. There is no Continue button (December 2026): when the user asks, the assistant calls `get_ctis_step` with `resume: true` (and the deliverable to resume one document), which clears the refusals as `run.continue` did, records `run.continued`, and returns the step. A Paused run needs no flag: `get_ctis_step` without a deliverable picks it up.

**No cascade within a document** (VER-6). A revision is a whole new run, so a document's later steps never show "Source changed". Other documents compared with this one show **Outdated** when it gets a newer version (RUN-18).

**Conversations.** The loop runs inside the conversation. Each step re-reads its context from the server, so a long run does not depend on what is earlier in the chat; Claude compacts older messages as needed. If the conversation ends (closed, out of context, interrupted), the progress is already saved. In any new conversation, "continue EX-101" calls `get_ctis_step` with `next: true` and resumes at the right place. The workspace also shows **Continue**, which posts that message into the chat where the host allows it.

Starting a fresh conversation for every step is not possible: neither Claude nor ChatGPT lets a plugin open new chats. It would need TrialAgents to run the model itself (unattended runs), which is out of scope for the first release.

## 6. Source QC

Fact by fact, per [CATALOG.md fill levels](CATALOG.md#fill-levels):

- Every `study` fact links to a source passage: source record, version, locator (section, page, table) and the quoted passage.
- `standard` wording links to the content template and is checked against the protocol. A contradiction is **Conflicting information**.
- `user` values record who supplied them and when.
- `site` and `blank` items are placeholders, not findings.
- A fact without a passage is **Missing data**.

## 7. Revision

**Revise.** After commenting, the user clicks **Revise** (Revise and continue before December 2026) on the document's final version in the workspace (in Claude, ChatGPT or the browser). The view records a revision request on the server (`revision.request`, people only, on the last step's current checkpoint; refused while a run is in progress) and, inside an assistant, asks it to go on. The request holds until the new run saves its first step: the final column shows "Revision requested", then "Revision running", and `get_ctis_step` without a deliverable, in any conversation, returns the document's first step with `revise: true`. The revision is a new run (`v2`): the first step saves `changes` against the final version, then `next` runs the later steps of that run, and the run continues unless the user asked for this revision only. A failed save is retried with the same `request_id` (or the deliverable read again); the user is never asked to click again.

`get_ctis_step` with `revise: true` returns the final version being revised, the open comments of every step of the document (each with its `deliverable`) with replies and anchored text, changes to the document's sources and templates since that version, and the step instructions. Claude sends back only the changed sections (`save_version` with `changes`: section id → new content, plus which threads each change answers). The server builds the new version from the previous one and the changes, keeps the rest unchanged, and shows what changed. With no comments and no changes, Claude asks what to change.

Release 3: the first step of a revision saves `changes` only; `content` is refused (422) and every section `changes` does not name is copied byte for byte (REV-4). The request is a snapshot of the open threads and the people's answers (REV-3); comments added while it runs stay open and carry over. When Claude says a change answers an assistant comment, the server adds Claude's reply and resolves it; a team comment it answers gets the reply and is marked "Addressed in vN", left for a person to resolve (REV-7). A requested or running revision can be cancelled from the workspace (`revision.cancel`, REV-11): the previous version stays current, the cancelled run's checkpoints stay in History, and `next` no longer offers it. Findings on sections the revision did not touch carry over to the new version; findings on changed sections are closed unless Claude reports them again (a finding reported with the same key keeps its thread and number).

## 8. Word files

The Style step fills the Word file of the document's styling: an authority form (for example `K1_recruitment-arrangements_DE`), a layout (the default L1 design), or the user's own layout.

- `get_ctis_step` returns the styling: its instructions (general first, specific last) and the Word file's slots with their descriptions. Slots are coded fields (`{{kv102}}`), yes/no choices that keep or remove parts of a form, checkboxes, and for layouts the title, subtitle, body, footer and page words.
- Claude sends `save_version` with the content and `fill`: a value for each slot. Layout content uses blocks (headings, paragraphs, lists, tables, timelines, notes, images from stored files) and inline marks (`**bold**`, `__underline__`, `[[missing information]]`).
- The server writes the .docx, keeps every style of the template, stores it on the version (`<filename>_v<n>.docx`) and reports required slots left empty as flagged findings (completed later, never blocking).
- The default layout's font, sizes and colours come from one spec, `app/shared/document-style.mjs` (Arial; the workspace greens and greys for title, bands, headings and table headers). The layout file, the blocks the server writes into it, and the Style step's view of a document made with it all use it.
- An authority form (`kind: form`) is never restyled: only its fields, choices and checkboxes change.

Why the server writes the file rather than Claude: Claude can only edit a .docx inside its code sandbox, whose network access is restricted by default, so it cannot reliably fetch the template from TrialAgents or send the result back. Passing a .docx through a tool call as text costs tens of thousands of tokens per document and breaks on large files. Having Claude decide the content and the server write the file gives the same result in Claude and ChatGPT and leaves authority forms intact. Claude still controls every part of the document (header, footer, tables, images, sections) through the slots.

**User layouts and sources.** Uploaded in the app: on the Templates or Sources page, or from the workspace inside Claude. Storing the file is the default; a user can choose name only. If a file is only attached in the chat, Claude reads it there, records it by name and version with `record_resource`, and tells the user that uploading it in the workspace lets later runs (and other conversations) use it.

## 9. Workspace inside Claude vs browser

| Action | Workspace in Claude | Browser |
|---|---|---|
| Header button | **Open TrialAgents app ↗** | **Open in Claude**, **Open in ChatGPT**: open the plugin's directory page |
| New project | Posts "Start a new TrialAgents CTIS project." into the chat | Offers Claude or ChatGPT (no form) |
| Revise | Waits for replies and comments still being saved, saves replies still being typed, records the revision request on the server, then asks the assistant to revise and continue the plan | Records the revision request; the next run in Claude or ChatGPT picks it up first |
| Run the plan | No button: the user asks in the chat. A step cell opens nothing; its tooltip says where it stands or what starts it ("Ask ChatGPT to generate this document.", "Runs after Draft."). The document's name or file name opens its latest version; a status opens nothing. A progress line names the live run | Same, naming Claude or ChatGPT |
| Review list | The final version (release 3): tabs Comments (every step's comments, labels and filters Critical, Minor, Team, with Open and Resolved; the only tab that asks for action), Checklist (the run's checklist) and Source QC (the facts, read when the tab opens, with the text preview underlined). A checkpoint: one list for its step: checklist results (Passed, Flagged, Input required, Other), Source QC facts that need a look, findings and comments, with filters | Same |
| Document | The stored Word file rendered in the view (bundled renderer; approximate page breaks); a checkpoint or a version without a file shows the text. Top bar: Versions (a sliding panel: each version's date, approved or not, Open, Restore), Download, Invite. Bottom bar, after the comments: Cancel revision, Restore vN (an earlier version), Revise and continue (disabled until something is new), Approve vN (with a confirmation naming blocking comments and placeholders); once approved, Download is the main button | Same |
| Redacted version | Opens from the board in the view: the redacted file, its Redactions list (only for people who can read the final version) and comments; Revise asks the assistant to redo it with the comments; out of date: Redact with the same terms | Same; Revise names Claude or ChatGPT |
| Comment (on selected words or the whole document), reply in place (also on a checklist item or a fact: it opens a flagged thread with key `check-<id>`), edit your own, resolve | Yes; shown at once and saved behind, one request each | Yes |
| Opening a document | Shows the document's name and status at once, then the text; if the read fails, an inline error with **Retry** (the loading state never stays). A document opened before shows from the cache at once: its body is kept per version, its review state with the project's change stamp; one `workspace.stamp` read says whether anything changed, and only then the review state is read again, without the body unless a new version came. Sources load when opened | Same |
| Connection | If the handshake with Claude or ChatGPT fails, the view connects again by itself (after 1, 3 and 6 s), then offers Retry; a read that fails is tried once more, on a new connection if the bridge dropped; the view lands on the project and document the assistant opened | Not applicable |
| Paused or Failed | The yellow Paused (or Failed) tag's tooltip says where the run stopped and to ask the assistant to resume; no button | Same |
| Not required | Owner or editor changes the decision and its reason on the row | Yes |
| Approve, Share, Download (a file not approved or with placeholders says DRAFT in its name), History, Restore (final versions), Duplicate, Upload | Yes | Yes |
| Email | Only a mention in a comment and being given access to a project (COM-5) | Same |

Empty states point to the assistant first.

| Downloads | Word files download through Claude; Download all and source files open in the browser | Direct downloads |
| Uploads | Up to 8 MB (larger files in the browser) | Up to 25 MB |

## 10. Open points to verify on the hosts

- Posting a message from the workspace into the chat (MCP Apps message request in Claude; `sendFollowUpMessage` in ChatGPT) on web, desktop and mobile.
- File upload from inside the workspace (sent through `ctis_workspace_request`, up to 8 MB) on web, desktop and mobile.
- How Claude groups read-only tools in its permission settings.
- ChatGPT: the bundled workspace in ChatGPT's full-screen view, its Word downloads, and the private browser test (§11).

## 11. ChatGPT

The root manifest and MCP configuration in `plugins/chatgpt` use the ChatGPT OAuth audience at `https://mcp.trialagents.com/ctis/chatgpt`. The two reviewer case sets use the same runtime. ChatGPT releases can advance independently of Claude.

`open_ctis` opens the panel. Reads use `ctis_read_<subject>`; writes use `ctis_<action>`, including `ctis_complete_resource` and `ctis_set_reference_use`. Each operation has its own schema and annotations in `mcp/chatgpt-operations.mjs`. Catalog guides refer to these operations using the Claude read/write shorthand. Use `get_ctis_step` for workflow context and the dedicated redaction or deviation context tool when preparing those outputs. The shared store applies the same roles, request receipts and revisions.

Approval prompts (0.1.21; `ctis_continue_past` removed in release 2 by RUN-2): only the calls that replace or remove something are marked destructive: `ctis_update_project`, `ctis_save_plan` and (round 13, December 2026) `ctis_complete_resource`, which replaces a source's file or text. `ctis_save_version`, `ctis_reply`, `ctis_supply_document`, `ctis_start_run` and `ctis_record_resource` add a version, a record or a run marker and keep the earlier ones, so they are not: recording a source already recorded (same name and version, or same file) only adds a file or text it lacks and returns `unchanged` for the rest. `get_ctis_step` writes nothing. Nothing moves past open findings any more: they never stop the run. The workspace's reads go through the read-only `ctis_workspace_read`. Whether ChatGPT then asks less often is checked by hand in developer mode.

A complete plan replacement removes omitted rows from the active plan. Findings never stop a run; they stay on the version as comments. ChatGPT accepts study-level material and files up to 8 MB per upload. Use the browser for larger files up to 25 MB. Subscription management is available in the standalone app.
