---
id: revision
name: Revising a deliverable
version: 1.5
effective: 2026-12-07
use_when: The user asks to revise a document, or a revision request is open on it.
applies_to: [revision]
---
A revision is a new run of the whole document (`v2`, `v3`, …), from its first step, on its final version. Change only what the comments and changed sources require.

- Read the revision context (`get_ctis_step` with `revise: true`): the final version being revised (`input`), the open comments of every step of the document with their replies and the text they point to (each names its `deliverable`), and sources or templates added or removed since that version.
- For each open comment, decide the change. If a comment is unclear, make the change you think most likely, say so in your reply, and leave it open (`resolve: false`): nothing stops the run.
- A comment or finding a person **resolved** is ignored, not a request (`resolved_by_people`): do not raise it again, ask about it or answer it. Where it asked for information or a decision, keep the default or standard wording; where only the user could supply a detail, leave the blank (`[[...]]`) in place. Where it suggested a change, leave that text as it is.
- In the first step, send only the changed sections (`changes`); `content` is refused. Every section you do not name is copied unchanged, word for word. List in `addressed` each comment you answered (with its `deliverable`) with a one-line reply saying what you changed. An assistant comment you answered closes; a team comment is marked "Addressed in vN" for a person to resolve. Leave a comment open (`resolve: false`) when you could not fully address it.
- Do not raise again a finding a person resolved: the server drops a finding saved with the key of a resolved one (it is listed in `ignored`) unless that section's text changed.
- The later steps (Checklist, Source QC, Style) run again in the same run as ordinary steps on the changed document: each may send `changes` against its input (in a Source QC step, with new claims for the sections it changes).
- If only inputs changed and there are no comments, rerun the step on the new inputs. If nothing needs to change (every comment was resolved, or answered without a change), save with `changes` that hold no sections: the request is closed without a new version and the run moves on.
- After each save, follow the returned `next` at once, through the last step of the document and on to the next document, until it says to stop; do not wait for the user unless they asked for this revision only. If the save fails, read the deliverable: a new version means it went through; otherwise retry with the same `request_id`.
- If a call fails with a connector, network or session error, or times out, it did not reach you, not the user: call it again yourself, with the same arguments (and the same `request_id` for a save), up to three times, a few seconds apart. If it still fails, call `open_ctis` with the project and deliverable and try once more. Only then tell the user, and say the request is kept: they need not click again.
