-- TrialAgents CTIS schema. Additive only: every statement must be safe to rerun.
CREATE SCHEMA IF NOT EXISTS ctis;

CREATE TABLE IF NOT EXISTS ctis.account (
 user_id text PRIMARY KEY, email text NOT NULL, display_name text NOT NULL,
 plan text NOT NULL DEFAULT 'individual' CHECK(plan IN ('individual','team')),
 paid_until timestamptz, access_version integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ctis.project (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES ctis.account(user_id),
 code text NOT NULL, name text NOT NULL, sponsor text NOT NULL DEFAULT '', eu_ct_number text NOT NULL DEFAULT '',
 phase text NOT NULL DEFAULT '', submission_type text NOT NULL DEFAULT '', countries text[] NOT NULL DEFAULT '{}',
 revision integer NOT NULL DEFAULT 0, plan_rev integer NOT NULL DEFAULT 0, duplicated_from uuid,
 is_example boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz
);
CREATE INDEX IF NOT EXISTS ctis_project_owner ON ctis.project(owner_id) WHERE archived_at IS NULL;

-- Documents and steps are never deleted: a plan save that drops one sets removed_at, so its versions stay.
CREATE TABLE IF NOT EXISTS ctis.document (
 project_id uuid NOT NULL REFERENCES ctis.project ON DELETE CASCADE, id text NOT NULL CHECK(id ~ '^D[0-9]{2,3}$'),
 name text NOT NULL, part text NOT NULL CHECK(part IN ('I','II')), country text NOT NULL, language text NOT NULL,
 variant text NOT NULL DEFAULT '', code text NOT NULL DEFAULT '', filename text NOT NULL, position integer NOT NULL,
 catalog jsonb NOT NULL DEFAULT '{}', removed_at timestamptz,
 PRIMARY KEY(project_id,id)
);
CREATE TABLE IF NOT EXISTS ctis.step (
 project_id uuid NOT NULL REFERENCES ctis.project ON DELETE CASCADE, id text NOT NULL CHECK(id ~ '^[A-Z]{2}[0-9]{0,2}$'),
 type text NOT NULL CHECK(type IN ('draft','checklist','qc','style','team','guide','custom')),
 name text NOT NULL, instruction text NOT NULL DEFAULT '', position integer NOT NULL,
 paused boolean NOT NULL DEFAULT false, removed_at timestamptz,
 PRIMARY KEY(project_id,id)
);
-- Who does a step (December 2026): the assistant runs it, or a person does it on the final version and marks it done
-- (ctis.step_signoff). review_view is the review sidebar a custom assistant step's versions show (comments, checklist, qc).
ALTER TABLE ctis.step ADD COLUMN IF NOT EXISTS performer text NOT NULL DEFAULT 'assistant';
ALTER TABLE ctis.step ADD COLUMN IF NOT EXISTS review_view text;
CREATE TABLE IF NOT EXISTS ctis.cell_na (
 project_id uuid NOT NULL, document_id text NOT NULL, step_id text NOT NULL,
 PRIMARY KEY(project_id,document_id,step_id),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE,
 FOREIGN KEY(project_id,step_id) REFERENCES ctis.step ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ctis.plan_revision (
 project_id uuid NOT NULL REFERENCES ctis.project ON DELETE CASCADE, rev integer NOT NULL, body jsonb NOT NULL,
 actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,rev)
);

-- Versions are immutable.
CREATE TABLE IF NOT EXISTS ctis.version (
 project_id uuid NOT NULL, document_id text NOT NULL, step_id text NOT NULL, n integer NOT NULL CHECK(n>0),
 content jsonb NOT NULL, claims jsonb NOT NULL DEFAULT '[]', findings jsonb NOT NULL DEFAULT '[]', fill jsonb, file_id uuid,
 basis jsonb, resources jsonb NOT NULL DEFAULT '[]', catalog jsonb NOT NULL DEFAULT '[]', note text NOT NULL DEFAULT '',
 past_issues jsonb NOT NULL DEFAULT '[]', -- earlier steps the user chose to move past, with their open issues
 restored_from integer, actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,document_id,step_id,n),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE,
 FOREIGN KEY(project_id,step_id) REFERENCES ctis.step ON DELETE CASCADE
);

-- Findings (from the assistant) and comments (from people) share one numbered list per deliverable.
CREATE TABLE IF NOT EXISTS ctis.thread (
 id uuid PRIMARY KEY, project_id uuid NOT NULL, document_id text NOT NULL, step_id text NOT NULL, number integer NOT NULL,
 kind text NOT NULL CHECK(kind IN ('finding','comment')),
 category text NOT NULL CHECK(category IN ('missing','conflict','decision','comment')),
 version_n integer NOT NULL, anchor jsonb NOT NULL DEFAULT '{}', text text NOT NULL, key text, mentions text[] NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
 actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 resolved_by text, resolved_at timestamptz,
 UNIQUE(project_id,document_id,step_id,number),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE,
 FOREIGN KEY(project_id,step_id) REFERENCES ctis.step ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS ctis_thread_key ON ctis.thread(project_id,document_id,step_id,key) WHERE key IS NOT NULL;
CREATE TABLE IF NOT EXISTS ctis.thread_reply (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, thread_id uuid NOT NULL REFERENCES ctis.thread ON DELETE CASCADE,
 text text NOT NULL, mentions text[] NOT NULL DEFAULT '{}',
 actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ctis.thread ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE ctis.thread_reply ADD COLUMN IF NOT EXISTS edited_at timestamptz;

-- "Ignore and continue": bound to one version number of one deliverable.
CREATE TABLE IF NOT EXISTS ctis.continued (
 project_id uuid NOT NULL, document_id text NOT NULL, step_id text NOT NULL, version_n integer NOT NULL,
 actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,document_id,step_id),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE,
 FOREIGN KEY(project_id,step_id) REFERENCES ctis.step ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ctis.approval (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id uuid NOT NULL, document_id text NOT NULL,
 step_id text NOT NULL, version_n integer NOT NULL, plan_rev integer NOT NULL,
 actor text NOT NULL, actor_name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(project_id,document_id,step_id,version_n) REFERENCES ctis.version ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ctis.file (
 id uuid PRIMARY KEY, owner_id text NOT NULL, name text NOT NULL, mime text NOT NULL, size integer NOT NULL,
 sha256 text NOT NULL, content bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ctis.resource (
 id uuid PRIMARY KEY, owner_id text NOT NULL, category text NOT NULL CHECK(category IN ('source','template')),
 name text NOT NULL, type text NOT NULL, version text NOT NULL DEFAULT '', doc_date text NOT NULL DEFAULT '',
 scope jsonb NOT NULL DEFAULT '{}', notes text NOT NULL DEFAULT '',
 file_mode text NOT NULL DEFAULT 'name' CHECK(file_mode IN ('name','link','stored')), link text, file_id uuid REFERENCES ctis.file,
 actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ctis.project_resource (
 project_id uuid NOT NULL REFERENCES ctis.project ON DELETE CASCADE, resource_id uuid NOT NULL REFERENCES ctis.resource,
 PRIMARY KEY(project_id,resource_id)
);
CREATE TABLE IF NOT EXISTS ctis.document_resource_override (
 project_id uuid NOT NULL, document_id text NOT NULL, resource_id uuid NOT NULL REFERENCES ctis.resource,
 op text NOT NULL CHECK(op IN ('add','remove')),
 PRIMARY KEY(project_id,document_id,resource_id),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ctis.share_grant (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES ctis.account(user_id), grantee_email text NOT NULL, grantee_user_id text,
 project_id uuid NOT NULL REFERENCES ctis.project ON DELETE CASCADE,
 scope text NOT NULL CHECK(scope IN ('project','document','deliverable')), document_id text, step_id text,
 role text NOT NULL CHECK(role IN ('commenter','editor')),
 created_at timestamptz NOT NULL DEFAULT now(), first_opened_at timestamptz, revoked_at timestamptz,
 CHECK((scope='project' AND document_id IS NULL AND step_id IS NULL) OR (scope='document' AND document_id IS NOT NULL AND step_id IS NULL)
   OR (scope='deliverable' AND document_id IS NOT NULL AND step_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ctis_grant_email ON ctis.share_grant(lower(grantee_email)) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS ctis.audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, owner_id text NOT NULL, project_id uuid,
 actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL, action text NOT NULL, target text,
 details jsonb NOT NULL DEFAULT '{}', happened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ctis_audit_page ON ctis.audit(owner_id,id DESC);
CREATE INDEX IF NOT EXISTS ctis_audit_project ON ctis.audit(project_id,id DESC);

-- Idempotent write receipts: a retried request returns its first result.
CREATE TABLE IF NOT EXISTS ctis.receipt (
 actor text NOT NULL, key uuid NOT NULL, digest text NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor,key)
);

-- Content catalog (docs/CATALOG.md). Each deploy that changes catalog/ publishes a new release; versions record what they used.
CREATE TABLE IF NOT EXISTS ctis.catalog_release (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, sha text NOT NULL DEFAULT '', digest text NOT NULL UNIQUE,
 items integer NOT NULL, published_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ctis.catalog_item (
 release_id bigint NOT NULL REFERENCES ctis.catalog_release ON DELETE CASCADE, id text NOT NULL,
 category text NOT NULL CHECK(category IN ('planning','content','styling','workflow')),
 version text NOT NULL, effective text NOT NULL, name text NOT NULL, use_when text NOT NULL,
 header jsonb NOT NULL, body text NOT NULL, parsed jsonb, tags jsonb,
 file_name text, file_sha256 text, file bytea,
 PRIMARY KEY(release_id,id)
);
-- A hash of the catalog's source files and of the code that parses them: a deploy whose hash matches the latest
-- release skips reading and parsing the catalog (scripts/ctis-worker.mjs, publishCatalogDir).
ALTER TABLE ctis.catalog_release ADD COLUMN IF NOT EXISTS source_digest text;

-- Text of stored sources, in chunks with locators (page, section), for search and quoting.
CREATE TABLE IF NOT EXISTS ctis.resource_text (
 resource_id uuid NOT NULL REFERENCES ctis.resource ON DELETE CASCADE, chunk integer NOT NULL,
 locator jsonb NOT NULL DEFAULT '{}', text text NOT NULL,
 PRIMARY KEY(resource_id,chunk)
);
CREATE INDEX IF NOT EXISTS ctis_resource_text_search ON ctis.resource_text USING gin(to_tsvector('simple',text));

-- Team plan billing (Stripe), per owner account. paid_until is set only from verified Stripe events.
ALTER TABLE ctis.account ADD COLUMN IF NOT EXISTS stripe_mode text;
ALTER TABLE ctis.account ADD COLUMN IF NOT EXISTS customer text;
ALTER TABLE ctis.account ADD COLUMN IF NOT EXISTS subscription text;
ALTER TABLE ctis.account ADD COLUMN IF NOT EXISTS checkout text;
CREATE UNIQUE INDEX IF NOT EXISTS ctis_account_customer ON ctis.account(stripe_mode,customer) WHERE customer IS NOT NULL;
CREATE TABLE IF NOT EXISTS ctis.stripe_event (mode text NOT NULL, id text NOT NULL, PRIMARY KEY(mode,id));

-- Email notifications: personal switches, and an outbox written in the same transaction as the change.
ALTER TABLE ctis.account ADD COLUMN IF NOT EXISTS preferences jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS ctis.mail (
 id uuid PRIMARY KEY, owner_id text NOT NULL, project_id uuid, recipient text NOT NULL, category text NOT NULL,
 subject text NOT NULL, message text NOT NULL, link text NOT NULL DEFAULT '', dedupe text UNIQUE NOT NULL,
 due_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0, sent_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ctis_mail_due ON ctis.mail(due_at) WHERE sent_at IS NULL;

-- Planning choices and populations (docs/TECHNICAL.md §1), the reference document a document is adapted from,
-- and which version of that reference a version was drafted from.
ALTER TABLE ctis.project ADD COLUMN IF NOT EXISTS planning jsonb NOT NULL DEFAULT '{}';
ALTER TABLE ctis.document ADD COLUMN IF NOT EXISTS population text NOT NULL DEFAULT '';
ALTER TABLE ctis.document ADD COLUMN IF NOT EXISTS based_on text;
ALTER TABLE ctis.version ADD COLUMN IF NOT EXISTS reference jsonb;

-- Supplied documents (provided by the sponsor, not drafted): the plan marks them, and the version that records the
-- file (or that it is held outside TrialAgents CTIS) carries supplied. redact: whether the document needs a redacted
-- version for publication; NULL follows the regulatory code (docs/TECHNICAL.md §12).
ALTER TABLE ctis.document ADD COLUMN IF NOT EXISTS supplied boolean NOT NULL DEFAULT false;
ALTER TABLE ctis.document ADD COLUMN IF NOT EXISTS redact boolean;
ALTER TABLE ctis.version ADD COLUMN IF NOT EXISTS supplied jsonb;
-- Redacted versions of approved final documents. Immutable, numbered per document; each records the final version it was made from.
CREATE TABLE IF NOT EXISTS ctis.redaction (
 project_id uuid NOT NULL, document_id text NOT NULL, n integer NOT NULL CHECK(n>0),
 step_id text NOT NULL, version_n integer NOT NULL, file_id uuid REFERENCES ctis.file, content jsonb,
 method text NOT NULL CHECK(method IN ('docx','pdf_pages_as_images','text','supplied')), terms jsonb NOT NULL DEFAULT '[]',
 pages jsonb NOT NULL DEFAULT '[]', warnings jsonb NOT NULL DEFAULT '[]', note text NOT NULL DEFAULT '',
 actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,document_id,n),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE
);
-- 'supplied': the sponsor's own redacted version, given with the supplied document (not made by TrialAgents).
ALTER TABLE ctis.redaction DROP CONSTRAINT IF EXISTS redaction_method_check;
ALTER TABLE ctis.redaction ADD CONSTRAINT redaction_method_check CHECK(method IN ('docx','pdf_pages_as_images','text','supplied'));

-- Repair JSON stored double-encoded (a JSON string holding an object or array), written by the production database
-- client before app/server/pg.mjs: every jsonb column of the ctis schema. Rows already correct are not touched.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='ctis' AND data_type='jsonb' LOOP
    EXECUTE format('UPDATE ctis.%I SET %I=(%I #>> ''{}'')::jsonb WHERE jsonb_typeof(%I)=''string'' AND left(ltrim(%I #>> ''{}''),1) IN (''{'',''['')',
      c.table_name,c.column_name,c.column_name,c.column_name,c.column_name);
  END LOOP;
END $$;

-- Checklist results of a version (each item: passed, fixed, finding or not applicable), kept apart from the document text.
ALTER TABLE ctis.version ADD COLUMN IF NOT EXISTS checks jsonb NOT NULL DEFAULT '[]';
-- Deviation statements: where a document's content template is a national template, the deviations of the approved final
-- version from it, with their reasons. Immutable, numbered per document; each records the final version it describes.
CREATE TABLE IF NOT EXISTS ctis.deviation (
 project_id uuid NOT NULL, document_id text NOT NULL, n integer NOT NULL CHECK(n>0),
 step_id text NOT NULL, version_n integer NOT NULL, template jsonb NOT NULL DEFAULT '{}', items jsonb NOT NULL DEFAULT '[]',
 content jsonb NOT NULL, file_id uuid REFERENCES ctis.file, note text NOT NULL DEFAULT '',
 actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,document_id,n),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE
);

-- Pages of a stored PDF without machine-readable text (a scan), of its total pages: said to the user, who gives a
-- text-based PDF, the Word file, or pastes the text instead (sources.mjs readableNote).
ALTER TABLE ctis.resource ADD COLUMN IF NOT EXISTS scanned_pages integer NOT NULL DEFAULT 0;
ALTER TABLE ctis.resource ADD COLUMN IF NOT EXISTS total_pages integer;

-- A source keeps its original file and text read by the assistant side by side (scope 0.1.21 §1.1): each passage says
-- where its text came from. file: read from the stored file (replaced when a new file arrives); assistant_extract: the
-- assistant's own extract (from a scan, or a file it could not pass); pasted: text the user pasted. Extract and pasted
-- passages are numbered from 100001 (2000 per part), so replacing the file never renumbers them and file passages
-- read first. extract: what an extract covers and its notes ({coverage, notes, parts}).
ALTER TABLE ctis.resource_text ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'file';
ALTER TABLE ctis.resource_text DROP CONSTRAINT IF EXISTS resource_text_origin_check;
ALTER TABLE ctis.resource_text ADD CONSTRAINT resource_text_origin_check CHECK(origin IN ('file','assistant_extract','pasted'));
ALTER TABLE ctis.resource ADD COLUMN IF NOT EXISTS extract jsonb NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS ctis_file_sha256 ON ctis.file(owner_id,sha256);

-- Review items block only when they must (scope 0.1.21 §1.2). input_required: the answer changes the document's
-- structure, scope or substance; it stops the assistant's automatic run of the next step (Ignore and continue still
-- moves on). flagged: non-material, completed later (names, signatures, dates, contact details, empty Word fields);
-- never blocks. Existing findings and comments, and every comment by a person, are input_required.
ALTER TABLE ctis.thread ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'input_required';
ALTER TABLE ctis.thread DROP CONSTRAINT IF EXISTS thread_severity_check;
ALTER TABLE ctis.thread ADD CONSTRAINT thread_severity_check CHECK(severity IN ('flagged','input_required'));
-- A revision the user asked for from the view (Revise and continue): any later turn sees it, so the run picks it up first
-- and the view shows "Revision requested" from the server. Done when a version with that base is saved.
CREATE TABLE IF NOT EXISTS ctis.revision_request (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id uuid NOT NULL, document_id text NOT NULL, step_id text NOT NULL,
 version_n integer NOT NULL, status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','done','cancelled')),
 done_version integer, requested_by text NOT NULL, requested_name text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz,
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE,
 FOREIGN KEY(project_id,step_id) REFERENCES ctis.step ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS ctis_revision_open ON ctis.revision_request(project_id,document_id,step_id) WHERE status='requested';
-- Who resolved a thread (scope 0.1.22 §8): 'system' (superseded by a new version), 'assistant' or an assistant's name
-- ('Claude', 'ChatGPT': it answered the comment), or a person's surface ('web', 'Claude workspace', …). A thread a person
-- resolved is ignored: the assistant does not raise it again or ask about it, keeps the default wording, and leaves a
-- detail only the user could give blank. Earlier resolves are classified once: an assistant's reply at the moment of
-- resolving means the assistant answered it.
ALTER TABLE ctis.thread ADD COLUMN IF NOT EXISTS resolved_source text;
UPDATE ctis.thread t SET resolved_source=CASE WHEN t.resolved_by='system' THEN 'system'
    WHEN EXISTS(SELECT 1 FROM ctis.thread_reply r WHERE r.thread_id=t.id AND r.source IN ('Claude','ChatGPT')
      AND r.created_at BETWEEN t.resolved_at-interval '1 minute' AND t.resolved_at+interval '1 minute') THEN 'assistant'
    ELSE 'web' END
  WHERE t.status='resolved' AND t.resolved_source IS NULL;

-- Single final deliverable (docs/scope-single-final-deliverable.md, release 2). A run takes one document through all its
-- applicable steps; each step version saved in the run carries its number (VER-1: the user sees vN, the run number).
-- run is NULL only on versions saved before this release until app/server/runs.mjs migrateRuns assigns it (VER-7).
ALTER TABLE ctis.version ADD COLUMN IF NOT EXISTS run integer;
-- RUN-14: the fact sheet a Source QC step saves (names, dates, visit schedule, contacts, compensation, insurance).
ALTER TABLE ctis.version ADD COLUMN IF NOT EXISTS facts jsonb;
-- RUN-18: the other documents' fact sheets this version was compared with: [{document, run}].
ALTER TABLE ctis.version ADD COLUMN IF NOT EXISTS compared jsonb NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS ctis_version_run ON ctis.version(project_id,document_id,run);
-- VER-3: a thread belongs to the document and a run; open threads move to the next run when it starts.
ALTER TABLE ctis.thread ADD COLUMN IF NOT EXISTS run integer;
-- A revision request is one per document, on a version (run), with the threads it includes.
ALTER TABLE ctis.revision_request ADD COLUMN IF NOT EXISTS run integer;
ALTER TABLE ctis.revision_request ADD COLUMN IF NOT EXISTS threads jsonb NOT NULL DEFAULT '[]';
-- RUN-7, RUN-11: where a document's run is (the step being worked on and when it was last touched), and refused saves.
-- Running = touched under 10 minutes ago and not finished; older = Paused; three refused saves of one step = Failed.
-- Statuses stay derived: this is the only stored run state.
CREATE TABLE IF NOT EXISTS ctis.run_state (
 project_id uuid NOT NULL, document_id text NOT NULL, run integer NOT NULL, step_id text NOT NULL,
 holder text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now(),
 refused integer NOT NULL DEFAULT 0, failed boolean NOT NULL DEFAULT false, reason text NOT NULL DEFAULT '',
 PRIMARY KEY(project_id,document_id),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE
);
-- BOARD-6: a document the plan decided is not required, with the reason; the owner or an editor can change it.
ALTER TABLE ctis.document ADD COLUMN IF NOT EXISTS not_required text;

-- Release 3 (document view and review).
-- COM-1: the default an assistant comment assumed, shown with it.
ALTER TABLE ctis.thread ADD COLUMN IF NOT EXISTS assumed text;
-- REV-7: a team comment a revision addressed is marked "Addressed in vN" and left for a person to resolve.
ALTER TABLE ctis.thread ADD COLUMN IF NOT EXISTS addressed_in integer;
-- REV-3: the answers (reply ids) a revision request includes, next to its threads.
ALTER TABLE ctis.revision_request ADD COLUMN IF NOT EXISTS answers jsonb NOT NULL DEFAULT '[]';
-- REV-11: a run a person cancelled. Its checkpoints stay in History; the previous version stays current; the next run
-- takes the next number.
CREATE TABLE IF NOT EXISTS ctis.run_cancel (
 project_id uuid NOT NULL, document_id text NOT NULL, run integer NOT NULL,
 actor text NOT NULL, actor_name text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,document_id,run),
 FOREIGN KEY(project_id,document_id) REFERENCES ctis.document ON DELETE CASCADE
);

-- RED-3: a team comment on a redacted version. The next redaction answers it: redaction.context gives the open ones to
-- the assistant, and redaction.save marks them answered in the new redacted version.
CREATE TABLE IF NOT EXISTS ctis.redaction_comment (
 id bigserial PRIMARY KEY, project_id uuid NOT NULL, document_id text NOT NULL, n integer NOT NULL,
 text text NOT NULL, quote text, actor text NOT NULL, actor_name text NOT NULL, source text NOT NULL,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','answered')), answered_in integer,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(project_id,document_id,n) REFERENCES ctis.redaction ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS redaction_comment_doc ON ctis.redaction_comment(project_id,document_id);
-- P1-1: the Part I source rule of a plan document (supplied, generate, generate_if_missing, check_applicability), stored
-- next to supplied. Filled from the Part I planning checklist when the plan does not give it; NULL where none applies.
ALTER TABLE ctis.document ADD COLUMN IF NOT EXISTS source_rule text;
DO $$ BEGIN
  ALTER TABLE ctis.document ADD CONSTRAINT document_source_rule_check CHECK(source_rule IN ('supplied','generate','generate_if_missing','check_applicability'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A person marked a step done by a person on a document's final version (one row per run; deleted when undone).
CREATE TABLE IF NOT EXISTS ctis.step_signoff (
 project_id uuid NOT NULL REFERENCES ctis.project ON DELETE CASCADE, document_id text NOT NULL, step_id text NOT NULL,
 run integer NOT NULL, actor text NOT NULL, actor_name text NOT NULL DEFAULT '', note text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,document_id,step_id,run)
);
