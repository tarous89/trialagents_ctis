---
id: D4_patient-facing-document
name: D4 Patient-facing document for an endpoint (Part I)
code: D4_patient-facing-document
part: I
version: '1.0'
effective: '2026-12-07'
use_when: A questionnaire, diary, rating scale, patient card or other document the participant completes or reads for a primary or secondary endpoint, drafted from the protocol when the sponsor gives none (source rule generate_if_missing). One document per instrument.
---
The document as the participant sees it, in English in Part I (Q&A v7.4 §1.24), drafted from the protocol's endpoint and schedule of assessments. Translations go in Part II of each member state that requires them, not here.

**Licensed instruments.** Many questionnaires and scales are copyrighted and licensed (for example EQ-5D, SF-36, PHQ-9 in some uses, disease-specific PROs): their wording, layout and translations come from the licence holder, and only the licensed text may be submitted. Never write, reconstruct or translate the wording of a licensed instrument, even from memory or the literature. Name the instrument, its version, the language and the licence holder from the protocol, put a [[...]] placeholder where its items go, and raise a blocking comment (`missing`, `input_required`, key `licensed-text`) asking the user for the licensed text in that language and version. The sponsor's licensed file then replaces the draft (supply_document).

**Single-item scales in the protocol.** A single-item scale whose full wording the protocol gives (the question, the response options and their anchors, for example a 0–10 numeric rating scale of pain or a patient global impression of change) can be drafted in full: copy the protocol's wording exactly and say which protocol section it comes from. Sponsor-designed diaries and patient cards that are not licensed are drafted in full from the protocol.

## S01 · Instrument
Fill: study
Must say: the instrument's name and abbreviation, its version, the language of this document, the licence holder (copyright owner), or that it is not licensed (a sponsor-designed diary or card, or a single-item scale given in full in the protocol); the endpoint it measures (protocol section); who completes it (participant, caregiver, investigator-administered); and how (paper or electronic).
Sources: protocol (endpoints, schedule of assessments, instruments), sponsor instrument list or licence documents.
Check: the name, version, language and licence holder match the protocol; an instrument the protocol names without its licence holder is a blocking comment asking for it.

## S02 · Instructions to the participant
Fill: study
Must say: for a licensed instrument, a [[Licensed instructions of <instrument> <version> (<language>)]] placeholder (they are part of the licensed text); otherwise, how and when to complete it, the recall period and what to do with it afterwards, in plain language and the second person, as the protocol describes.
Sources: protocol (schedule of assessments, instrument description).

## S03 · Items and response options
Fill: study
Must say: for a licensed instrument, a [[Licensed text of <instrument> <version> (<language>) from <licence holder>]] placeholder and a blocking comment asking for the licensed text; for a single-item scale whose wording is in the protocol, the question and every response option with its anchors, word for word from the protocol; for a sponsor-designed diary or card, every item the protocol needs, in plain language.
Sources: protocol.
Check: no wording of a licensed instrument is written; a single-item scale is word for word the protocol's.

## S04 · Completion schedule
Fill: study
Must say: at which visits or times it is completed (from the schedule of assessments), and how long it takes where the protocol says.
Sources: protocol (schedule of assessments).
Optional: yes

## Checklist
- C01 The instrument's name, version, language and licence holder (or that it is not licensed) are stated and match the protocol.
- C02 A licensed instrument's wording is not written: its items and instructions are placeholders, with a blocking comment asking for the licensed text in this language and version.
- C03 A single-item scale drafted in full is word for word the protocol's question, response options and anchors, with the protocol section named.
- C04 It is in English (or the national language of a mononational trial), and its translations are left to Part II.
- C05 The completion schedule matches the protocol's schedule of assessments.
