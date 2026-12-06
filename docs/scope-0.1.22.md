# Scope: CTIS 0.1.22 (fixes from testing ChatGPT 0.1.21 and Claude 0.1.15)

Status: built on `claude/ctis-0-1-22-fixes` (ChatGPT 0.1.22 / Claude 0.1.16). Base: `142abee` (ChatGPT 0.1.21 / Claude 0.1.15).

As in 0.1.21, every change applies to the browser app, the Claude plugin and the ChatGPT plugin unless marked otherwise.
Sections are numbered as the reported items.

## 1. Sources · templates under the project name

The plan's facts line reads "2 sources · 1 template", with a dot and space between the two links (`main.js`, `.resfacts`).

## 2. The workspace shows the assistant's changes without a reload

Before, the plan and an open document changed only after a reload or a tool result. Now the view checks a change stamp:

- `workspace.stamp` (a view read, in `viewReads`): the project's latest activity id, or without a project the owner's.
  With `since`, `others` says whether anyone but this client (the same person through the same source) changed the
  plan or a status after it, so the view does not read again for its own changes.
- `project.read` and `project.list` return the `stamp` of what they read, so a change made before the first check is not missed.
- The open view is not told when the assistant saves from the chat, and it cannot hold a connection to the server inside
  Claude or ChatGPT, so it asks. It checks every 4 s while it expects the assistant: for 3 minutes after work is handed
  to it (a message sent to the chat, a tool result, Revise and continue, Ignore and continue, an approval or a plan
  save) or after a change it saw. Otherwise it checks once a minute, once when the page is shown or focused again (at
  most every 3 s), and never while the page is hidden.
- Only changes to the plan or a status count (`others`): replies, comment and reply edits, sources, sharing and billing
  move the stamp but do not redraw (`quietActions` in `store.mjs`).
- On a change it refreshes the plan and, if a document is open, the document (new version: redrawn, with a toast) or
  only its Review list. It does not redraw while someone is typing a comment, editing or saving, nor the Settings page
  or an open dialog.
- Measured on the dev server: an assistant change with no hand-off shows at the next 1-minute check (one request); after
  a hand-off it shows within 4 s; an assistant reply alone reads nothing.
- In Claude and ChatGPT a tool result always reloads the plan (`fresh`), so a save shows at once.

## 3. "The revision request was interrupted by a connector session error"

The comments of a Revise and continue could not be read when the call carried the `workspace_context` of an earlier view
(refused as "another workspace"), when the connection dropped, or when the revision context was too large (about 85 KB
for a consent form, most of it the content template).

- A read with a well-formed context from an earlier view runs and returns the current context with a note. A save with
  one is still refused, and a read without a context or with a guessed one still opens the workspace first.
- The revision context leaves out the content template's text (`text_left_out` says to read it with `read_ctis` if a
  comment needs it) and compacts the styling unless it is a Style step: about 11 KB for the same consent form.

## 4. Comments sidebar

- Back to the earlier design: the reply box opens from the Reply icon (Escape in an empty box, or sending, closes it).
- Edit, Save and Cancel are the same small buttons, right-aligned under the text (`.editbtns`): Cancel, then Save.
  The new comment form uses the same row (Cancel, Comment).

## 5. Space between a source passage and Back to all facts

The fact card's back button has its own row with a top margin and rule (`.factback`).

## 6. Retry automatically when the connector drops

- Server: `retrying` in `mcp/http.mjs` retries sign-in and the store call up to three times (200 ms, 700 ms) on a
  dropped database connection (`transientError`: connection codes and messages); then 503 with `Retry-After: 2`.
  Writes are idempotent by `request_id`, so a retried save never runs twice.
- A store error says to call again with the same arguments and `request_id` and carries `retry: true`.
- Assistant: both hosts' instructions, both `SKILL.md` files, `catalog/workflow/revision.md` and `findings.md` (1.3), and
  the Revise and continue / Ignore and continue messages say: retry a call that fails with a connector, network or session
  error or times out, up to three times, then reopen the workspace and try once more; never ask the user to click again.

## 7. A document's sources and templates in a side panel

The "N sources · N templates" link of an open document opens a side panel (`drawer`) instead of a page over the document.
It shows at once with a loading line and loads the document's resources and the project's list together. The source name
and the Add button have a 12 px gap.

## 8. A resolved comment is ignored

Before, the assistant was not told that a person had resolved a comment, and a finding reported again with the same key
was reopened.

- `thread.resolved_source` records through which client a thread was resolved (`system` when a save superseded it). The
  schema adds the column and fills it once for existing threads.
- `get_ctis_step` lists what people resolved on this document (up to 30) in `resolved_by_people`, with `resolved_rule`:
  do not raise it again or ask about it, keep the default wording, leave details only the user can give blank.
- `version.save` does not reopen a finding a person resolved when its key is reported again; it returns it in `ignored`.
- A requested revision with nothing left to change is saved with empty `changes`: the answers in `addressed` are posted,
  the request closes and no version is made (`unchanged: true`, activity `revision.unchanged`), so later steps are not
  marked as changed.
- The Resolve button's tip says it ignores the item. The instructions, skills and workflow guides say the same.

## 9. Opening the side panel and the document is slow

- A document read already in flight is shared, not repeated; pointing at a plan cell for 120 ms starts loading it.
- Opening a document makes one request (was two); closing it makes none (was one: the plan is not read again).
- Panel and page animations are shorter (0.14 s and 0.12 s).

## 10. Ignore and continue, Revise and continue and Approve return to the plan

Each closes the document and shows the plan, with a toast; inside an assistant the message to the chat is sent as before.

## Tests

- `tests/live-resolved.test.mjs` (new): the change stamp and `others`; a finding a person resolved is ignored and one the
  run superseded comes back; an all-resolved revision closes without a version; `retrying`.
- Updated: `mcp.test.mjs` (a guessed context is still refused), `chatgpt.test.mjs` (a stale read runs, a stale save does
  not), `chatgpt-attachments.test.mjs`, `revise-context.test.mjs` (template text left out), `browser.test.mjs` and
  `claude-widget.test.mjs` (Reply icon; the actions return to the plan; the change check reads nothing for the view's own changes).

Not checked here: the live Claude and ChatGPT hosts (RELEASE.md §3).
