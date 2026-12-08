---
id: planning
name: Planning a submission
version: 1.8
effective: 2026-12-08
use_when: Before saving or changing a project's document plan.
applies_to: [planning]
---
Goal: one plan that lists every document the submission needs, per part, country, language and population, the steps each goes through, and the order in which the packages are prepared.

Follow the competent authorities' and ethics bodies' own guidance exactly, as given in each country's planning checklist (for example AKEK, BfArM and PEI for Germany). Where two sources disagree, the newer official guidance wins; say so in the plan summary.

## 0. Draft first, then ask

Always save a rough plan before asking anything. Never open with questions: the user refines a plan they can see in the workspace.

1. Take what the user and their documents give you; for everything else assume the defaults below and mark each as an assumption.
2. Save the draft plan (section 4), so it shows in the workspace.
3. Then, in the chat, summarise it in a few lines. Ask only for what the plan needs and you do not have: the protocol (or at least its synopsis) and the countries where the trial will be submitted, at most these two questions. List your other assumptions in a line or two for the user to correct. Never ask for documents the sponsor supplies (IB, IMPD, labels, certificates, a reference participant information): mention once that the user may share them, optionally, for review or as a starting point.
4. Save again with the answers. Repeat until the user says to start.

Defaults when not given: submission type initial application; the member states the user named (if none, a plan of Part I only, and ask for the countries); each country's main official language; one population, "All study participants", unless the protocol clearly shows more (section 2); Part I in the plan; the first country named as the reference package, in its main language; `country_format`; steps Draft, Checklist, Source QC, Style. For a new project without a study code, use the protocol's code, or the provisional code `TRIAL-1` with the name "Trial 1"; as soon as the protocol gives the study code and title, update the project with them. Document filenames do not contain the study code, so nothing else changes when it does.

## 1. Establish the facts

Read the protocol (and any synopsis, IB, previous submission or sponsor documents the user gives you). What you cannot find (submission type, member states and languages, sponsor, study code) is assumed as in section 0 and asked after the draft is saved. Propose an answer for each of these planning choices, save it with the draft, and ask the user to confirm them afterwards:

- **Part I:** include it in the plan, completed outside TrialAgents (record its documents as sources), or left for later. Part I never blocks Part II. In the plan, Part I is mostly a readiness check of the sponsor's documents (see section 5).
- **Starting material:** what already exists (protocol only, or sponsor documents such as an existing participant information). Record existing documents as sources; they are the starting point of a Draft.
- **Format** (only when the sponsor brings its own documents): for participant documents the country template always gives the structure, national wording and layout, and the sponsor's documents give the facts. For other documents: keep the sponsor's structure across countries as far as each country allows (`sponsor_format`), or use their content with the TrialAgents country format (`country_format`).
- **Reference package:** which country and language to complete first (see section 3).

## 2. Populations

Decide the populations before listing participant documents. Populations belong to the study and are saved once with the plan.

- A population is a group of **enrolled** participants who need materially different participant information because of differences in age or consent framework, study stage or part, participant type, mandatory procedures, treatment pathway, visit schedule, risk or expected benefit, safety monitoring, or burden.
- Populations are mutually exclusive within one consent stage: every participant belongs to exactly one. If criteria overlap, define combined populations.
- Protocol stages or parts are separate populations when participants enter them separately and the stages differ in purpose, randomisation, dose certainty, treatment pathway, mandatory procedures, monitoring, risk, burden or the information needed to consent (for example single-dose and multiple-dose adults, or the two stages of a phase 1/2 trial).
- An optional extension, crossover, retreatment, rollover or continued-access phase is a separate population only when participants make a new consent decision before entering it.
- These never create a population on their own: treatment arms, active versus placebo or comparator, randomised dose levels, investigator-selected options, cohort numbers or arm labels, biomarker or statistical subgroups, assignments within the same stage and consent pathway, optional samples, biopsies or genetic testing, optional pregnancy data, optional future research, partner information.
- Parents, guardians, legal representatives, partners and caregivers are not populations unless the protocol enrols them. Using a legal representative for an adult does not by itself create a population. Age groups among minors are not separate populations unless their procedures differ; age-adapted documents come from the country's templates.
- One homogeneous group is one population ("All study participants", or the protocol's term).
- For each population keep a short id (`single-dose-adults`), a label in the protocol's terms, a one-sentence description that tells it apart from the others, and the reason it needs its own documents.

Then, per country, give each population every participant template that applies (the country checklist's L1 variants and national notes, with the country's age bands and representative rules): a population can need several documents (for minors: the parents' document, the age-adapted documents, the adult document for re-consent at adulthood), and a template can serve several populations, each getting its own document. Templates that do not depend on the population (for example a pregnant partner or secondary-use document) may be one shared document when nothing in it would differ; agree that with the user. Every inclusion pathway in the protocol must end up with a document set.

## 3. Recommended order: the reference package

Recommend this order; plan another if the user prefers:

1. Part I, if it is in the plan.
2. The **reference package**: one country-language package completed in full, through every step, and approved by the owner. Choose the country the sponsor knows best, the language the team reviews most easily, or the country with the strictest rules.
3. The other packages, each document `based_on` its counterpart in the reference package of the **same population** (the server refuses a reference of another population): translate it, add the country's national requirements, remove what does not apply, and check it against the country's checklist. Countries may need more or fewer documents, extra details or several languages; documents with no counterpart are drafted from the sources and have no `based_on`.

The alternative, when the user wants it: draft every country from the sources in parallel (no reference package, no `based_on`).

Nothing waits for approval. When the next document is adapted from a reference document that is not approved yet, the run goes ahead with the reference's current version, and the server adds a non-blocking comment to the new version naming the reference version used; a later approval of a different version marks the adapted document "Reference changed". When the user has said to go ahead with unapproved references, record it with `set_reference_use` (for that document, or for every adapted document): the comment is then left out.

## 4. Building and saving the plan

1. Read the planning checklists for Part I and each member state, and the naming instructions, with `read_ctis` (`what: planning`). Apply rows whose `submission_types` match. A conditional row applies when its condition is true for this study; say which conditions you assumed. If a country has no planning checklist, plan from your knowledge of CTIS and national practice and say so.
2. One document per row, per variant and per `per` value: `trial` once, `population` once per population (with its `population` id), `site` once as a site template unless the user wants one per site. **Languages:** one document per required language, for each population: for example Belgium's participant documents in French and Dutch (and German for the German-speaking region) depending on the sites' language regions, Finland's in Finnish and Swedish where Swedish-speaking participants are recruited. The save result lists languages the country checklists name that the plan has no document in: add them or tell the user why they are not needed.
3. Name every document by the naming instructions (and the country's naming rule): its regulatory `code`, `variant` (the template variant, for example `adults`, `minors-12-17`), name and filename; add the population to the name and filename when a country has more than one population for the same template. Plan rows are numbered D01, D02, … in plan order: Part I, then the reference package, then the other countries.
4. The `code` and `variant` select the content template and styling, so use the codes from the planning checklist.
5. Steps: Draft, Checklist, Source QC, Style, in this order, unless the user asks otherwise. Each has one job the user reviews: Draft the structure and what is missing; Checklist completeness against the country checklist (it adds what is required, so it runs before Source QC); Source QC every fact against its source (the last step that changes the text, so its evidence describes the final wording); Style the final Word package. Add Team review or Internal guidelines only when the user wants them. Mark a step not applicable where it makes no sense.
6. **Supplied documents** (`supplied: true`): only documents written by someone else that TrialAgents cannot draft: in Part I, the documents whose source rule is `supplied` or `check_applicability` (step 7), and, in Part II, certificates and statements from third parties (insurance certificate, GCP training certificates, fee or finance statements the sponsor issues). Never mark as supplied a document with a template the assistant can fill: recruitment arrangements (K1), CVs (M1), declarations of interests (M2), site suitability (N1) and similar forms are drafted from their templates, with the parts the PI or site must complete left empty; the plan shows who must fill in or sign them (from the country checklist) in the Submission notes column. No step runs on a supplied document: its row shows one cell, "To be supplied" until the file is recorded, then "Supplied" with the file's name and version (or "Held outside" when the sponsor keeps it). The owner approves the supplied file itself. A generated document `based_on` a supplied document that is still to be supplied does not start: it shows "Needs source".
7. **Part I source rules.** Every Part I row of the planning checklist has a `source_rule`, and every Part I document of the plan is Supplied, To be supplied, drafted, or Not required with a reason. Plan each by its rule (the plan stores it as `source_rule` next to `supplied`; leave it out and the server takes it from the checklist):
   - `supplied`: only the sponsor provides it (protocol, IB, SmPC, DSMB charter, every manufacturing, CMC, preclinical and toxicology document). `supplied: true`; never drafted. When the study does not need it, also `not_required` with the reason.
   - `generate`: always drafted from the sources (the cover letter, the protocol synopsis). `supplied: false`; the server refuses `supplied: true`.
   - `generate_if_missing`: drafted from the protocol when the sponsor gives none (endpoint questionnaires, diaries and scales (D4), the IMP and auxiliary labels (J1, J2), the Greek protocol, national synopses). Plan it as drafted unless the user says the sponsor provides it. A file the sponsor gives later replaces the draft: record it with `supply_document`; the drafted versions move to History and documents adapted from it or compared with it show Outdated. A licensed instrument (EQ-5D, SF-36 and the like) is never drafted: its Draft names it and asks for the licensed text.
   - `check_applicability`: decide from the protocol whether it is needed (the QP declaration on GMP, the PIP decision). `supplied: true`; when it is not needed, also `not_required` with the reason from the protocol (for example "manufactured in the Union, protocol section 6.1"). Say which you decided in the summary.
   Every Not required reason is also written into the cover letter by its Draft. National-language versions of drafted documents are drafted too, each `based_on` the English document.
8. **Part I from the protocol.** List the Part I rows that apply to this study from the protocol or synopsis: an IB or an SmPC per product, an IMPD per product (simplified where allowed), GMP documents by where the product is made, an AxMPD for auxiliary products, scientific advice and PIP documents if any, the labels, a DSMB charter if there is a committee, and a D4 document for each questionnaire, diary or scale used for a primary or secondary endpoint. Add the national-language versions the member states in the plan require (the Part I checklist lists them per member state). Say which rows you assumed.
9. **Redacted documents:** the documents CTIS publishes (protocol, synopsis, endpoint patient-facing documents, SmPC, recruitment and subject information documents) get a "Redacted documents" entry automatically, made after their final version is approved. Set `redact: false` for one that will not be published, or `redact: true` for another document the user wants redacted.
10. Save with `save_ctis` (`save_plan`): the documents (with `population`, `based_on`, `supplied`, `not_required`, `source_rule` and `redact` where they apply) and `planning` (`populations`, `part1_scope`, `reference_package`, `format_choice`). The plan opens in the workspace. Summarise it in a few lines: populations, documents per part and country, the order, assumptions, and anything the catalog did not cover; then ask the open questions (section 0). Save again with the answers. Do not start drafting documents until the user says to start.
