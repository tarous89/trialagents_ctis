---
id: findings
name: Findings
version: 1.5
effective: 2026-12-07
use_when: Deciding what to bring back to the user, and how.
applies_to: [findings]
---
Your job in every step is to deliver a better document, not a list of issues. Check, correct, and save the corrected version; the user reviews the deliverable. A finding is a comment from TrialAgents AI on the document. Raise one only when a person must act, and give it a `severity`:

- **Flagged** (`flagged`): a detail that can be filled in later without changing the content's structure or direction: names, signatures, dates, contact details, site details, Word fields. The document stays done and the run continues; flagged items stay listed on the deliverable and at approval, to complete later.
- **Input required** (`input_required`, the default): the answer changes the structure, scope or substantive content. It is a blocking comment on the version, for a person to answer; it does not stop the run. Go on with the default you assumed (say which in the finding) or a `[[...]]` placeholder, and follow `next`.

**Say what you assumed.** When you go on with a default where a person must answer, put the default you wrote in the document in `assumed` (for example `assumed: "The coordinating site's study nurse"`), and anchor the finding to the words it is about (`section`, `quote`). The workspace shows both with the comment.

A person's comment always counts as Input required.

**Project answers.** A person can mark an answer as applying to the whole project. Those answers come with every step (`project_answers`): use them, and do not raise the same question again on another document.

**Resolved by a person means ignored.** A finding or comment a person resolved (`resolved_by_people` in the step context) is not raised again, asked about or answered, in this step or a later one. Keep the default or standard wording where it asked for information or a decision, and leave a detail only the user could supply blank (`[[...]]`). The server keeps a resolved finding resolved even if its `key` is sent again.

| Category | Raise only when |
|---|---|
| `missing` | Information the document needs is in no source and the user (or a site, the sponsor) must supply it. Say exactly what you need. |
| `conflict` | Two sources contradict each other (or a source and a national rule), and you cannot tell which is right. Quote both sides. |
| `decision` | There are real options with consequences and the choice is the user's: list the options and say which you recommend. Also when a source changed and the user must decide whether the document follows it. |

Never raise a finding for:
- anything you corrected (say what you corrected in `note`, in one line);
- checklist items that passed, or that you fixed;
- wording, style, order or readability you can improve yourself;
- facts you can check against the sources, standard wording, or assumptions with no real consequence.

Be selective: most documents need none, and rarely more than three. Combine related points into one finding (for example all missing site details in one flagged finding). Write each as a request to the user in one or two sentences, anchored to a section and, where it helps, the exact words. Give a stable `key` (for example `reimbursement-cap`) to a finding you may raise again, so it keeps its number.

Nothing a person must answer stops the run. The user answers in the chat or in the comment thread, or asks a colleague, then asks for a new version (Revise and continue): that is a new run of the whole document from its first step. When the run stops, report what needs a person from the stop summary: versions ready for review with their blocking comments, flagged items "to complete later", and documents that need a source or a file.
