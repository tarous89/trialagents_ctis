# TrialAgents CTIS for Claude

Prepare CTIS clinical trial applications with Claude. TrialAgents CTIS keeps each submission as a project: the documents for Part I and each country's Part II, the steps each one goes through, every version with its sources, and your team's comments and approvals. This plugin lets Claude plan and run that work with you.

## What you can do

- **Plan a submission.** "Prepare a CTIS initial application for our study in Germany and Spain." Claude saves a first plan at once in the workspace, from the TrialAgents planning checklists for Part I and each country's Part II, with every document named by its regulatory code. It then asks only for what it still needs: the protocol (or at least its synopsis) and the countries. Sponsor documents (IB, IMPD, labels, an existing participant information) are optional: share them if you want them reviewed or used as a starting point. Part I documents follow their source rule: the sponsor supplies them (their steps show Not applicable, and the final column shows **In sources** with the file as soon as you add it under Sources or share it with Claude), Claude always drafts them (the cover letter, the synopsis), Claude drafts them only until the sponsor's file arrives, or Claude checks whether they apply.
- **Run the documents.** "Start." Claude drafts each document from the TrialAgents content templates and your sources, runs its checklist, checks every fact against its source passage, and fills the Word template. Nothing stops the run: where a person must decide, Claude writes the standard default or a `[[...]]` placeholder, leaves a comment, and goes on to the next document.
- **Review one final version per document.** Each document has one final version (v1, v2, …), shown as the Word file in the workspace with its comments, checklist and Source QC beside it. Earlier versions are in the version list, and an owner or editor can restore one as a new version. Comments are labelled Critical, Minor or Team.
- **Revise or approve.** Reply to the comments, then click **Revise and continue** at the bottom of the document: Claude makes the next version from your comments and changed sources, and changes only the sections that need it. When the version is right, the owner clicks **Approve**.
- **Supplied files.** Upload the sponsor's final file on the document, or give it to Claude. A sponsor file for a document Claude drafted only because it was missing (a questionnaire, a label) replaces the drafts, which stay in History.
- **Redact for publication.** From an approved final version, click Redact: Claude lists what to redact by category, and your team comments and asks for a revision as for any document.
- **Pick up later.** "Continue EX-101" works in any conversation: the plan, versions and comments are kept in TrialAgents CTIS. A document marked **Paused** or **Failed** says where its run stopped: ask Claude to resume.

In Claude on the web, desktop and mobile, the workspace opens in the conversation. In Claude Code, Claude answers in text and gives you a link.

## Getting started

1. Install the plugin from the Claude directory, or, if your organization shares it, from your organization's plugins in Claude. In Claude Code you can add this repository as a marketplace and install it:

   ```
   /plugin marketplace add tarous89/trialagents_ctis
   /plugin install trialagents-ctis@trialagents-ctis
   ```

2. When asked, sign in with your TrialAgents account (or create one) and approve the connection.
3. Your own projects are free. Sharing with reviewers needs the Team plan (€49 per month per owner account).

## Permissions

Claude reads with three read-only tools (`open_ctis`, `read_ctis`, `get_ctis_step`) and saves with one tool, `save_ctis`, so Claude asks for permission at most four times. To skip the prompts, set the TrialAgents CTIS tools to Always allow in Claude's connector settings. Every save is a new version or record; nothing is overwritten or deleted. Approving final documents, sharing and billing are done by people in TrialAgents CTIS, never by Claude. Every change made through Claude is recorded as Claude in the project's Logs.

## Privacy and data

Do not enter patient-level data. Your projects, documents and stored sources stay in your TrialAgents account, hosted in Frankfurt, and are used only to provide the service. See the [privacy policy](https://ctis.trialagents.com/ctis-info/privacy) and [terms](https://ctis.trialagents.com/ctis-info/terms).

## Help

- Setup, permissions and troubleshooting: https://ctis.trialagents.com/ctis-info/connectors
- Support: https://ctis.trialagents.com/ctis-info/support
- About: https://ctis.trialagents.com/ctis-info/about

Published by Atlas Consulting. Contact: contact@trialagents.com
