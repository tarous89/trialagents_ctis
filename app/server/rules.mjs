import {z} from 'zod'

export class CtisError extends Error{constructor(message,status=400,details){super(message);this.status=status;if(details)this.details=details}}
export function check(condition,message,status=400,details){if(!condition)throw new CtisError(message,status,details)}
export function parse(schema,value){
  const r=schema.safeParse(value??{})
  if(!r.success)throw new CtisError('Invalid input: '+r.error.issues.slice(0,3).map(i=>(i.path.join('.')||'input')+' '+i.message).join('; '),400)
  return r.data
}

const text=(max=2000)=>z.string().trim().max(max)
const name=text(200).min(1)
export const uuid=z.uuid()
export const documentId=z.string().regex(/^D[0-9]{2,3}$/,'must look like D04')
export const stepId=z.string().regex(/^[A-Z]{2}[0-9]{0,2}$/,'must look like QC')
export const deliverable=z.string().regex(/^D[0-9]{2,3}-[A-Z]{2}[0-9]{0,2}$/,'must look like D04-QC')
export const country=z.string().regex(/^[A-Z]{2}$/)
export const sectionId=z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/,'must be a short section id such as S03')

export const stepTypes={draft:'DR',checklist:'CL',qc:'QC',style:'ST',team:'TR',guide:'IG',custom:'CS'}
export const stepNames={draft:'Draft',checklist:'Checklist',qc:'Source QC',style:'Style',team:'Team review',guide:'Internal guidelines',custom:'Custom step'}
export const defaultSteps=['draft','checklist','qc','style']
// December 2026: steps a person can do (performer 'person'), and the review sidebars a custom assistant step can use.
export const personStepTypes=['custom','team','guide'],stepViews=['comments','checklist','qc']

// Documents CTIS publishes in a version 'for publication' (EMA/194159/2023 Annex I v2.2, Table II): the protocol, its
// synopsis and patient-facing documents (D1, D4), the SmPC (E2), recruitment arrangements and material (K1, K2) and
// subject information (L1, L2). A plan can say otherwise per document (redact).
export const publishedByDefault=code=>/^(D1|D4|E2|K1|K2|L1|L2)_/i.test(code??'')
export const redactionCategories=['name','signature','email','phone','address','date_of_birth','identifier','company','other']

// Content: ordered sections of typed blocks. Block types follow the old CTIS renderer.
const block=z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('heading'),level:z.int().min(1).max(4).default(2),text:text(500)}),
  z.strictObject({type:z.literal('paragraph'),text:text(20000)}),
  z.strictObject({type:z.literal('list'),style:z.enum(['bullet','number']).default('bullet'),items:z.array(text(4000)).max(200)}),
  z.strictObject({type:z.literal('table'),header:z.boolean().default(true),style:z.enum(['standard','info']).default('standard'),rows:z.array(z.array(text(4000)).max(20)).max(300),caption:text(500).optional()}),
  z.strictObject({type:z.literal('timeline'),items:z.array(z.strictObject({label:text(100).min(1),detail:text(300).default('')})).min(2).max(8),caption:text(500).optional()}),
  z.strictObject({type:z.literal('image'),file:uuid.optional(),caption:text(500).default(''),alt:text(500).default('')}),
  z.strictObject({type:z.literal('note'),tone:z.enum(['info','warning','summary']).default('info'),text:text(4000)}),
  z.strictObject({type:z.literal('placeholder'),text:text(500)}),
  z.strictObject({type:z.literal('page_break')})
])
export const section=z.strictObject({id:sectionId,heading:text(500).default(''),blocks:z.array(block).max(400)})
export const content=z.strictObject({title:text(500).default(''),sections:z.array(section).max(300)})
  .refine(c=>new Set(c.sections.map(s=>s.id)).size===c.sections.length,'section ids must be unique')
export const changes=z.strictObject({
  sections:z.array(section.extend({after:sectionId.nullable().optional()})).max(300).default([]),
  remove:z.array(sectionId).max(300).default([]),
  title:text(500).optional()
})

// Fact-level evidence for Source QC (docs/CATALOG.md fill levels).
export const claim=z.strictObject({
  section:sectionId, text:text(4000).min(1),
  kind:z.enum(['source','standard','user','site','blank']),
  // passage: the stored passage number (read_ctis sources); the server fills name, version, locator and quote from it.
  source:z.strictObject({resource:uuid.optional(),passage:z.int().min(0).optional(),catalog:text(200).optional(),name:text(300).default(''),version:text(50).default(''),locator:text(300).default(''),quote:text(4000).default('')}).optional(),
  supplied_by:text(200).optional()
})
// severity: flagged (non-material, completed later: names, signatures, dates, contact or site details, Word fields; never
// blocks) or input_required (the answer changes structure, scope or substance; stops the automatic next step).
export const severities=['flagged','input_required']
export const finding=z.strictObject({
  category:z.enum(['missing','conflict','decision','comment']), text:text(4000).min(1), severity:z.enum(severities).default('input_required'),
  section:sectionId.optional(), quote:text(2000).optional(), key:text(120).optional(),
  // COM-1: the default the assistant assumed and wrote in, shown with the comment.
  assumed:text(2000).optional()
})
export const addressed=z.strictObject({thread:z.int().positive(),deliverable:z.string().regex(/^D[0-9]{2,3}-[A-Z]{2}[0-9]{0,2}$/).optional(),reply:text(4000).min(1),resolve:z.boolean().default(true)})
// RUN-14: a Source QC step's fact sheet, in a fixed structure. Each entry is one fact as the document states it.
const fact=z.strictObject({label:text(200).default(''),value:text(1000).min(1),section:sectionId.optional()})
export const factSheet=z.strictObject({names:z.array(fact).max(100).default([]),dates:z.array(fact).max(100).default([]),
  visit_schedule:z.array(fact).max(100).default([]),contacts:z.array(fact).max(100).default([]),compensation:z.array(fact).max(100).default([]),
  insurance:z.array(fact).max(100).default([])})

// Planning choices and the study's populations, saved with the plan (docs/TECHNICAL.md §1 and §3).
export const planning=z.strictObject({
  populations:z.array(z.strictObject({id:z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/,'use a short lower-case id, for example single-dose-adults'),
    label:text(100).min(1),description:text(1000).default(''),reason:text(1000).default('')})).max(30).default([]),
  part1_scope:z.enum(['in_plan','completed_outside','later']).optional(),
  reference_package:z.strictObject({country,language:z.string().regex(/^[a-z]{2}$/)}).nullable().optional(),
  format_choice:z.enum(['sponsor_format','country_format']).optional(),
  notes:text(4000).default('')
})
// A source's content as the assistant sends it: the original file, and text with its origin (the assistant's extract or
// text the user pasted), whole or in parts (part 1..parts) so a long extract fits within tool-call limits.
const sourceContent={
  file:z.strictObject({name:text(255).min(1),mime:text(200).default(''),content_base64:z.string().min(1).max(36_000_000)}).optional(),
  text:z.string().max(2_000_000).optional(),
  origin:z.enum(['assistant_extract','pasted']).default('assistant_extract'),
  coverage:text(300).optional(),
  part:z.int().min(1).max(50).optional(),parts:z.int().min(1).max(50).optional()}
const partsCheck=(v,ctx)=>{
  if(!v.part!==!v.parts)ctx.addIssue({code:'custom',message:'give part and parts together'})
  else if(v.part&&v.part>v.parts)ctx.addIssue({code:'custom',message:'part is larger than parts'})
  if(v.part&&!v.text)ctx.addIssue({code:'custom',message:'part goes with text'})
}
export const inputs={
  'project.create':z.strictObject({code:text(40).min(1),name,sponsor:text(200).default(''),phase:text(40).default(''),
    submission_type:text(200).default(''),eu_ct_number:text(40).default(''),countries:z.array(country).max(30).default([])}),
  'project.update':z.strictObject({code:text(40).min(1).optional(),name:name.optional(),sponsor:text(200).optional(),phase:text(40).optional(),
    submission_type:text(200).optional(),eu_ct_number:text(40).optional(),countries:z.array(country).max(30).optional()}),
  'project.duplicate':z.strictObject({code:text(40).min(1).optional(),name:name.optional()}),
  'plan.save':z.strictObject({
    documents:z.array(z.strictObject({id:documentId,name,part:z.enum(['I','II']),country:z.union([country,z.literal('EU')]),language:z.string().regex(/^[a-z]{2}$/),
      variant:text(100).default(''),code:z.string().regex(/^([A-Za-z0-9][A-Za-z0-9_.-]{0,60})?$/,'use the regulatory code, for example L1_SIS-ICF').default(''),filename:text(200).default(''),catalog:z.record(z.string(),z.string()).default({}),
      population:text(60).default(''),based_on:documentId.optional(),supplied:z.boolean().default(false),redact:z.boolean().optional(),not_required:text(500).nullable().optional(),
      source_rule:z.enum(['supplied','generate','generate_if_missing','check_applicability']).optional()})).max(300),
    planning:planning.optional(),
    steps:z.array(z.strictObject({id:stepId.optional(),type:z.enum(Object.keys(stepTypes)),name:text(100).optional(),instruction:text(4000).default(''),paused:z.boolean().default(false),
      // Who does the step: the assistant (it runs it) or a person (done on the final version, marked done in the view). Only
      // custom, team review and internal guideline steps can be done by a person. view: the review sidebar of a custom step.
      performer:z.enum(['assistant','person']).default('assistant'),view:z.enum(stepViews).optional()})
      .refine(s=>s.performer!=='person'||personStepTypes.includes(s.type),{message:'Only a custom, team review or internal guidelines step can be done by a person'})).min(1).max(20),
    not_applicable:z.array(z.strictObject({document:documentId,step:stepId})).max(3000).default([])
  }),
  'version.save':z.strictObject({
    deliverable, base:z.int().min(0),
    content:content.optional(), changes:changes.optional(),
    claims:z.array(claim).max(2000).optional(), findings:z.array(finding).max(200).default([]),
    addressed:z.array(addressed).max(200).default([]),
    fill:z.record(z.string(),z.unknown()).optional(), catalog:z.array(z.strictObject({id:text(200),version:text(50)})).max(50).default([]),
    note:text(1000).default(''), facts:factSheet.optional(),
    // Checklist results, kept apart from the document text.
    // source_qc: a fact-comparison item left to the Source QC step.
    // December 2026: at a Checklist, the documents whose fact sheets the assistant actually used (a difference raised or a
    // fact taken from it). Only these make the document Outdated when they change.
    compared:z.array(documentId).max(300).optional(),
    checks:z.array(z.strictObject({id:text(60).min(1),label:text(300).optional(),result:z.enum(['passed','fixed','finding','not_applicable','source_qc']),note:text(1000).default(''),section:sectionId.optional()})).max(500).default([])
  }).refine(v=>!(v.content&&v.changes),'send either content or changes, not both'),
  // A supplied document's file: uploaded here, a stored source, or confirmed as held outside TrialAgents CTIS.
  'document.supply':z.strictObject({document:documentId,resource:uuid.optional(),
    file:z.strictObject({name:text(255).min(1),mime:text(200).default(''),content_base64:z.string().min(1).max(36_000_000)}).optional(),
    held_outside:z.boolean().default(false),sponsor_version:text(50).default(''),note:text(1000).default(''),
    // The sponsor's own redacted version for publication, given with (or after) the full file.
    redacted_resource:uuid.optional(),
    redacted_file:z.strictObject({name:text(255).min(1),mime:text(200).default(''),content_base64:z.string().min(1).max(36_000_000)}).optional()})
    .refine(v=>[!!v.resource,!!v.file,v.held_outside].filter(Boolean).length<=1,'give at most one of resource, file or held_outside')
    .refine(v=>!(v.redacted_resource&&v.redacted_file),'give the redacted version once: redacted_resource or redacted_file')
    .refine(v=>v.resource||v.file||v.held_outside||v.redacted_resource||v.redacted_file,'give the file (resource, file or held_outside), its redacted version, or both'),
  'redaction.context':z.strictObject({document:documentId}),
  'redaction.save':z.strictObject({document:documentId,
    terms:z.array(z.strictObject({text:text(500).min(2),category:z.enum(redactionCategories),reason:text(300).default('')})).max(300),
    pdf_method:z.enum(['pages_as_images']).optional(),note:text(1000).default('')}),
  'deviation.context':z.strictObject({document:documentId}),
  'deviation.save':z.strictObject({document:documentId,
    deviations:z.array(z.strictObject({section:text(200).default(''),template_text:text(4000).default(''),change:text(4000).min(1),reason:text(2000).min(1)})).max(300),
    note:text(1000).default('')}),
  'deviation.file':z.strictObject({document:documentId,n:z.int().positive().optional()}),
  'redaction.file':z.strictObject({document:documentId,n:z.int().positive().optional()}),
  'redaction.read':z.strictObject({document:documentId,n:z.int().positive().optional(),file:z.boolean().optional()}),
  'redaction.comment':z.strictObject({document:documentId,n:z.int().positive(),text:text(4000).min(1),quote:text(2000).optional()}),
  'version.restore':z.strictObject({deliverable,n:z.int().positive(),base:z.int().positive()}),
  // December 2026: a person marks a step done by a person (performer 'person') done, or not done, on the final version.
  'step.signoff':z.strictObject({document:documentId,step:stepId,done:z.boolean().default(true),note:text(500).default('')}),
  // file: the version's Word file comes with the read (VIEW-1, PERF-1: one request opens the document).
  'deliverable.read':z.strictObject({deliverable,n:z.int().positive().optional(),resources:z.boolean().optional(),known:z.int().positive().optional(),file:z.boolean().optional(),facts:z.boolean().optional()}),
  'document.resources':z.strictObject({document:documentId}),
  'comment.create':z.strictObject({deliverable,text:text(4000).min(1),version:z.int().positive(),
    anchor:z.strictObject({section:sectionId.optional(),quote:text(2000).optional(),parts:z.array(z.unknown()).max(20).optional(),region:z.unknown().optional()}).default({}),
    mentions:z.array(z.email()).max(20).default([])}),
  // A reply to a thread (number), or to a checklist item or a Source QC fact (check: C01, P02, S03, F<fact index>), which
  // gets its thread on the first reply.
  'thread.reply':z.strictObject({deliverable,number:z.int().positive().optional(),check:z.string().regex(/^([CPS][0-9][0-9.]{0,9}|F[0-9]{1,4})$/).optional(),
    text:text(4000).min(1),mentions:z.array(z.email()).max(20).default([]),
    // RUN-19: a person's answer that applies to the whole project (stored in planning.answers, given to every later step).
    project:z.boolean().default(false)}).refine(x=>!!x.number!==!!x.check,'give either number or check'),
  // People edit their own comments and replies (not the assistant's findings).
  'comment.edit':z.strictObject({deliverable,number:z.int().positive(),text:text(4000).min(1)}),
  'reply.edit':z.strictObject({deliverable,number:z.int().positive(),reply:z.int().positive(),text:text(4000).min(1)}),
  'thread.resolve':z.strictObject({deliverable,number:z.int().positive()}),
  'thread.reopen':z.strictObject({deliverable,number:z.int().positive()}),
  // Continue a paused or failed run (RUN-8, RUN-11): clears a failure so the run is offered again.
  'run.continue':z.strictObject({document:documentId}),
  // BOARD-6: a document decided as not required (with the reason), or required again (reason null).
  'document.requirement':z.strictObject({document:documentId,not_required:text(500).min(1).nullable()}),
  // VER-2: every checkpoint of a document, run by run.
  'document.history':z.strictObject({document:documentId}),
  'revision.request':z.strictObject({deliverable,n:z.int().positive()}),
  // REV-8: Changes since vN: the final versions of two runs (to: the current one by default), section by section.
  'version.facts':z.strictObject({deliverable,n:z.int().positive()}),
  'version.compare':z.strictObject({document:documentId,from:z.int().positive(),to:z.int().positive().optional()}),
  'revision.cancel':z.strictObject({deliverable}),
  // Going ahead with an unapproved reference: for one document, or (no document) for every adapted document of the run.
  'reference.use':z.strictObject({document:documentId.optional(),use:z.enum(['latest','ask']).default('latest')}),
  'approval.create':z.strictObject({deliverable,n:z.int().positive()}),
  'resource.record':z.strictObject({category:z.enum(['source','template']),name,type:text(100).min(1),version:text(50).default(''),doc_date:text(40).default(''),
    notes:text(2000).default(''),link:z.url().refine(u=>/^https?:/.test(u),'must be http or https').optional(),
    scope:z.record(z.string(),z.unknown()).default({}),attach_to_project:z.boolean().default(true),
    // The source itself, when the assistant has it: the file a user gave it, and/or text (stored, searchable and quotable).
    ...sourceContent}).superRefine(partsCheck),
  // Adds the original file or text (in parts) to a source that has been recorded already.
  'resource.complete':z.strictObject({resource:uuid,notes:text(2000).optional(),...sourceContent})
    .superRefine(partsCheck).refine(v=>v.file||v.text,'send the file, the text, or both'),
  'resources.set':z.strictObject({resources:z.array(uuid).max(500)}),
  'resource.upload':z.strictObject({resource:uuid,name:text(255).min(1),mime:text(200).default(''),content_base64:z.string().min(1).max(36_000_000)}),
  'source.search':z.strictObject({query:text(500).min(2),resource:uuid.optional(),document:documentId.optional(),limit:z.int().min(1).max(20).default(8)}),
  'source.read':z.strictObject({resource:uuid,from:z.int().positive().default(1),count:z.int().min(1).max(20).default(5)}),
  'version.file':z.strictObject({deliverable,n:z.int().positive().optional()}),
  'resource.list':z.strictObject({category:z.enum(['source','template'])}),
  'resource.update':z.strictObject({id:uuid,name:name.optional(),type:text(100).min(1).optional(),version:text(50).optional(),doc_date:text(40).optional(),notes:text(2000).optional(),
    link:z.url().refine(u=>/^https?:/.test(u),'must be http or https').optional()}),
  'resource.file':z.strictObject({id:uuid}),
  'preferences.save':z.strictObject(Object.fromEntries(['draft','finding','comment','invite','approval','source'].map(k=>[k,z.boolean().optional()]))),
  'step.context':z.strictObject({deliverable:deliverable.optional(),revise:z.boolean().default(false),full:z.boolean().default(false)}),
  // Round 13: start or resume the run (save_ctis action start_run); resume clears a Failed run first.
  'run.start':z.strictObject({deliverable:deliverable.optional(),resume:z.boolean().default(false)}),
  'catalog.planning':z.strictObject({countries:z.array(country).max(30).default([]),submission_type:text(200).default('')}),
  'catalog.search':z.strictObject({query:text(200).default(''),category:z.enum(['planning','content','styling','workflow']).optional(),country:country.optional(),language:z.string().regex(/^[a-z]{2}$/).optional(),code:text(80).optional()}),
  'catalog.item':z.strictObject({id:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/)}),
  'document.resources.set':z.strictObject({document:documentId,add:z.array(uuid).max(200).default([]),remove:z.array(uuid).max(200).default([])}),
  'share.create':z.strictObject({email:z.email(),scope:z.enum(['project','document','deliverable']),document:documentId.optional(),step:stepId.optional(),role:z.enum(['commenter','editor'])}),
  'share.update':z.strictObject({id:uuid,role:z.enum(['commenter','editor'])}),
  'share.revoke':z.strictObject({id:uuid}),
  'logs':z.strictObject({before:z.int().positive().optional(),limit:z.int().min(1).max(100).default(50)}),
  // An assistant's call that did not run or failed (mcp/tools.mjs): which tool, at which stage, and why. Never file contents.
  'failure.record':z.strictObject({tool:text(80).min(1),stage:z.enum(['context','arguments','attachment','request']),status:z.int().min(100).max(599),
    error:text(500).default(''),target:text(120).optional(),details:z.record(z.string().max(40),z.union([z.string().max(300),z.number(),z.boolean(),z.null()])).default({})})
}

export const splitDeliverable=code=>{const i=code.indexOf('-');return [code.slice(0,i),code.slice(i+1)]}

// A plan document's filename (catalog/planning/naming.md): <code>[_<variant>]_<country>_<language>. It never carries the
// study code, so files keep their names when a provisional code (TRIAL-1) becomes the real one: a study-code prefix the
// assistant adds anyway is removed, and a missing filename is made from the document's code.
export function planFilename(d,studyCode=''){
  const made=[d.code||d.name,d.variant,d.country,d.language].filter(Boolean).join('_').replace(/\s+/g,'-').replace(/[^A-Za-z0-9_.-]/g,'')
  let f=String(d.filename??'').trim().replace(/\s+/g,'_')
  // Anything before the document code (EX101_, DRAFT_1_, Trial-1_) is a study-code prefix.
  const at=d.code?f.toLowerCase().indexOf('_'+d.code.toLowerCase()):-1
  if(d.code&&f.toLowerCase().startsWith(d.code.toLowerCase()))return f
  if(at>=0&&(f.length===at+1+d.code.length||/[_.]/.test(f[at+1+d.code.length])))f=f.slice(at+1)
  else{
    const squash=t=>String(t).toLowerCase().replace(/[^a-z0-9]/g,''),prefix=/^([^_]+)_(.+)$/.exec(f)
    if(prefix&&(squash(prefix[1])&&squash(prefix[1])===squash(studyCode)||/^(draft|trial)-?\d+$/i.test(prefix[1])))f=prefix[2]
  }
  return f||made
}
