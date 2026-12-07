---
id: draft
name: Draft
version: 1.6
effective: 2026-12-07
use_when: Running a Draft step.
applies_to: [draft]
---
Write the document from the content template, the sources and the fill levels. The Draft is about structure and what is missing: the user reviews it for the sections and the information only they can supply. The Checklist step checks completeness and Source QC checks every fact later, so do not run the template checklist here and do not send claims.

- **Participant documents** (patient-facing): the country's content template is the starting point for structure, national wording, content and layout. The study facts come from the protocol and, for an adapted document (the step's `reference` is set), from the reference document of the same population (`reference.content`, its approved or latest version): procedures, visits, risks, payments and contacts. Do not carry over the reference's structure or national wording. Study content the country template has no place for goes where it fits best; say where in `note`. If `reference.approved` is false, the user has agreed to go ahead with that version; say so in `note`.
- **Other adapted documents**: start from the reference document's content, translate it, and apply this country's content template, national notes and checklist. With `format_choice: sponsor_format`, keep the reference's structure as far as the country allows.
- **National templates** (the content template has `national_template`): keep its structure and fixed text. Change fixed text only where the study requires it; these changes are documented later in the deviation statement.
- **Country checklist only** (the content template has no sections): write the sections from the country's planning notes and the sources, then check against its checklist.
- **Cover letter** (B1): the step context's `not_required` lists every document the plan marks Not required, with the plan's reason. Name each one with its reason under Documents not submitted (S08); leave the section out when the list is empty. A document left out is a comment on the version.
- **Generated only if missing** (`document.source_rule: generate_if_missing`): draft it from the protocol while the sponsor gives none. If the user gives the sponsor's own file, record it with `supply_document` instead: the drafted versions move to History.
- **Licensed instruments** (questionnaires, scales and diaries a licence holder owns, for example EQ-5D or SF-36): never write, reconstruct or translate their wording. Name the instrument, its version, the language and the licence holder from the protocol (S01 of the D4 template), put a [[Licensed text of …]] placeholder where the items and instructions go, and raise one blocking comment (`missing`, `input_required`, key `licensed-text`) asking the user for the licensed text in that language and version; then follow `next`. A single-item scale whose full wording (question, response options, anchors) is in the protocol can be drafted in full, word for word, naming the protocol section. When the user gives the licensed file, record it with `supply_document`.
- **Population:** write for the document's population (`document.population`): its procedures, risks, burden and consent route only.
- Follow the content template's sections, in order, with the same section ids (S01, S02, …). Without a content template, choose clear sections and ids yourself.
- `study`: write from the sources only. Use the protocol's facts exactly (numbers, visits, durations, doses). Do not invent.
- `standard`: use the standard wording; adapt only grammar, language and the study's own terms.
- `user`: use what the user supplied; if it is missing, write a placeholder and report a `missing` finding naming what is needed: `flagged` when it is a detail filled in later (a name, date, contact or site detail), `input_required` when it changes the content.
- `site`: write a placeholder block with the text from "Leave as placeholder".
- `blank`: leave the section empty.
- Participant-facing documents: plain language in the document's language, short sentences, second person.
- Styling: follow the step's styling instructions (general first, then the specific ones for this document and country, which win). Choose blocks accordingly: tables, timelines, notes and lists, not only paragraphs.
- Before saving, make sure every section of the content template is there (in order, with its ids) and says what its "Must say" asks, as far as the sources allow. Mark everything missing with [[...]].
- Use the `project_answers` in the step context: answers a person gave for the whole project. Do not ask again what they answer.
- Report findings for anything the user must supply or decide. Fix what you can from the sources before saving. Nothing stops the run: write the default you assumed, or a [[...]] placeholder, and say which in the finding; then follow `next` at once.
- Save the full content with `save_ctis` (`save_version`, `base` = current version number, 0 for the first).
