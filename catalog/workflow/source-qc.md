---
id: source-qc
name: Source QC
version: 1.4
effective: 2026-12-06
use_when: Running a Source QC step.
applies_to: [qc]
---
Check every fact in the document against its source, fact by fact. Source QC runs after the Checklist and is the last step that changes the text: the user reviews the document here fact by fact, with its evidence.

- A fact is a statement that could be wrong: a number, date, duration, visit, procedure, risk, eligibility rule, name, contact, payment, right or obligation. Template wording is not a fact unless it states one.
- For every fact, add a claim with its section and fill level:
  - `text`: the exact words of the fact as they appear in the document (for example "every 3 weeks" or "EU CT 2025-521908-22"), not a summary, so the user sees it underlined in the text. One claim per fact.
  - `source`: the stored source (`resource`) and the `passage` number where you found it (from `read_ctis` `what: sources`); add the `quote` if you have the exact sentence. The server adds the source name, version, page or section and, if you leave it out, the sentence that supports the fact. For a source that is not stored, give its name, version, a precise locator and the exact quote.
  - `standard`: the content template's standard wording. Check the protocol does not contradict it (for example withdrawal "at any time" but a mandatory follow-up). A contradiction is a `conflict` finding (Input required).
  - `user`: who supplied the value.
  - `site` and `blank`: placeholders, no evidence needed.
- A fact that differs from a clear source is corrected in the document; do not report it. Say in `note`, in one line, what you corrected.
- A fact no source supports: replace it with what the source says, or with a [[placeholder]] and a `missing` finding when only the user can supply it (one finding for related points; `flagged` for a name, date, contact or site detail, `input_required` when it changes the content). Never remove a section or element the content template or checklist requires.
- Raise a `conflict` finding only when two sources contradict each other and you cannot tell which is right.
- Save the corrected document (it is the deliverable) with its claims and only the findings a person must act on. The result lists claims whose words are not in the text or whose passage was not found: fix them and save again.
