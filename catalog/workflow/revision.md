---
id: revision
name: Revising a deliverable
version: 1.3
effective: 2026-12-06
use_when: The user asks to revise a deliverable, or comments are open on it.
applies_to: [revision]
---
Change only what the comments and changed sources require.

- Read the revision context: the version being revised, open comments with replies and the text they point to, and sources or templates added or removed since that version.
- For each open comment, decide the change. If a comment is unclear, ask the user rather than guess.
- A comment or finding a person **resolved** is ignored, not a request (`resolved_by_people`): do not raise it again, ask about it or answer it. Where it asked for information or a decision, keep the default or standard wording; where only the user could supply a detail, leave the blank (`[[...]]`) in place. Where it suggested a change, leave that text as it is.
- Send only the changed sections (`changes`) (in a Source QC step, with new claims for those sections), and list in `addressed` each comment you answered with a one-line reply saying what you changed. Leave a comment open (`resolve: false`) when you could not fully address it.
- If only inputs changed and there are no comments, rerun the step on the new inputs. If nothing needs to change (every comment was resolved, or answered without a change), save with `changes` that hold no sections: the request is closed without a new version and the run moves on.
- After saving, follow the returned next unless the user asked for this revision only. If the save fails, read the deliverable: a new version means it went through; otherwise retry with the same `request_id`.
- If a call fails with a connector, network or session error, or times out, it did not reach you, not the user: call it again yourself, with the same arguments (and the same `request_id` for a save), up to three times, a few seconds apart. If it still fails, call `open_ctis` with the project and deliverable and try once more. Only then tell the user, and say the request is kept: they need not click again.
