---
id: checklist
name: Checklist
version: 1.7
effective: 2026-12-07
use_when: Running a Checklist step (after Draft, before Source QC).
applies_to: [checklist]
---
Check the draft (the step's `input`, the version before this one in the same run) against the content template's checklist (the country checklist, covering every population and scenario; items marked "applies when" only where they apply), the planning checklist row for this document, and the participant-document checks below. Then fix what you can and save the corrected document.

- Go item by item and fix everything you can from the draft, the sources and the country rules: missing or wrong content, mandatory sections, order, wording the country requires, the reader, the signature blocks, the document name and language. Save the sections you changed as `changes` (section id → new content); the server builds the version from the input. Send full `content` only when you rewrote most of it.
- **Consistency across documents.** The step context carries the fact sheets of the project's other finished documents (`fact_sheets`: names, dates, visit schedule, contacts, compensation, insurance), not their text. Where this document says something different, use the right value if the sources settle it; otherwise raise a `conflict` comment naming both documents.
- Record a result for every item in `checks`: the content template's items (C01, C1.01, …; items marked "applies when" are `not_applicable` where the condition is false), then the participant-document (P01–P07) or supplied-document (S01–S07) items below. The user sees this list as the step's checklist. Results: `passed`, `fixed` (say what in `note`), `finding` (a person must act; raise the finding too, with key `check-<id>` such as `check-C04` so the item and its finding are one thread in the review list; `flagged` when it is a detail filled in later, `input_required` when it changes the content), `not_applicable`, or `source_qc`.
- Items that compare facts with the protocol or another source ("match the protocol", "as in the IB", "the same as the approved letter", numbers, dates, visits, samples, doses) are `source_qc`: Source QC checks every fact next. Check here only that the content they need is there.
- Give `section` where an item is met or failed, so the user can jump to it. Never put the checklist into the document. Say in `note`, in one line, what you corrected.
- Raise a finding only where a person must act (see the findings guide): information no source has, sources that contradict each other, or a decision that is the user's.

## Participant documents: always check

- P01 Reader: the document addresses the right person for this population (the participant, a parent, a legal representative, a partner; a child or adolescent in age-appropriate words; past tense for consent obtained after an emergency inclusion).
- P02 Signatures: who signs for whom matches the country rules for this population (participant, one or both parents, legal representative, impartial witness, the person who gave the information); assent and consent are distinguished; no signature line is missing or extra.
- P03 Consent elements: everything the CTR requires (Article 29) is covered: purpose, procedures, duration, risks and burdens, benefits, alternatives, rights (withdrawal without disadvantage), insurance and compensation, data protection, contacts, results.
- P04 Risks: every procedure and risk in the protocol that concerns this population is explained (including radiation, imaging, genetic testing, novel therapies, devices or software, pregnancy and contraception), and nothing from another trial, population or country is left in.
- P05 National requirements: every national rule for this population and country is met (age bands, consent route, mandatory statements, languages).
- P06 Facts: study facts match the reference document of the same population (if adapted) and the protocol.
- P07 Reading level: plain language, short sentences, terms explained.

## Supplied documents

No step runs on a supplied document (the sponsor's protocol, IB, IMPD, certificate, …): the file is recorded as it is and the owner approves it. The S01–S07 items below are for a person reviewing such a file; do not run a Checklist step on it.

Check each item. Raise a finding only for what the user must fix in their file or decide; say in `note`, in one line, that the checks passed:

- S01 It is the final version: no draft watermark, tracked changes or open comments; version number and date present.
- S02 Versions match: the synopsis, patient-facing documents and labels match the protocol version in the plan; the IB and IMPD cover every product in the protocol; the Part II documents drafted in TrialAgents were made from this protocol version (compare with the sources).
- S03 Language: accepted by every member state in the plan for this document (the Part I planning checklist's rows and conditions); a national-language version is planned where one is required.
- S04 CTIS title: the document can be uploaded under the title in the planning checklist (CTCG naming), without forbidden characters, at most 100 characters.
- S05 File: PDF or Word, not password protected, text searchable (not a scan), file properties without a person's name.
- S06 Signatures: signed where the planning checklist requires it, and only there.
- S07 Publication: if the document is published (the plan's `published`), say whether a redacted version will be needed and what it will likely remove; the redaction itself happens after approval.
- Then each requirement and national note in the planning checklist row for this document.
