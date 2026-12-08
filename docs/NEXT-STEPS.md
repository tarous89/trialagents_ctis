# Next steps after releases 1 to 4 (8 December 2026)

Paste the prompt below into a new Claude Code session that has **tarous89/trialagents_ctis** and **tarous89/intel_agent_app** attached. Existing users and projects on production are not important, so the production-copy checks from RELEASE.md §8 (the source-rule query and the runs-migration dry run) are dropped.

---

## Prompt

You are finishing the CTIS single-final-deliverable work. Releases 1 to 4 are merged into `claude/scope-0-2-0` in tarous89/trialagents_ctis and deployed through tarous89/intel_agent_app (PR 389, main 218fe86). Read `docs/NEXT-STEPS.md`, `docs/RELEASE.md` and `docs/scope-single-final-deliverable.md` first.

**Rules**
- You may merge the two PRs in step 1, in that order. Merging intel_agent_app into `main` deploys `ctis.trialagents.com`. That is allowed for those PRs only.
- Never change Render or environment settings. Never commit to `main` directly. Never weaken or delete a test to make it pass.
- Never ask for, paste or search for a password, token or connection string. If a step needs one, the person enters it in Claude's own forms or in the service.
- Do not stop to report progress. At the end, give one report: each step marked done, blocked (with the reason), or left for a person.

**1. Ship the bottom-bar fix**
1. Check CI on tarous89/trialagents_ctis PR 26 (`claude/reader-actions-bottom` into `claude/scope-0-2-0`). Run `node --test tests/*.test.mjs` (140 tests) and `npm run check:catalog` locally. Merge it once both pass.
2. Wait for CI on tarous89/intel_agent_app PR 390 (`claude/stage-ctis-actions-bottom` into `main`) to finish. Merge it if only the `presentation` job fails: that failure is the known memory gate (step 5). Merge nothing else that fails.
3. Wait about 5 minutes, then fetch `https://ctis.trialagents.com/`. The ctis.js it loads must have changed hash and contain `<div class="actions" id="reader-actions">` right after the bottom line's `</span>`.
4. Repeat the endpoint checks of RELEASE.md §3 step 2, for `/ctis/claude` and `/ctis/chatgpt`.

**2. Claude plugin 0.1.21**
1. Run `python3 scripts/package-plugins.py --host claude` in trialagents_ctis and attach `dist/trialagents-ctis-claude-0.1.21.zip` to the report.
2. The plugin in the organization's Claude account is an upload ("My Uploads", version 0.1.9 from 29 November). It does not follow the repo. **Left for a person:** upload the 0.1.21 ZIP on claude.ai over the existing `trialagents-ctis` upload.
3. Check that `plugins/claude/skills/ctis/SKILL.md` says the same as the server instructions in `mcp/tools.mjs`, apart from the host-specific lines. Fix any drift with a new version bump, in a PR into `claude/scope-0-2-0`.

**3. Make `main` carry the app and the plugin (needs a decision)**
`/plugin marketplace add tarous89/trialagents_ctis` reads the default branch, `main`. `main` holds the earlier country-package research and has no `plugins/` or `.claude-plugin/marketplace.json`. `claude/scope-0-2-0` merges into `main` with three conflicts: `README.md`, `docs/FEATURES.md` and `docs/TECHNICAL.md`.
- Open a PR from a new branch that merges `claude/scope-0-2-0` into `main`.
- Resolve the three conflicts by keeping both sides: the app's documentation and the country-package sections.
- Do not merge that PR. The owner decides.

**4. Live check on production, with a new test project**
1. Use the TrialAgents CTIS connector in this session. Create a new project `TEST-<date>` from a fictional protocol, Germany and Spain. Run the EX-101 scenario of BUILD-PLAN §10.
2. Check each of these:
   - The plan shows every Part I row with its source rule.
   - B1 (cover letter) and the synopsis are drafted.
   - D4 (a licensed questionnaire) gets a `[[Licensed text of …]]` placeholder and a blocking finding.
   - Supplying a sponsor file for a `generate_if_missing` document moves the drafts to History.
   - The cover letter names every Not required document.
   - Revise on a version with comments gives v2; the version list shows v2 (latest) and v1, and v1 can be restored.
   - Redaction works on an approved version.
3. Opening the workspace, approving and clicking Revise are a person's clicks. **Left for a person:** do those in the browser, then confirm that Revise and Approve sit in the bottom bar, below the comments.
4. Do not touch other projects.

**5. Left for a person: logs and token renewals**
- Render logs for `intel-agent-app`: after the deploy, `ctis_catalog_release … published` appears and `ctis_start_failed` does not.
- A Claude session and a ChatGPT session each survive two token renewals. If one fails, search the logs for `"oauth":"token"` with `"outcome":"refused"`.

**6. ChatGPT plugin 0.1.26**
1. Build the submission ZIPs with `python3 scripts/package-plugins.py --host chatgpt`.
2. **Left for a person:** RELEASE.md §3 step 7. That means a browser test ZIP with the registered app ID, the five review prompts, a rescan of tools in the submission dashboard, then submitting one ZIP.

**7. Optional: the `presentation` CI job in intel_agent_app**
It fails on every PR since 3 December (PRs 384, 389, 390) on the Python report worker's memory gate. CTIS does not cause it.
- Find the cause in a separate branch and PR into `main`, and do not merge that PR.
- Do not raise the gate to make it pass, unless the measured peak is explained.
