---
id: B1_cover-letter
name: B1 Cover letter (Part I)
code: B1_cover-letter
part: I
version: '1.1'
effective: '2026-12-07'
use_when: The cover letter of an initial application or a substantial modification, in English or (variant = member state) in a national language. Always drafted (source rule generate) from the protocol, the application details and the other Part I documents.
---
A letter from the sponsor to the member states concerned (CTR Annex I, section B). It does not repeat the application form: it gives the identifiers, draws attention to the trial's specific features and says where the key information is in the dossier. One to two pages. A national-language version (variant = member state code) is a faithful translation of the approved English letter (based_on), with the same content.

## S01 · Letterhead and addressee
Fill: user
Must say: the sponsor's name and address, the date, and the addressee: the member states concerned (or the reporting member state and the member states concerned).
Leave as placeholder: [Sponsor letterhead]

## S02 · Subject line
Fill: study
Must say: initial application (or substantial modification and its number) for the trial, with the EU CT number, the full title, the sponsor's protocol code and version.
Sources: protocol title page, application details.
Check: the EU CT number and protocol version match the application and the D1 protocol submitted.

## S03 · Purpose of the submission
Fill: study
Must say: what is submitted (Part I and Part II, or Part I only), the member states concerned, and the proposed reporting member state if the sponsor has one. For a substantial modification: what changes, why, and which parts and documents are affected.

## S04 · Specific features of the trial
Fill: study
Must say: each of these that applies, and say none applies where none does: participants unable to give informed consent, minors, pregnant or breastfeeding women; first administration of a new active substance to humans; a low-intervention clinical trial (with the justification); scientific advice from the Agency, a member state or a third country on this trial or product; a paediatric investigation plan (with the Agency decision number); narcotic, psychotropic or radiopharmaceutical products; products that contain or consist of genetically modified organisms; orphan designation; a co-sponsorship; anything else the assessors should notice first (for example a complex or adaptive design, or an emergency setting).
Sources: protocol (population, design), IB or SmPC, scientific advice and PIP documents.
Check: every statement matches the protocol and the application form; nothing is claimed that the dossier does not support.

## S05 · Investigational and auxiliary medicinal products
Fill: study
Must say: a list of every investigational and auxiliary medicinal product with its regulatory status (authorised in the EU or not, used within or outside its authorisation) and whether an IB or SmPC is the reference document.
Sources: IMPD, IB or SmPC, protocol.

## S06 · Where to find key information
Fill: study
Must say: where the reference safety information is (document and section, for example the IB section and version), and where any other information the assessors need first is located in the dossier.
Sources: IB or SmPC, protocol.
Check: the reference safety information location matches the IB or SmPC version submitted.

## S08 · Documents not submitted
Fill: study
Optional: yes
Must say: each document the plan marks Not required (not_required in the step context), one line each with its name, its CTIS section or code and the plan's reason, for example "D3 Data safety monitoring committee charter: not submitted, because the trial has no data safety monitoring committee (protocol section 9.4)." Keep the plan's reason; do not add documents the plan does not mark. Leave the section out when the plan marks none.
Sources: the plan (not_required in the step context), protocol.
Check: every document the plan marks Not required is named with its reason, and no other.

## S07 · Contact and signature
Fill: user
Must say: the sponsor's contact person for this application (name, function, email, phone) and the signature.
Leave as placeholder: [Signature]

## Checklist
- C01 EU CT number, full title, protocol code and version are given and match the application and the protocol.
- C02 Every specific feature in S04 that applies is stated, and none is stated that does not apply.
- C03 Every IMP and AxMP is listed with its regulatory status.
- C04 The location of the reference safety information is given.
- C05 It does not repeat the application form beyond the items above, and fits on one or two pages.
- C06 A national-language version says the same as the approved English letter.
- C07 Every document the plan marks Not required is named under Documents not submitted (S08) with the plan's reason.
