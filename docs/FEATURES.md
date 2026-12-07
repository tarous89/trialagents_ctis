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

A document supplied by the sponsor has one cell across the steps: **To be supplied**, **Supplied v1** with the file's name, or **Held outside v1**. No step runs on it. A document decided as not needed shows **Not required** with the reason; the owner or an editor can change it.

The final document column says what a person can do: **Ready for review** (with the number of open and blocking comments), **Revision requested**, **Revision running**, **Approved v1**, **Paused** or **Failed** (with **Continue**), **Needs source** (it waits for a document the sponsor has not supplied), **To be supplied**, **Not started**. **Outdated** shows beside it when a document it was compared with has a newer version, and **Reference changed** when it was drafted from a reference version that has since been approved. When a revision is asked for on an approved version, the approval stays until the new version is approved.

While the assistant works, a line above the plan says what is running: "Running: #7 Subject information sheet — Source QC (step 2 of 3)". If nothing moved for 10 minutes it says **Paused**, and **Continue** asks the assistant to pick it up.

Clicking a row opens the document's latest version.

## Opening a deliverable

A deliverable opens at once with its name and status; the text follows. If it cannot be read, the window says so and offers **Retry**. A document opened before shows at once, and only what changed since is read again.

A row opens the document's latest version: the output of its last step. Each step's result within a version is a checkpoint (for example **v2·draft**, **v2·source-qc**), read-only and listed under **History**. Every checkpoint has a short code you can quote to the assistant, for example **D04-QC** (document D04, step Source QC). The code is shown next to the document name when it is open.

**At the top:**

- Status, step, language and version.
- A link such as "4 sources · 4 templates" that opens the sources and templates for this document in a side panel.
- **Download**, **History**, and **Invite**.

**In the middle:** the full document on the left and the Review list on the right. In Source QC, pointing at a sentence shows the source passage it relies on. In the Style step, a document made with the TrialAgents layout is shown in the Word file's font and colours, so you see what you will download.

The document's name and status show as soon as you open it, and the text follows; pointing at a cell in the plan starts loading it, so it usually opens at once; a document you opened before shows at once until the plan changes. Its sources load when you open them.

**The Review list** holds everything to look at in one place: checklist results, facts from Source QC that need a look, the assistant's findings and people's comments. Each item is labelled **Input required** (a blocking comment for a person; the run goes on), **Comment**, **Flagged** (to complete later; never stops the run), **Passed** or **Other** (not applicable, checked in Source QC). Filters show one kind at a time. You can reply to any item, including a passed checklist item or a fact; that opens a flagged thread, so it never stops the document.

**At the bottom:**

Each action below closes the document and returns to the plan.

- **Continue** (when the run is Paused or Failed): asks the assistant to pick the run up where it stopped.
- **Revise and continue** (on the final version): asks for a new version, a new run of the whole document from its first step, and then lets the plan carry on. The request is kept in TrialAgents CTIS ("Revision requested"), so the next run in Claude or ChatGPT picks it up first, in this chat or a new one; inside an assistant it also asks the assistant to start. The revision uses your open comments, any changes to the document's sources and templates, and the version being revised. Without comments or changes, the assistant asks what you want changed.
- **Approve final document** (only on the final version, only for the owner). Open comments do not prevent it. Items still flagged are carried into the final document and listed when you approve.

### Comments

- Select any text, including the title and headings, and choose **Comment**.
- Findings from the assistant and comments from people share one numbered list per deliverable (#1, #2 …).
- You can reply (press the Reply icon to open the reply box), mention someone with @, resolve and reopen. When mentioning, you can also invite someone new. Edit, Save and Cancel sit at the right under the text.
- **Resolving means ignore it.** The assistant does not raise a comment or finding you resolved again, does not ask about it, keeps the template's default wording and leaves any detail only you can give blank. If every comment of a requested revision was resolved, the revision closes without a new version.
- Open comments are counted on the plan's final column. The assistant's findings are either Input required (blocking, for a person to answer) or Flagged (completed later). Neither stops the run.
- An owner or editor can mark an answer to a blocking comment as applying to the whole project: the assistant then uses it for every later document.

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
- With **Can comment** they can read and comment. With **Can edit** they can also use Revise, Continue and the not-required decision.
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
