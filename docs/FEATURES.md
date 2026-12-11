# TrialAgents CTIS: features

TrialAgents CTIS helps a regulatory team prepare a CTIS clinical trial application with Claude or ChatGPT. The assistant writes and checks the documents. TrialAgents keeps the plan, records which sources and templates were used, lets people review, and holds the approved files.

This file describes what the product does, in plain English. The technical design is in [TECHNICAL.md](TECHNICAL.md). The clickable prototype is [prototype/TrialAgents-CTIS.html](../prototype/TrialAgents-CTIS.html).

## How it works in one paragraph

You ask Claude or ChatGPT to prepare a submission. The assistant uses the TrialAgents planning checklists to propose a plan: every document the submission needs, per country and language. The plan opens in the workspace straight away; ask for changes in the chat, then tell it to start. The assistant takes each document through the agreed steps (by default Draft, Source QC, Style), one document at a time, top to bottom. Nothing a person must answer stops it: it writes the default it assumed, or leaves a blank, and marks it as a comment for you. Each pass of a document through its steps is one version (v1, v2, …). You review the final document, comment where something is wrong, and approve it. Approved documents can be downloaded together.

## Where things are

The app has the same layout as TrialAgents Pipeline: a dark header, a sidebar on the left and the page on the right.

- **Header:** the TrialAgents CTIS name, a button to show or hide the sidebar, and buttons to open the workspace in Claude or ChatGPT.
- **Sidebar:** Projects, Sources, Templates, Settings, and your account at the bottom.

The workspace keeps itself up to date: what the assistant saves from the chat, and what colleagues change, appears within a few seconds in the plan and in an open document, without reloading. It checks every 4 seconds for a few minutes after you hand work to the assistant or a change comes in, otherwise once a minute and whenever you come back to the page, and never while the page is hidden. Plan and status changes update the view; a reply alone shows the next time the document is opened.

## Projects

A project is one CTIS submission. One project has one document plan. A new submission, such as an amendment, is a new project. You can create it by duplicating an existing one.

The Projects page shows:

- Three summary cards: active projects, final documents approved, and documents needing action.
- Your projects, with countries, how many final documents are approved, how many documents need action, the number of sources, the owner and the last update.
- **Shared with you:** projects other people shared with you, with who shared them and what access you have.

For each project you can:

- **Open it** to see its document plan.
- **Edit its details:** name, study code, sponsor, EU CT number (once CTIS assigns it), member states, and the sources and templates used for the whole project.
- **Duplicate it.** The copy keeps the details, the sources and templates and the document plan (documents and steps). It starts with no deliverables: no drafts, comments, approvals or sharing are copied.

Member states are chosen from a searchable list of all countries in CTIS: the 27 EU countries plus Iceland, Liechtenstein and Norway.

## The document plan

The plan is a table. Each row is a document. Each column is a step. The last column, pinned on the right, is the final document.

- Documents are grouped into **Part I** (shared across countries) and **Part II** per country.
- Under the project name you see the sponsor, the countries as two-letter codes, and links to the project's sources and templates.
- **Filters:** part, country, language.
- **Edit steps:** add, remove, reorder or pause steps for the whole plan. A paused step does not run for any document until you resume it.
- **Download all:** downloads the latest approved version of every final document as one ZIP file.

### What each step shows

Each step cell shows where the document's current run stands:

| Status | Meaning |
|---|---|
| **Not started** | The step has not run in this version yet. Pointing at it says what starts it. |
| **Running** | The assistant is working on this step now. |
| **Done v2** | The step finished in version 2. |
| **Not applicable** | The step is not part of the plan for this document. This is set in the plan, not in a document. |

A document the sponsor supplies has one cell across the steps that says **Must be supplied** (December 2026; it said Not applicable, which read as not needed); its tooltip says the document can’t be generated and must be supplied by the sponsor or a third party, and that you can upload it under Sources or give it to Claude or ChatGPT. No step runs on it. Its final document column says **Not available** until the sponsor's file is there. A source of the project that clearly is that document (by its type, name or file name: a protocol for the protocol, an IB for the IB) fills the row on its own as soon as it is recorded or uploaded, by you under Sources or by the assistant: the column then says **In sources** with the file's name, and nothing has to be asked. A file named as redacted is also recorded as the document's redacted version. **Held outside v1** is only for a file the sponsor keeps outside TrialAgents CTIS. The statuses are labels: clicking one opens nothing; the document's name or the file name opens it. A document decided as not needed shows **Not required** with the reason; the owner or an editor can change it.

Every Part I document follows its source rule from the catalogue, so each is Supplied, Not available (supplied, not there yet), drafted, or Not required with a reason. Documents only the sponsor writes (protocol, IB, SmPC, DSMB charter, manufacturing and quality documents) are never drafted; the cover letter and synopsis always are; the QP declaration and the PIP decision are kept or marked Not required from the protocol. Questionnaires, diaries and scales for an endpoint, the labels and the national versions are **Drafted unless supplied**: when the sponsor's file arrives (given in the chat, or **Use … instead of the draft** on a matching stored source), it replaces the draft, the drafted versions stay in History, and documents adapted from it or compared with it show **Outdated**. The cover letter names every Not required document with its reason. A licensed questionnaire or scale (EQ-5D, SF-36 and the like) is never written out: the draft names it, its version, language and licence holder and asks for the licensed text; a single-item scale whose wording is in the protocol is drafted in full.

The final document column says what a person can do: **Ready for review** (with the number of open and blocking comments), **Revision requested**, **Revision running**, **Approved v1**, **Paused** (yellow) or **Failed**, whose tooltip says where the run stopped and to ask Claude or ChatGPT to resume, **Needs source** (it waits for a document the sponsor has not supplied), **Not available** (a sponsor document not supplied yet), **Draft** (not drafted yet: the file name it will have, nothing to open). **Outdated** shows beside it when a document it was compared with has a newer version (or became the sponsor's file), and **Reference changed** when it was drafted from a reference version that has since been approved. When a revision is asked for on an approved version, the approval stays until the new version is approved.

While the assistant works, a line above the plan says what is running: "Running: #7 Subject information sheet — Source QC (step 2 of 3)". If nothing moved for 10 minutes, the line goes away and the document's final column says **Paused**. There is no Continue button: ask Claude or ChatGPT to resume, and it picks the run up where it stopped.

Clicking a row opens the document's latest version.

## Opening a deliverable

A deliverable opens at once with its name and status; the text follows. If it cannot be read, the window says so and offers **Retry**. A document opened before shows at once, and only what changed since is read again.

A row opens the document's latest version: the output of its last step. Each step's result within a version is a checkpoint (for example **v2·draft**, **v2·source-qc**), read-only and listed under **History**. Every checkpoint has a short code you can quote to the assistant, for example **D04-QC** (document D04, step Source QC). The code is shown next to the document name when it is open.

**At the top:**

- Status, step, language and version.
- A link such as "4 sources · 4 templates" that opens the sources and templates for this document in a side panel.
- **Versions**, **Download** and **Invite**. Versions opens a panel that slides in over the document: every version, newest first, with the date and who made it, **Approved** (with who approved it and when) or **Not approved**, **Open**, and **Restore** for an earlier version (owner or editor; it becomes a new version). An earlier version opened from the panel can also be restored from the bottom bar.
- The actions: **Cancel revision** (while a revision is requested or running; the previous version stays current), **Revise** and **Approve vN**. Once a version is approved, **Download** is the main button at the bottom and **Revise and continue** is secondary.

**In the middle:** the Word file itself, shown in the browser from the same file you download. Page breaks are approximate (the page count says so); download the file to see its pages. Missing details (`[[...]]`) are highlighted. A checkpoint, or a version without a Word file, shows its text.

The document's name and status show as soon as you open it, and the file follows; pointing at a cell in the plan starts loading it, so it usually opens at once; a document you opened before shows at once until the plan changes. Its sources, facts and earlier versions load when you open them.

**On the right, for the final version,** three tabs:

- **Comments**: the comments of every step of this version, the assistant's and your team's. Filters: Open, Team, Assistant, Blocking, Resolved. An assistant comment shows the default it assumed and the text it points at. A comment whose words changed in a newer version says **Earlier wording**; one whose section is gone is **Detached** and listed first. This is the only tab that asks you to act.
- **Checklist**: every checklist item with its result. An item that needs input links to its comment.
- **Source QC**: the totals, then each fact with its source, location, quote and status, with filters. Opening it shows the text of the version with the facts underlined; pointing at one shows its source.

A checkpoint has one **Review** list for its step: checklist results, facts that need a look, findings and comments, labelled **Input required**, **Comment**, **Flagged**, **Passed** or **Other**.

**What the actions do:**

Revise and Approve close the document and return to the plan.

- **Paused** or **Failed**: the tag's tooltip says where the run stopped; ask the assistant to resume.
- **Revise** (on the final version; called Revise and continue before December 2026): asks for a new version, a new run of the whole document from its first step, and then lets the plan carry on. It is available when something is new since the last revision: an answer, a team comment, or a changed source or reference document; the button says how many assistant comments are unanswered. The request is kept in TrialAgents CTIS ("Revision requested"), so the next run in Claude or ChatGPT picks it up first, in this chat or a new one; inside an assistant it also asks the assistant to start. The revision changes only the sections it needs to; everything else stays exactly as it was. An assistant comment it answers closes; a team comment it answers is marked **Addressed in vN** for you to resolve. Comments you add while it runs stay open on the new version.
- **Approve vN** (only on the current final version, only for the owner). Open comments do not prevent it: you confirm first, seeing how many blocking comments are open and how many placeholders are left. The approval stays on that version until you approve a newer one.
- **Download**: a version that is not approved, or still has placeholders, downloads with DRAFT in its file name.

### Comments

- Select any text in the document, including the title and headings, and choose **Comment**.
- Findings from the assistant and comments from people share one numbered list per deliverable (#1, #2 …).
- You can reply (press **Reply** to open the reply box), mention someone with @, resolve and reopen. When mentioning, you can also invite someone new. Edit, Save and Cancel sit at the right under the text.
- **Resolving means ignore it.** The assistant does not raise a comment or finding you resolved again, does not ask about it, keeps the template's default wording and leaves any detail only you can give blank. If every comment of a requested revision was resolved, the revision closes without a new version.
- Open comments are counted on the plan's final column. Each comment is labelled **Critical** (an assistant finding a person must answer), **Minor** (completed later) or **Team** (a person's comment), and the Comments tab filters by these. Neither stops the run.
- An owner or editor can mark an answer to a blocking comment as applying to the whole project: the assistant then uses it for every later document.


### Redacted versions for publication

CTIS publishes some documents in a version for publication. For those, the plan shows a **Redacted** column: once the final document is approved, **Redact** asks the assistant to prepare it.

- **Redacted vN** opens the redacted file in the document view, with **Download** and **Revise** at the top.
- The **Redactions** tab lists each text removed, its category (name, signature, email, …) and where it stood; click one to go there. Only people who can read the full final document see this list; it is never in the downloaded file.
- Comment on the redaction (select text, or write a general comment). **Revise** asks the assistant to redo the redaction with your comments.
- When a newer final version is approved, the redacted version is **Out of date**; the view offers to redact the new version with the same terms.

### History

**History** lists every version of the document (v1, v2, …), each with its checkpoints (v2·draft, v2·checklist, v2·source-qc, v2·style), who made them, through which assistant, and when. Checkpoints open read-only. You can restore an earlier final version: restoring creates a new version, so nothing is lost.

### Sources and templates of a document

The link at the top opens a side panel with two lists:

- **Used in this version:** a fixed record of exactly what was used when this version was made. It never changes.
- **For the next run:** starts from the project's sources and templates. You can add or remove items for this document only. The project is not changed.

## Sources and Templates pages

Every document an assistant uses is recorded here by name, version and date, and linked to the projects that use it. Storing a copy of the file is optional.

- **Sources** are study documents: protocol, amendments, investigator's brochure, manuals and other source documents.
- **Templates** are writing templates, checklists, Word layouts and SOPs. TrialAgents' own default templates and country rules apply automatically and are not listed.

Each record shows its name, type, version and date, the projects that use it, the file (click to download, open the link, or "—" if only the name is recorded), who recorded it and how many deliverables used it.

The version and date are filled in by the assistant from the document when it records it. You can correct them.

A record cannot be removed from a project on these pages. You remove it in the project's details, where the change is logged. Deliverables that already used it keep their record.

## Sharing

Using the app for your own projects is free. Sharing with other people is part of the **Team plan (€49 per month)**. Until then, every Invite button leads to Billing.

- You can share **one deliverable**, **one document** (all its deliverables) or a **whole project**.
- For each item you choose **Can comment** or **Can edit**. Can edit also lets them ask their own assistant for revisions.
- Access starts immediately. There is nothing to accept, so you can mention them right away.
- You invite from a deliverable, from Settings → Team, or while mentioning someone in a comment.
- Settings → Team lists everyone you share with, what they can see, their access, and whether they have opened it. You can change access per item, share more, stop sharing an item or remove them.

### What someone you share with sees

- The project appears under **Shared with you**.
- They see only what is shared: one document's row, or one deliverable, or the whole project.
- They see sources and templates only when the whole project is shared.
- With **Can comment** they can read and comment. With **Can edit** they can also use Revise and the not-required decision, and ask their assistant to resume a run.
- Only the owner can share further and approve final documents.

## Settings

| Tab | What it holds |
|---|---|
| Personal | Your profile, password, and the connection to Claude and ChatGPT. |
| Team | People you share with (owner only). |
| Logs | Everything that happened, filterable by project, person, document and text. |
| Billing | The Team plan (owner only). |
| Notifications | Two emails only (COM-5): a team member who is mentioned in a comment (switch: Mentions, on), and a person given access to a project. Findings, ready for approval and new source versions show in the workspace, not by email. |
| Support | Contact form and links. |

## What the assistant does

- Proposes the plan from the TrialAgents country rules and your answers.
- Runs each document through its steps, document by document, Part I first.
- Records every source and template it uses, by name and version. When a file cannot be read, it keeps the name, version and any text and says the original is pending; you add the file later.
- Never stops for a question: it assumes the default, leaves a blank where only you can answer, and raises a comment. It goes through every step of a document and on to the next until the plan is done, then says what needs you.
- Drafts an adapted document from its reference even before the reference is approved, and says which version it used in a comment.
- Checks every quoted source passage, keeps every verified fact unchanged in Style, and compares the key facts across documents.
- Revises on request, using the comments and the current sources and templates, then continues the plan.

## Steps done by a person (December 2026)

- Every step of the plan says who does it: the assistant (it runs the step) or **a person** (the step needs human intervention, for example a PI signature or a medical review on paper). Edit plan steps asks for it when a step is added (**Done by**, required, no default); only a custom, Team review or Internal guidelines step can be done by a person. Each step shows an **Assistant** or **Person** badge.
- A new step done by a person is added at the end of the steps. It can be moved afterwards.
- The assistant never runs a person's step. Once the document's final version is ready, the step's cell shows **To do**; an owner or editor opens the document and clicks **Mark <step> done** in the bottom bar (clicking the done button again marks it not done). The cell then shows **Done** with who marked it and when. A new version needs it done again.
- A custom step the assistant runs shows the review sidebar it fits: a checklist (its checks, with a label each, join the Checklist tab), Source QC facts (its claims join the Source QC tab) or comments. The plan can set it (`view`); otherwise the assistant chooses.

## Inside Claude and ChatGPT: the sidebar (December 2026)

- The sidebar starts hidden (the menu button left of the logo shows it) and closes again once a button in it is clicked, so the page gets the width next to the chat. The browser app keeps it open.

## December 2026, second testing round

- The document's sidebar keeps its tabs, heading and filters in place; only the list below them scrolls.
- Approving a final document downloads it at once (the approved file, without DRAFT in its name).
- A document shows **Outdated** only because of a document it used: the reference it was adapted from, or a document whose fact sheet its Checklist says it used (`compared` in save_version). A fact sheet that was only offered no longer counts, and the lists recorded before this change are not read as used.
- The redacted version's **Download** is in the bottom bar, right of **Revise**.
- A cell that holds a document (the final document, a redacted version, a deviation statement) opens it wherever it is clicked, its status included; hovering the cell underlines the document's name. A step's status still opens nothing.
- The Source QC tab shows the facts and their filters only: no source counts above them and no preview note.
- Inside Claude and ChatGPT the workspace looks for the assistant's changes every 15 seconds, and every 4 seconds for 3 minutes after the user goes to the chat, so a plan the assistant edits shows without reopening the workspace.


## Public pages (December 2026)

- The public pages are at **ctis.trialagents.com/about**, **/connectors**, **/support**, **/privacy** and **/terms**, the same URL pattern as Outsource (outsource.trialagents.com/about, …). The older addresses (`/ctis-info/<section>`) redirect to them, so links in plugins already installed keep working.
- They have the same structure and styling as the Outsource and Pipeline pages: the same five pages, the same headings on the connector guide and the privacy policy, the publisher line, the email link and the links to the other pages.
- The content is current: the default steps include Checklist, the assistant does not stop for questions, steps can be done by a person, commenters and editors, the two emails people receive, ChatGPT from Plugins or a custom MCP server, and the Claude Code install commands.
- Both plugin manifests, the Claude plugin README, the OAuth resource metadata and the app's links to the connector guide use the short URLs (Claude plugin 0.1.26, ChatGPT plugin 0.1.31; Claude 0.1.27 from round 10).

## ChatGPT submission fixes and plan buttons (December 2026, round 9)

- The ChatGPT plugin's `mcp.json` names the OAuth endpoints (`authorizationUrl`, `tokenUrl`, `registrationUrl` on intel.trialagents.com) next to dynamic client registration, as OpenAI requires.
- The listing and the About page say plainly that when you share a study-level file, the assistant can save it and its extracted text in the project; you can also upload in the app, and people control final approval, sharing and billing.
- The eight review cases need no upload, seeded project or reset: each positive case gives a short fictional protocol synopsis in the prompt and creates its own new project (RX-201 to RX-205), so a reviewer can run them again with the same result.
- `scripts/package-plugins.py --demo-recording-url <url>` adds the reviewer walkthrough to the ZIP; without it the dashboard's saved value is kept.
- The plan header's **Edit steps** and **Download all** keep their labels on one line; the summary beside them wraps instead.
- ChatGPT plugin 0.1.32 (the Claude plugin is unchanged at 0.1.26).

## Round 11 (December 2026)

- Inside Claude and ChatGPT, the workspace opens a document only when all its steps are done (its final version). While the assistant is still working through a document's steps, the plan stays on screen and shows the progress; a document you opened yourself stays open. In the save result, `final_ready` says whether the save finished the run.
- The ChatGPT plugin carries the reviewer walkthrough (`review.demo_recording_url`): ChatGPT plugin 0.1.33.

## Round 12 (December 2026): ChatGPT sign-in

- With the OAuth URLs named in the plugin, ChatGPT leaves out the `resource` parameter, and the shared sign-in refused the request ("Invalid authorization request"). As for Outsource, the ChatGPT plugin now names CTIS's own endpoints, `/oauth/ctis/authorize` and `/oauth/ctis/token`, which add the CTIS ChatGPT resource when it is missing and then run the shared sign-in unchanged. ChatGPT plugin 0.1.34.

## Round 13 (December 2026): tool annotations (OpenAI scan)

- `get_ctis_step` only reads. Marking the run Running and resuming a Failed run moved to a new save, `start_run` (ChatGPT `ctis_start_run`): the assistant calls it once when the user says to start, continue or resume (`resume: true`), then reads each step with `get_ctis_step`.
- Recording a source adds only: a source already recorded (same name and version, or the same file) gets a file or text it still lacks, and nothing it has is replaced; the result lists what was left `unchanged`. Replacing a source's file or text is `complete_resource`, which ChatGPT now marks as destructive (it asks before it runs).
- ChatGPT plugin 0.1.35, Claude plugin 0.1.28 (skill wording).

## Round 14 (December 2026): no purchase flow in ChatGPT (OpenAI review 5.1-5.2)

- Inside ChatGPT, Settings → Billing shows no plan offer, price or checkout. It says that plans and billing are managed in the TrialAgents account, with one button, Open Billing in TrialAgents, which opens `ctis.trialagents.com/?tab=settings&section=Billing`. The browser app and Claude are unchanged.
- The server refuses `billing.checkout` and `billing.portal` from the ChatGPT workspace (403), and the ChatGPT view no longer lists the Stripe domains among its redirect domains.
- Inside ChatGPT, Invite on a deliverable opens Settings → Team in the TrialAgents app in a new tab, as Manage team in TrialAgents does, and the view shows no dialog or message.
- The ChatGPT skill says that plans and billing are managed in the TrialAgents account, not in ChatGPT. ChatGPT plugin 0.1.36.
