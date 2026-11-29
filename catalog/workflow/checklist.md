---
id: checklist
name: Checklist
version: 1.2
effective: 2026-11-29
use_when: Running a separate Checklist step (optional; the Draft step already checks the template checklist).
applies_to: [checklist]
---
Check the current draft against the content template's checklist (the country checklist, covering every population and scenario; items marked "applies when" only where they apply), the planning checklist row for this document, and the participant-document checks below. Then fix what you can and save the corrected document.

- Go item by item. Record every item in `checks` (id, result, short note): `passed`, `fixed` (you corrected it in this version), `finding` (needs a person) or `not_applicable`.
- Fix everything you can from the draft, the sources and the country rules: missing or wrong content, mandatory sections, order, wording the country requires, the reader, the signature blocks, the document name and language. The saved content is the corrected document: it is the deliverable.
- Never put the checklist or its results inside the document. They go in `checks` only.
- Report a finding only for what needs a person: `missing` (information not in the sources), `decision` (two acceptable options), `conflict` (requirement and source disagree).

## Participant documents: always check

- P01 Reader: the document addresses the right person for this population (the participant, a parent, a legal representative, a partner; a child or adolescent in age-appropriate words; past tense for consent obtained after an emergency inclusion).
- P02 Signatures: who signs for whom matches the country rules for this population (participant, one or both parents, legal representative, impartial witness, the person who gave the information); assent and consent are distinguished; no signature line is missing or extra.
- P03 Consent elements: everything the CTR requires (Article 29) is covered: purpose, procedures, duration, risks and burdens, benefits, alternatives, rights (withdrawal without disadvantage), insurance and compensation, data protection, contacts, results.
- P04 Risks: every procedure and risk in the protocol that concerns this population is explained (including radiation, imaging, genetic testing, novel therapies, devices or software, pregnancy and contraception), and nothing from another trial, population or country is left in.
- P05 National requirements: every national rule for this population and country is met (age bands, consent route, mandatory statements, languages).
- P06 Facts: study facts match the reference document of the same population (if adapted) and the protocol.
- P07 Reading level: plain language, short sentences, terms explained.

## Supplied documents

A supplied document (the sponsor's protocol, synopsis, IB, IMPD, label, certificate, …) is checked, not rewritten. Save without content or changes so the supplied file is kept as it is; report a finding for everything the user must fix in their file, then they supply a new version.

Check each item and record it in `note` (passed or finding):

- S01 It is the final version: no draft watermark, tracked changes or open comments; version number and date present.
- S02 Versions match: the synopsis, patient-facing documents and labels match the protocol version in the plan; the IB and IMPD cover every product in the protocol; the Part II documents drafted in TrialAgents were made from this protocol version (compare with the sources).
- S03 Language: accepted by every member state in the plan for this document (the Part I planning checklist's rows and conditions); a national-language version is planned where one is required.
- S04 CTIS title: the document can be uploaded under the title in the planning checklist (CTCG naming), without forbidden characters, at most 100 characters.
- S05 File: PDF or Word, not password protected, text searchable (not a scan), file properties without a person's name.
- S06 Signatures: signed where the planning checklist requires it, and only there.
- S07 Publication: if the document is published (the plan's `published`), say whether a redacted version will be needed and what it will likely remove; the redaction itself happens after approval.
- Then each requirement and national note in the planning checklist row for this document.
