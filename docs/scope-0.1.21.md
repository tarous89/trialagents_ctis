# Scope: CTIS 0.1.21 (fixes from testing ChatGPT plugin 0.1.20)

Status: built on `claude/ctis-0-1-21-scope` (ChatGPT 0.1.21 / Claude 0.1.15). Base: `claude/festive-keller-rzm5nn` (same tree as `cdf6442`, ChatGPT 0.1.20 / Claude 0.1.14).
Line numbers below refer to that tree.

Every change applies to all three surfaces unless marked otherwise: the browser app (`app/web`, `/api/ctis`), the
Claude plugin (`mcp/tools.mjs` tools and `instructions`, `plugins/claude`) and the ChatGPT plugin (`mcp/chatgpt-operations.mjs`,
`toolListFor`, `chatgptInstructions` in `mcp/http.mjs`, `plugins/chatgpt`). The server (`app/server`) and the workspace
view (`app/web`) are shared, so most fixes land once. When instructions change, change both hosts' texts and both
`SKILL.md` files, and keep the catalog workflow guides (`catalog/workflow/*.md`) in step.

## 0. Decisions already made (do not reopen)

| Topic | Decision |
|---|---|
| Review item labels | **Passed**, **Flagged**, **Input required**, and **Comment** (written by a person) |
| Flagged | Never blocks anything. Non-material points that can be completed later: names, signatures, dates, contact details, empty Word fields |
| Input required | Blocks only the assistant's *automatic* run of the next step of that document. The user can still click Ignore and continue (existing `continue.set`), or ask the assistant to move on (existing `continue_past`) |
| Comments by people | Behave like Input required: block the automatic next step, can be ignored and continued |
| Word font | Keep the current Word font (Arial) and sizes. Change only the colour and background of the title, subtitle, section bands, headings and table headers so they follow the workspace document style (greens and soft greys of `.paperKicker`, `.paper h2/h3`, `.visitTable th` in `app/web/ctis.css`) |
| Style step view | The Style step's document view uses the Word font and the same title/heading colours as the Word file, from one shared set of style values |
| Not in scope | Embedding a Word/DOCX editor in the view (the ChatGPT and Claude views allow no frame or connect domains); OCR on the server; changing national or sponsor templates and authority forms (they are never restyled) |

## 1. Problems found (why each change exists)

1. **Protocol not stored (ChatGPT).** The `file` field of `ctis_record_resource` / `ctis_supply_document` is declared with a
   description only, no type (`mcp/tools.mjs:140`). The activity log shows a string arrived (check `reference`).
   A failed attachment fails the whole call before anything is stored (`mcp/tools.mjs:393-397`), so the name,
   version and any `text` sent with it are lost too.
2. **The error text causes repeated upload requests.** Every attachment error ends with "Ask the user to upload the file on
   the Sources page" (`mcp/tools.mjs:311`); `record_resource` without a stored file says the same (`mcp/tools.mjs:272`).
3. **File or text, never both.** `resource.record` stores the file *or* the text (`app/server/store.mjs:814-816`), and
   `attachUpload` deletes all passages before writing new ones (`app/server/sources.mjs:216`). A chat OCR extract and the
   original cannot live on one source.
4. **The assistant cannot complete an existing source.** `resource.upload` is people-only (`store.mjs:829`), so every
   assistant retry creates a new resource (`store.mjs:802`, `randomUUID`). No dedupe by name, version or hash.
5. **Editors' sources are not attached.** `attached` requires `c.access.owner` (`store.mjs:812`): a source an editor records
   is not in the project, so steps never see it and the assistant asks again.
6. **Any open thread blocks a document.** `loadBoard` counts every open thread, people's comments included
   (`app/server/board.mjs:11`), and `issueCount` > 0 makes the step `action_required` and stops `nextStep`
   (`app/server/status.mjs:46-74,142-165`). Empty Word fields and failed images are raised as blocking `missing`
   findings (`store.mjs:476-477`). So documents stop on trivial gaps.
7. **Revise ends the run.** The Revise message ends at "save version n+1 … answer to each comment" (`app/web/reader.js:353-358`),
   and the revise output in `step-context.mjs:98` and `catalog/workflow/revision.md` say nothing about continuing.
   "Sent for revision" lives only in the open view (`ctx.sent`, `reader.js:219,456`); no later turn can see a pending request.
8. **The same reference question is asked again and again.** `nextStep` pauses before every document adapted from an
   unapproved reference (`status.mjs:153-155`, `mcp/tools.mjs:210`); the user's answer is not remembered.
9. **Connector failures are invisible.** Sign-in failures (401, 503) are answered before `invoke` (`mcp/http.mjs:53-55`)
   and never reach the activity log; nothing records tool timings. The log cannot tell a CTIS failure from a host failure.
10. **Preview is slow.** Every view request goes view → host → MCP → sign-in → a *write* transaction that upserts the account
    row (`store.mjs:1083-1085`, even for reads) → `deliverable.read`, which loads the board, versions, version, threads,
    sources and (Checklist) the catalog view (`store.mjs:376-393`). The reader draws nothing until it all returns
    (`reader.js:24-28`). The prefetch cache holds only what `open_ctis` sent, once, for 60 s (`app/web/host-claude.js:42-47`).
11. **Permission prompts.** In ChatGPT the view's only tool, `ctis_workspace_request`, is marked destructive and open-world
    (`mcp/tools.mjs:154`) though most of its calls are reads. `ctis_reply` and `ctis_supply_document` are marked destructive
    (`mcp/chatgpt-operations.mjs:24-25`) though they only add records. `ctis_save_version` is destructive because it also
    carries `continue_past`, a rare override.
12. **Findings and comments are two tabs.** Checklist and Source QC show the step view and Comments as separate tabs
    (`reader.js:192-196`); a checklist item cannot be replied to; the assistant raises a finding and the checklist item
    separately.
13. **Word looks unlike the workspace.** The default layout is blue (`scripts/build-default-layout.mjs:9-17`), and the block
    writer hard-codes blue fills, blue text and black borders (`app/server/word.mjs:235-249`), so changing the template
    alone would not change those.

## 2. Phase 1: fix what broke

### 1.1 Sources are kept the first time (problems 1-5)

- **ChatGPT file field.** Declare `file` and `redacted_file` as
  `{type:'object', properties:{download_url:{type:'string'}, file_id:{type:'string'}, mime_type:{type:'string'}, file_name:{type:'string'}}, required:['download_url','file_id'], additionalProperties:true}`
  with the existing description (`mcp/chatgpt-operations.mjs` `fileParams` and `toolListFor`). Keep `openai/fileParams`.
- **A failed attachment no longer fails the call.** In `invoke`, an attachment error on `record_resource` /
  `supply_document` is captured, the call goes on with the metadata (and `text` if sent), and the result reports
  `original: 'pending'` with the reason. Still record `request.failed` with the check that failed. Hard errors that are not
  about the attachment (arguments, context, access) still fail as today.
- **File and text kept independently.** Add `origin` to `ctis.resource_text` (`file`, `assistant_extract`, `pasted`) and
  `coverage`/`notes` on the resource for an extract (which sections or pages it covers, "check numbers against the
  original"). `attachUpload` replaces only `origin='file'` passages. Search and read return both, each passage labelled with
  its origin, file passages first. `textState` counts usable passages of any origin; the note says when the only text is
  an assistant extract. Schema change as `ALTER TABLE … ADD COLUMN IF NOT EXISTS` in `schema.sql`, defaulting existing
  rows to `file`.
- **Complete an existing source.** New op `resource.complete` (assistant and people): `{resource, file?, text?, part?, parts?, origin?}`.
  Adds the original to a source that has none (or replaces it with a newer file), or appends extract text in parts
  (`part` 1..`parts`, so a long extract fits within tool-call limits). Exposed as `save_ctis action complete_resource`
  and ChatGPT `ctis_complete_resource` (with `file` as a file param). Access as `resource.record`.
- **Reuse instead of duplicate.** `resource.record` with the same owner, category, name and version as an existing source
  returns that source (and completes it with what was sent) instead of creating another. When a file arrives, store its
  sha256 (already computed in `storeFile`) and return `duplicate_of` when the same bytes are already a source of the
  project. Different versions stay different sources.
- **Receipt.** `record_resource` / `complete_resource` return one line the assistant repeats, for example
  `Protocol v5.0 · text: extract (sections 1-9) · original: pending`.
- **Editors.** `attach_to_project` attaches for the owner or a project editor (`store.mjs:812`).
- **Error and hint texts.** Remove "ask the user to upload … instead" from attachment errors. New rule in both hosts'
  instructions and both `SKILL.md`: before asking for a file, read the project's sources (`read_ctis what: project` or
  `sources`); reuse what is stored; if the document is in this conversation, record or complete it from here (attachment,
  or your extract as text in parts); ask the user for an upload only when a step needs the original and it is pending, or
  a passage is unreadable. Claude cannot pass file bytes: for Claude the normal path is name, type, version and an
  extract as text, original pending, and the user uploads the original on the Sources page when convenient.
- Soften "Take everything a step needs from get_ctis_step, never from earlier messages" to keep the rule for step
  instructions and sources, while allowing the assistant to store from the conversation what it has not stored yet.

### 1.2 Blocking rules (problem 6; decisions in §0)

- Add `severity` to `ctis.thread`: `flagged` | `input_required` (comments: `input_required`). Default for existing rows:
  findings `missing`/`conflict`/`decision` → `input_required`, comments → `input_required`.
- Findings saved by the assistant take `severity`. Rule for the assistant (update `catalog/workflow/findings.md`, `draft.md`,
  `checklist.md`, `source-qc.md`, `fill-word.md`): **Flagged** = non-material, can be filled in later without changing the
  content's structure or direction (names, signatures, dates, contact details, site details, Word fields); **Input
  required** = the answer changes structure, scope or substantive content. Server-made findings for empty Word fields and
  failed images (`store.mjs:476-477`) are `flagged`.
- `loadBoard` counts only open `input_required` threads as `issues`; also return the open `flagged` count per cell for
  display. Flagged items never make a step `action_required`.
- Flagged items stay visible: in the plan cell count, on the deliverable, and in the approval step ("3 flagged items carried
  into the final document"). They do not block approval.
- Ignore and continue (`continue.set`) and `continue_past` keep working as today for Input required and comments.
- `nextText` / `step-context` texts: name flagged items as "to complete later", never as a reason to stop.

### 1.3 Revise and continue (problems 7-8)

- New table `ctis.revision_request` (project, document, step, base version n, requested_by, created_at, status
  `requested` | `done` | `cancelled`, done_version). Op `revision.request` (people, from the view): created when the user
  clicks the button, after pending replies are saved. `version.save` on that deliverable with `base` = the request's n
  marks it done.
- `nextStep` returns an open revision request first (`{deliverable, revise: true}`); `get_ctis_step` without a deliverable
  then returns the revision context. `deliverable.read` returns the open request so the view shows "Revision requested"
  from the server, not from `ctx.sent`.
- Button: **Revise and continue**. Short message: revise this deliverable from my comments and replies, then continue the
  plan; it names project, deliverable, `revise: true` and the workspace_context as today. Revise output in
  `step-context.mjs:98` and `catalog/workflow/revision.md`: after saving, follow the returned next unless the user asked
  for this revision only.
- Remember the reference decision: when the user says to go ahead with an unapproved reference, store it on the project
  (`planning.reference_use: {<document>: 'latest'}` or for all documents of the run). `nextStep` no longer pauses for
  those; it asks again only when the reference's approved version changes or the plan changes the reference.
  Expose as an update of `update_project` (or a small `save_ctis action set_reference_use`).
- On an error during revise: re-read the deliverable; if version n+1 exists, the save went through; otherwise retry with
  the same `request_id`. Never ask the user to click again (add to both hosts' instructions).

### 1.4 See connector failures (problem 9)

- In `ctisHttp`: one server log line per MCP request with tool name, status, duration and whether sign-in failed (401,
  503), never tokens or arguments. Sign-in failures cannot go to the project's activity log (no user); the server log is
  enough.
- Record duration on `request.failed` entries.

## 3. Phase 2: one review list, faster preview, fewer prompts

### 2.1 One Review list (problem 12)

- Replace the step tab + Comments tab with one **Review** panel in every step. Items: checklist results (Checklist),
  Source QC facts that need attention (not located, passage missing, corrected), findings, and comments.
- Labels: **Passed** (checklist `passed`, and `fixed` shown as "Passed · corrected"), **Flagged**, **Input required**,
  **Comment**. Keep `Not applicable` and `Checked in Source QC` as outcomes under a quiet "Other" filter; they are never
  shown as Passed. Source QC verified facts are a count ("42 facts verified") with a filter, not 42 items.
- Filter chips: All (default when something needs attention: Input required and Comments first), Input required,
  Flagged, Passed, Comments; Open / Resolved stays a separate toggle.
- One item = one thread: a stable number, its anchor (section, quote), its reply history. The assistant raises an issue
  once: a checklist item with result `finding` and the finding it raises share one thread (link by `key` `check-<id>`).
- Replying to any item: a checklist item or fact gets its thread on the first reply (`thread.reply` creates it with key
  `check-<id>`, `severity: flagged`, so a reply never blocks). Selecting text to comment works as today.
- Same code in the browser app and both assistant views (`reader.js`, `ctis.css`).

### 2.2 Preview speed (problem 10)

- Measure first: server timing per op (from 1.4) and, in the view, click → document drawn and click → review panel ready,
  first open and reopen, on a 40-document project. Write the numbers in the PR.
- Reads skip the account upsert when the stored email and name are unchanged, and run without taking a write lock.
- Open the reader at once with what the plan already has (name, step, status) and a loading document area.
- `deliverable.read` returns the document and review items first; sources list and version history load when opened.
- In the view, cache `deliverable.read` results by project, deliverable and n, invalidated by the project's `updated_at`
  (returned by `project.read`) and after any write from the view. Prefetch the deliverable a save just opened.

### 2.3 Fewer permission prompts (problem 11)

- Split the view's tool: `ctis_workspace_read` (read-only ops only, server-enforced list, `readOnlyHint: true`,
  `openWorldHint: false`) and `ctis_workspace_request` for changes (keep its current annotations: it can send invitation
  emails). The view picks by op.
- Correct ChatGPT annotations: `ctis_reply`, `ctis_supply_document` and `ctis_record_resource` /
  `ctis_complete_resource` are not destructive (they add records; history kept). `update_project` and `save_plan` stay
  destructive.
- Move `continue_past` out of `ctis_save_version` into its own ChatGPT operation `ctis_continue_past` (destructive), so the
  most frequent save is non-destructive. Claude keeps `save_ctis` with `continue_past` (one write tool).
- Remembered decisions (1.3) remove repeated business questions.
- Check in ChatGPT developer mode which calls still prompt before and after; write the result in the PR. Annotations must
  stay accurate (OpenAI review requirement).

## 4. Phase 3: Word styling (problem 13; decisions in §0)

- One style spec, for example `app/shared/document-style.mjs`: font (Arial), sizes, and colours/backgrounds for title,
  subtitle, section band, headings, table header, note boxes, missing-information highlight. Values taken from the
  workspace document style (`ctis.css` `.paperKicker`, `.paper h2`, `.paper .para h3`, `.visitTable th`, `.noteBox`).
- `scripts/build-default-layout.mjs` reads the spec; rebuild `catalog/styling/default-layout.docx`. Font and sizes unchanged.
- `app/server/word.mjs` block writer: no hard-coded blue or black; table header fill, timeline fill and colours come
  from the template's styles or the spec.
- The Style step's document view (`reader.js` `paper()` when the step type is `style` and the styling is the default
  layout) uses the spec: Arial, the same title box, bands, heading and table colours. Other steps keep the current
  workspace look. National and sponsor templates and authority forms are unchanged.
- Bump the catalog styling item version so documents styled before show as made with the older layout.

## 5. Acceptance tests (add to `tests/`, PGlite as the existing tests)

1. ChatGPT `ctis_record_resource` with `file` given as a string and `text`: the call succeeds, the source has the text,
   `original: 'pending'`, a `request.failed` entry with check `reference`; the hint does not say to ask for an upload.
2. `complete_resource` adds the PDF to that source; its passages are labelled `file`, the extract stays as
   `assistant_extract`; search finds both. Text in 3 parts arrives in order.
3. Recording the same name and version again returns the same resource; the same bytes return `duplicate_of`; another
   version is a new source.
4. An editor's recorded source is attached and visible in `get_ctis_step` sources.
5. A draft with only flagged findings is `done`; `nextStep` moves to the next step; the flagged items are listed on the
   deliverable and at approval. An `input_required` finding or a person's comment stops the automatic next step; Ignore
   and continue still works.
6. Empty Word fields after a Style save are flagged, not blocking.
7. `revision.request` then `get_ctis_step` without a deliverable returns that deliverable with `revise: true`; the save
   marks it done and the result's next is the following step.
8. After the user chooses to go ahead with an unapproved reference once, the next adapted documents do not pause.
9. Replying to a passed checklist item creates a flagged thread with key `check-<id>`; the step stays `done`.
10. `ctis_workspace_read` refuses a write op; ChatGPT tool list annotations match §2.3.
11. Default layout: title, band, heading and table header colours equal the spec; font is still Arial; `word.mjs` output
    contains no `034B8A`, `DCEDFC` or `B8DEFF`.
12. Existing tests pass (`npm test`).

## 6. Release

- Bump the ChatGPT plugin to 0.1.21 and the Claude plugin to 0.1.15 (`plugins/*/plugin.json`, `scripts/package-plugins.py`);
  update `plugins/chatgpt/review/*.json` test cases if tool names or annotations change.
- Update `docs/MCP.md`, `docs/TECHNICAL.md` and `docs/FEATURES.md` for the new ops, severities and review list.
- Manual checks after deploy, in ChatGPT and in Claude: attach a scanned protocol and a text PDF; reply to comments and
  click Revise and continue; open a deliverable (time it); count approval prompts over one planning and one drafting run;
  download a styled document and compare with the Style step view.
