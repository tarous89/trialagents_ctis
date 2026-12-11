# TrialAgents CTIS: release and rollout

TrialAgents CTIS runs inside the two existing shared services, as Pipeline does. It adds no Render service.

| Service | Repository | What CTIS adds | Branch |
|---|---|---|---|
| Shared web (`intel-agent-app`) | `tarous89/intel_agent_app` | The app at `ctis.trialagents.com`, its API, the MCP server at `/ctis/claude` and `/ctis/chatgpt`, account and info pages, CTIS billing in the Stripe webhook, a worker for the schema, catalog and email | `claude/ctis-integration` |
| Shared MCP (`intel-mcp`) | `tarous89/intel_mcp` | Forwards `mcp.trialagents.com/ctis/claude`, `/ctis/chatgpt` and their OAuth resource metadata to the shared web service | `claude/ctis-ingress` |

CTIS is on by default once deployed, as Pipeline is meant to be. Each part has an emergency off switch.

## 1. What is in this repository

| Path | Purpose |
|---|---|
| `integration/shared-web/host.patch` | Edits to existing files of the shared web service: account settings `product` option, OAuth resource and consent text for `/ctis/claude`, sign-in return to CTIS (`/auth?mode=login&ctis=1`), Stripe webhook hand-off (`ctis_account` metadata), host routing for `ctis.trialagents.com`, upload size and server packages in `next.config.ts`, the worker in `start-render.mjs` |
| `integration/shared-web/chatgpt.patch` | Applied after `host.patch`: adds the ChatGPT audience `/ctis/chatgpt` to the OAuth lines `host.patch` adds (resource, accepted resources, account lock), and makes the consent page check the CTIS ChatGPT connection. A checkout that already has `host.patch` (the shared web `main`) takes only this patch |
| `integration/shared-web/app/…` | New routes: `ctis-app`, `api/ctis/[[...path]]`, `ctis/claude`, `ctis/chatgpt`, `.well-known/oauth-protected-resource/ctis/claude` and `…/ctis/chatgpt`, `ctis-account`, `ctis-info/[section]` |
| `integration/shared-web/lib/adapter.ts`, `types/` | Connects the CTIS store, API, billing and MCP handler to the shared database, sign-in, OAuth tokens and Stripe client |
| `integration/shared-web/worker.mjs` | Becomes `scripts/ctis-worker.mjs`: applies `app/server/schema.sql` under an advisory lock, publishes `catalog/` (without reading or parsing it when its files and the parsing code match the latest release's `source_digest`), in a short-lived thread whose memory is returned when it ends, then sends queued email through Resend every 15 seconds |
| `scripts/stage-app.mjs` | Builds the views and installs all of the above, with `app/server`, `mcp` and `catalog` vendored under `app/lib/ctis/`, into a shared web checkout. Repeatable: each patch is applied once. A patch counts as applied when it matches in reverse, or, after the shared files have changed since (Outsource and Feasibility extended the same lines), when the checkout has every line `integration/shared-web/patches.json` names for it; where a patch neither matches nor applies, staging stops and names the files that lack it |
| `integration/shared-mcp/ctis_ingress.py`, `scripts/stage-ingress.py` | The MCP forwarder and its installer. It wraps whatever app `bootstrap.py` builds, so it works before or after Pipeline's `stage-ingress.py` |

To refresh the shared web branch after changing CTIS:

```bash
node scripts/stage-app.mjs /path/to/intel_agent_app
```

```bash
cd /path/to/intel_agent_app && npm install && npx tsc --noEmit && npx next build
```

`app/lib/ctis/SOURCE.md` records the CTIS commit that was vendored. Edit CTIS here, never in the vendored copy.

**Pipeline is staged at deploy time.** Render's build command for `intel-agent-app` runs Pipeline's `scripts/stage-app.mjs` (at a pinned commit) on the `main` checkout, which applies `pipeline-oauth.patch` and `pipeline-account.patch` to shared files (`app/oauth/authorize/route.ts`, `app/components/AccountSettings.tsx`, `app/lib/oauth-config.ts`, `app/components/ChatGPTConnection.tsx`, `tests/oauth-journey.test.mjs`). `host.patch` must leave every line those patches change or use as context exactly as it is, or the deploy fails. Check before opening a shared web PR:

```bash
PIPELINE_SRC=/path/to/trialagents_pipeline-at-the-pinned-commit node scripts/stage-app.mjs /path/to/intel_agent_app
```

## 2. Settings

Shared web service (`intel-agent-app`):

| Variable | Value |
|---|---|
| `CTIS_ENABLED` | Not needed. `false` switches off the app, its API, the webhook hand-off and the worker |
| `CTIS_MCP_ENABLED` | Not needed. `false` switches off `/ctis/claude` and `/ctis/chatgpt`, their resource metadata and CTIS sign-in for both assistants |
| `CTIS_TEAM_PRICE_TEST`, `CTIS_TEAM_PRICE_LIVE` | Optional Stripe price IDs for the Team plan. If unset, checkout finds the price by lookup key `trialagents_ctis_team_eur_49_monthly_v1`, or creates it (€49 per month) on first use |
| `CTIS_MAIL_FROM` | Optional sender, default `TrialAgents CTIS <no-reply@trialagents.com>` |

It reuses the service's existing `DATABASE_URL`, `RESEND_API_KEY`, `STRIPE_MODE`, Stripe keys and webhook secrets, and `OAUTH_*` settings. The Stripe webhook endpoint already receives `checkout.session.completed` and `customer.subscription.*` for Pipeline; CTIS needs no other events.

Shared MCP service (`intel-mcp`): nothing to set. It forwards to `intel-agent-app:10000` on Render's private network, as Pipeline's forwarder does.

## 3. Rollout order

1. **Merge and deploy the shared web branch.** The worker creates the `ctis` schema and publishes the catalog (logged as `ctis_catalog_release <n> published`; `ctis_start_failed` means it could not, and it retries every 15 seconds). `/ctis-app` on the service's Render address shows the app.
2. **Merge and deploy the shared MCP branch.** Check `https://mcp.trialagents.com/.well-known/oauth-protected-resource/ctis/claude` returns the resource `https://mcp.trialagents.com/ctis/claude`, and an unauthenticated POST to `/ctis/claude` returns 401 with a `WWW-Authenticate` header pointing at it. Every other MCP path is unchanged.
3. **Move `ctis.trialagents.com`** from Replit to the shared web service: add the custom domain in Render, then change the DNS record. Render issues the certificate. Old Replit addresses (`/app…`, `/projects`, `/project/…`, `/new`, `/settings`, `/templates`, `/template-generator`, `/render`) redirect to `/` (308). The public guides and reports (`/ctis/…`, `/reports/…`) are not touched.
4. **Live check** with a real Claude account: the EX-101 scenario in [BUILD-PLAN §10](BUILD-PLAN.md#10-phases). Then Team checkout in Stripe test mode, an invite email, and a notification email.
5. **Switch off Replit** once the domain serves the new app.
6. **Submit the Claude plugin** (`python3 scripts/package-plugins.py --host claude`) and point the browser header's Open in Claude link at its directory page.
7. **ChatGPT.** Check `https://mcp.trialagents.com/.well-known/oauth-protected-resource/ctis/chatgpt` and the 401 from `/ctis/chatgpt` as in step 2. In ChatGPT on the web, add a custom MCP server **TrialAgents CTIS** at `https://mcp.trialagents.com/ctis/chatgpt` (OAuth, dynamic client registration), copy its app ID, run `python3 scripts/package-plugins.py --browser-app-id <id>`, import that ZIP, and run the five review prompts in fresh chats with a review account holding the fictional EX-101 project (adult asthma, Germany and Spain, saved plan, one open Missing data finding). Verify the private test rejects identifiable patient material before any tool call, using fictional examples. After deploying the matching MCP revision, rescan its tools in the submission dashboard. Then submit one of the two ZIPs `python3 scripts/package-plugins.py --host chatgpt` builds, one per review-case option in `plugins/chatgpt/review/`: `plugin-features` (one plugin action per case: create a project and plan, open the workspace, record a source, run the next step, reply to a comment; negatives: approve, submit to the EU portal, share) or `assistant-workflow` (planning defaults, continuing a plan, statuses, recording a synopsis, moving past a finding). `--review <option>` builds just one. Point the browser header's Open in ChatGPT link at its listing.

To switch CTIS off, set `CTIS_ENABLED=false` and `CTIS_MCP_ENABLED=false` and redeploy: CTIS routes answer 404 and the worker stops; data stays in the `ctis` schema.

## 4. Checked on the branches

| Check | Result |
|---|---|
| Shared web: `npx tsc --noEmit`, `next build`, eslint on the CTIS files | Pass |
| Shared web, default settings: `/` on `ctis.trialagents.com` serves the app; resource metadata; `/ctis/claude` 401 with `WWW-Authenticate`; info pages; old-address redirects | Pass |
| Shared web, both set to `false`: `/ctis-app`, `/api/ctis/…`, `/ctis/claude`, the metadata route | 404 |
| Shared MCP: full test suite with the forwarder (571 tests) and its own tests | Pass |
| Shared MCP: CTIS and Pipeline staged in either order give the same entrypoint; CTIS, Pipeline and shared paths each reach the right handler | Pass |
| Against the production database, Stripe, Resend and Claude | Not yet: steps 2–6 above |

## 5. Connector sessions and token lifetimes

Both assistants connect through the shared web service's OAuth server (`app/lib/oauth-server.ts`, `app/lib/oauth-config.ts`
in `tarous89/intel_agent_app`). Every host (`/ctis/claude`, `/ctis/chatgpt`, research, Pipeline, Outsource) discovers the
same token endpoint, `/oauth/token`; the Outsource route delegates to the same functions.

| Token | Lifetime |
|---|---|
| Access token | 15 minutes from issue |
| Refresh token, idle | 30 days: each refresh replaces it with a new one valid for 30 days from that refresh |
| Refresh token, absolute | None: a connection that refreshes at least once every 30 days never has to sign in again. Disconnecting in account settings ends it at once |
| Replaced refresh token | Answers with the same new pair for 60 seconds after it was replaced (a lost response, or the model call and the view refreshing at once), then it is refused |

A tab left overnight comes back with an expired access token and a refresh token that is still valid: the assistant
refreshes it without a sign-in.

Since the token renewal change (branch `claude/ctis-token-renewal` in `tarous89/intel_agent_app`):

- A refresh without `resource` gets the audience of its own grant. A refresh naming a different resource is refused.
- Every exchange writes one log line, `{"oauth":"token","grant_type":…,"resource_sent":…,"client_id":…,"outcome":"issued"|"refused","reason":…}`,
  never a credential. Refusal reasons: `missing_parameters`, `unknown_client`, `invalid_code`, `unknown_token`,
  `client_mismatch`, `resource_mismatch`, `expired`, `revoked`, `rotated`, `scope_not_granted`. A repeat inside the 60
  seconds logs `"reused":true`.
- `host.patch` and `chatgpt.patch` do not touch `oauth-server.ts`, so they apply unchanged on top of it.

Checked by a person after deploy: a ChatGPT session and a Claude session each survive two renewals, including a tab left
idle overnight; a connection made before the release survives a renewal (search the logs for `"oauth":"token"` with
`"outcome":"refused"` if one does not).

## 6. Runs migration (single final deliverable, release 2)

Release 2 groups each document's step versions into runs (`ctis.version.run`, VER-7). The worker runs the migration at
start-up, after `app/server/schema.sql` and under the same advisory lock: for each document it follows `basis` back from
each version of the last applicable step (one run per final version), puts the versions no final version reaches into
one unfinished run, and gives each thread the run of its version. Approvals, files and threads keep their rows; only the
empty `run` columns are filled, so a second start changes nothing. The worker logs `ctis_runs_migrated` with the counts.

Check it on a copy of the production database before deploying:

```bash
DATABASE_URL=postgres://…/copy node scripts/migrate-runs.mjs
```

It applies the schema, migrates inside a transaction, prints per document the runs it made (`ST n3 → v3`), the approvals
with their run and file, and the counts of versions and threads still without a run (both must be 0), then rolls back.
Add `--apply` to keep the change on that copy, then open a few projects in the app: approved documents stay Approved with
the same file, a document whose last version is a later draft shows Paused with the earlier version, and every thread is
on its document. `tests/migration.test.mjs` does the same with data made by the 0.1.22 code
(`tests/fixtures/ctis-0.1.22`).

Checked by a person after deploy: the migration on a copy of production data, as above.

## 7. Document view and review (single final deliverable, release 3)

Schema (additive, safe to rerun): `thread.assumed`, `thread.addressed_in`, `revision_request.answers`, and the tables
`ctis.run_cancel` (cancelled runs, REV-11) and `ctis.redaction_comment` (comments on a redacted version, RED-3). No
existing row changes.

The view bundles a Word renderer (`docx-preview` 0.4.1, Apache-2.0, exact version) so it can show the stored file
without a network request. `dist/ctis.js` grows from about 120 KB to about 320 KB, `dist/ctis-claude.html` from about
1.05 MB to about 1.26 MB. The view's timings carry `docx_ms` (the time to render the file); compare `bridge_ms` and
`document_ms` before and after deploy in the `view` field of the `ctis: 'mcp'` log lines (PERF-4).

Emails (COM-5): only mentions and shares are sent. Emails of the earlier kinds still queued at deploy are dropped by the
worker at send time.

Checked by a person after deploy: a document opens in Claude and in ChatGPT with its Word file rendered and the comment
numbers at their sections; Approve shows the confirmation; a redacted version opens from the board, and a person with a
deliverable-only share sees the file without the Redactions list.

## 8. Part I source rules (single final deliverable, release 4)

Schema (additive, safe to rerun): `ctis.document.source_rule` with its CHECK. No row changes: a plan saved before the
release has no stored rule, and the plan view, the step context and `document.supply` take it from the Part I checklist
until the plan is saved again, which stores it.

Catalogue: `planning/Part-I.md` 1.2 (every row has `source_rule`), `content/B1_cover-letter.md` 1.1 (S08 Documents not
submitted, C07), the new `content/D4_patient-facing-document.md` 1.0 (licensed instruments), and the workflow guides
`draft` 1.6 and `planning` 1.7, all effective 7 December 2026. `check:catalog` fails for a Part I row without a source
rule, so a hand edit of Part-I.md that drops one stops the deploy's catalogue check.

`plan.save` now refuses a Part I document whose row would fall outside the four states (P1-2). An existing project whose
plan marked a cover letter or synopsis as supplied, or a sponsor-only document (protocol, IB, IMPD, …) as drafted, gets
that refusal the next time the assistant saves its plan, with the fix in the message. Before deploy, count them on a copy
of production data:

```sql
SELECT p.code,d.id,d.code,d.supplied FROM ctis.document d JOIN ctis.project p ON p.id=d.project_id
 WHERE d.removed_at IS NULL AND d.part='I' AND (
   (d.code IN ('B1_cover-letter','D1_protocol-synopsis') AND d.variant='' AND d.supplied)
   OR (d.code IN ('D1_protocol','D2_protocol-modification','D3_DSMB-charter','E1_IB','E2_SmPC','F1_MIA','F3_other-statement',
       'G1_IMPD-Q','G1_IMPD-SE','H1_AxMPD','I1_scientific-advice','F2_QP-GMP-declaration','I2_PIP') AND d.variant='' AND NOT d.supplied));
```

Checked by a person after deploy: a new plan built in Claude and in ChatGPT shows each Part I document as Supplied, To be
supplied, drafted or Not required with its reason; uploading a sponsor label on a drafted label row moves the drafts to
History and marks the national labels Outdated; a cover letter names the Not required documents.
