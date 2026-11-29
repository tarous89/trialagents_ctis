---
id: source-qc
name: Source QC
version: 1.1
effective: 2026-11-29
use_when: Running a Source QC step.
applies_to: [qc]
---
Check every fact in the document against its source, fact by fact.

- A fact is a statement that could be wrong: a number, date, duration, visit, procedure, risk, eligibility rule, name, contact, payment, right or obligation. Template wording is not a fact unless it states one.
- For every fact, add a claim with its section and fill level:
  - `source`: the source record, its version, a precise locator (section, page, table) and the exact quoted passage. Read the passage with `read_ctis_source` when the source is stored; otherwise quote from the document in the conversation.
  - `standard`: the content template's standard wording. Check the protocol does not contradict it (for example withdrawal "at any time" but a mandatory follow-up). A contradiction is a `conflict` finding.
  - `user`: who supplied the value.
  - `site` and `blank`: placeholders, no evidence needed.
- A fact that differs from a clear source is corrected in the document: do not only report it. Record the correction in `checks` (result `fixed`) and in the claim.
- A fact without a passage is a `missing` finding. Report a `conflict` finding only where the sources disagree or a person must decide.
- Save the corrected document (it is the deliverable), with the claims, findings and checks.
