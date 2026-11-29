---
id: source-qc
name: Source QC
version: 1.2
effective: 2026-11-29
use_when: Running a Source QC step.
applies_to: [qc]
---
Check every fact in the document against its source, fact by fact.

- A fact is a statement that could be wrong: a number, date, duration, visit, procedure, risk, eligibility rule, name, contact, payment, right or obligation. Template wording is not a fact unless it states one.
- For every fact, add a claim with its section and fill level:
  - `source`: the source record, its version, a precise locator (section, page, table) and the exact quoted passage. Read the passage with `read_ctis` (`what: sources`) when the source is stored; otherwise quote from the document in the conversation.
  - `standard`: the content template's standard wording. Check the protocol does not contradict it (for example withdrawal "at any time" but a mandatory follow-up). A contradiction is a `conflict` finding.
  - `user`: who supplied the value.
  - `site` and `blank`: placeholders, no evidence needed.
- A fact that differs from a clear source is corrected in the document; do not report it. Say in `note`, in one line, what you corrected.
- A fact no source supports: remove it or replace it with what the source says. Raise a `missing` finding only when the document needs the information and only the user can supply it (one finding for related points).
- Raise a `conflict` finding only when two sources contradict each other and you cannot tell which is right.
- Save the corrected document (it is the deliverable) with its claims (the evidence shown on each section) and only the findings a person must act on.
