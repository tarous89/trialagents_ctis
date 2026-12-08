// The bundle get_ctis_step returns (docs/MCP.md §4): everything one step needs, from the server, never from chat history.
import {createHash} from 'node:crypto'
import {cell,documentStatuses,nextStep,referenceOf,referenceDecided,applicableSteps,needsRedaction,runInfo,openRevision} from './status.mjs'
import {effectiveResources} from './board.mjs'
import {sourceStates} from './sources.mjs'

const outputs={
  draft:'save_ctis action save_version with content (all sections, ids from the content template, everything missing marked [[...]]), a one-line note, and findings only for what a person must supply or decide. No claims: Source QC adds the evidence.',
  checklist:'save_ctis action save_version with the corrected document (every fix you could make applied; nothing about the checklist inside the document), checks (a result for every checklist item, with section; fact comparisons as source_qc), a one-line note of what you corrected, and findings only where a person must act (missing, conflict, decision; usually none).',
  qc:'save_ctis action save_version with the corrected document (every fact that differs from a clear source corrected), a claim for every fact (text: the exact words in the document; kind source with resource and passage, the quote if you have it; or standard, user, site, blank), a one-line note of what you corrected, and findings only where a person must act (usually none).',
  style:'save_ctis action save_version with the final content and fill (a value for each slot; choices with one of their values). The server writes the Word file and reports required slots left empty.',
  team:'save_ctis action save_version with a review summary as content and findings for each point a person must act on.',
  guide:'save_ctis action save_version with the content checked against the internal guidelines, and findings for deviations.',
  custom:'save_ctis action save_version with the result of the step as content, and findings for what needs a person. Choose the review sidebar that fits the step (the step\'s view, when the plan set one): checks with an id and a label each for a checklist, claims for facts checked against sources (Source QC), or only findings for comments.'
}

const threadSql=`SELECT t.number,t.kind,t.category,t.severity,t.version_n,t.anchor,t.text,t.actor_name,t.source,
    coalesce((SELECT json_agg(json_build_object('text',r.text,'by',r.actor_name,'source',r.source) ORDER BY r.id) FROM ctis.thread_reply r WHERE r.thread_id=t.id),'[]') AS replies
  FROM ctis.thread t WHERE t.project_id=$1 AND t.document_id=$2 AND t.step_id=$3 AND t.status='open' ORDER BY t.number`

// Findings and comments a person resolved on this document (any step up to this one): ignored, not requests. The
// assistant gets them so it does not raise them again or ask about them (scope 0.1.22 §8). Newest first, at most 30.
const resolvedSql=`SELECT t.step_id,t.number,t.kind,t.category,t.text,t.anchor,t.key,t.resolved_at,
    (SELECT r.text FROM ctis.thread_reply r WHERE r.thread_id=t.id ORDER BY r.id DESC LIMIT 1) AS last_reply
  FROM ctis.thread t WHERE t.project_id=$1 AND t.document_id=$2 AND t.step_id=ANY($3::text[]) AND t.status='resolved'
    AND coalesce(t.resolved_source,'web') NOT IN ('system','assistant','Claude','ChatGPT')
  ORDER BY t.resolved_at DESC NULLS LAST LIMIT 30`
export const resolvedRule='Each item in resolved_by_people was resolved by a person without asking for a change: treat it as ignored. Do not raise it again (as a finding or a comment), do not ask the user about it, and do not answer it. Where it asked for information or a decision, keep the default or standard wording (the content template\'s, or the option you recommended); where only the user could supply a detail (a name, a date, a site or contact detail), leave the blank as [[...]] in place. Where it suggested a change, leave that text as it is.'

const itemText=i=>i&&{id:i.id,name:i.name,version:i.version,text:i.body}

const digest=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex').slice(0,16)

// The stop summary as the assistant reports it (RUN-2, RUN-12): nothing waits for a person, so it lists what a person can now do.
function stopText(s){
  const list=(label,xs)=>xs.length?label+' ('+xs.join(', ')+')':null
  const parts=[list('ready for review: the user reviews and approves them in TrialAgents CTIS, or asks for a revision',s.readyForReview),
    list('revision requested',s.revisionRequested),
    s.failed.length?'failed after three refused saves ('+s.failed.map(f=>f.deliverable+(f.reason?': '+f.reason:'')).join('; ')+'; when the user asks you to resume, call save_ctis action start_run with resume: true, then get_ctis_step)':null,
    s.needsSource.length?'waiting for a supplied source ('+s.needsSource.map(n=>n.document+' needs '+n.source).join(', ')+')':null,
    list('supplied documents still to be supplied: the user uploads the file in the workspace, gives it to you, or confirms it is held outside TrialAgents CTIS',s.toBeSupplied),
    list('outdated, because a document they were compared with has a newer version',s.outdated),
    list('approved documents that can now get a redacted version for publication; redact only when the user asks or clicks Redact',s.toRedact)].filter(Boolean)
  return 'Nothing left to run. Tell the user in a few lines: '+(parts.length?parts.join('; '):'every document is approved')+'. Name the open comments on each version only by count; they are in the workspace.'
}

export async function stepContext({q,project,board,catalog,deliverable,revise=false,canRun,full=false,answers=[],factSheets=async()=>[]}){
  let code=deliverable
  if(!code){
    const n=nextStep(board)
    if(n.stop)return {stop:true,summary:n.summary,next:stopText(n.summary)}
    code=n.deliverable
    // A revision the user asked for in the workspace: the context of a revision.
    if(n.revise)revise=true
  }
  let [docId,stepId]=code.split('-')
  const doc=board.documents.find(d=>d.id===docId)
  if(!doc||!board.steps.some(s=>s.id===stepId))throw Object.assign(new Error('Deliverable '+code+' is not in the plan'),{status:404})
  const info=runInfo(board,docId)
  // A revision is a whole new run from the document's first step (REV-4): asked for on any step, it starts there.
  if(revise&&info.steps[0]&&stepId!==info.steps[0]&&!info.inProgress){stepId=info.steps[0];code=docId+'-'+stepId}
  const step=board.steps.find(s=>s.id===stepId)
  const statuses=documentStatuses(board,docId),status=statuses.find(s=>s.step===stepId)
  if(status.status==='not_applicable')throw Object.assign(new Error(code+' is not part of the plan for this document'),{status:409})
  const idx=info.steps.indexOf(stepId),prevStep=info.steps[idx-1],firstStep=idx===0
  // The run this step belongs to: the first step starts the next run unless the run in progress has already saved it.
  const run=firstStep&&!(info.inProgress&&info.inRun.has(stepId))?info.top+1:Math.max(info.latest,1)
  const versionOf=async(stepCode,n)=>n?(await q('SELECT n,run,content,claims,fill,note,facts,created_at FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,docId,stepCode,n]))[0]:null
  const current=await versionOf(stepId,board.current.get(cell(docId,stepId))?.n)
  // The input: the step before this one in the same run; a revision's first step works on the version under revision.
  const final=info.complete?await versionOf(info.last,board.current.get(cell(docId,info.last))?.n):null
  const input=prevStep?await versionOf(prevStep,info.inRun.get(prevStep)):null
  if(revise&&!final)throw Object.assign(new Error(docId+' has no finished version to revise yet'),{status:409})
  const cat=catalog.forDeliverable(doc,step.type,{submission_type:project.submission_type})
  const sourceRule=doc.source_rule??catalog.sourceRule(doc,{submission_type:project.submission_type})
  // Comments belong to the document's version (VER-3): a revision answers all the open ones; another step sees its own
  // and, as earlier_issues, the open ones on the steps before it in this run.
  const stepThreads=async s=>(await q(threadSql,[project.id,docId,s])).map(t=>({deliverable:docId+'-'+s,...t}))
  const threads=revise?(await Promise.all(info.steps.map(stepThreads))).flat():await stepThreads(stepId)
  const resolvedRows=await q(resolvedSql,[project.id,docId,revise?info.steps:info.steps.slice(0,Math.max(idx,0)+1)])
  const since=final?.created_at??current?.created_at
  const resolved=resolvedRows.map(t=>({deliverable:docId+'-'+t.step_id,number:t.number,kind:t.kind,category:t.category,text:t.text,
    ...(t.anchor?.section?{section:t.anchor.section}:{}),...(t.anchor?.quote?{quote:t.anchor.quote}:{}),...(t.key?{key:t.key}:{}),...(t.last_reply?{last_reply:t.last_reply}:{}),
    ...(since&&t.resolved_at&&new Date(t.resolved_at)>new Date(since)?{since_current_version:true}:{})}))
  const resources=await effectiveResources(q,project.id,docId),states=await sourceStates(q,resources.map(r=>r.id))
  const earlier=[]
  if(!revise)for(const s of info.steps.slice(0,Math.max(idx,0))){
    const open=(await q(threadSql,[project.id,docId,s])).map(t=>({number:t.number,category:t.category,severity:t.severity,text:t.text}))
    if(open.length)earlier.push({deliverable:docId+'-'+s,open})
  }
  let revision=null
  if(revise){
    const rq=openRevision(board,docId)
    const [snap]=await q('SELECT resources FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,docId,info.last,final.n])
    const was=new Set(snap.resources.map(r=>r.id)),now=new Set(resources.map(r=>r.id))
    revision={version:'v'+info.complete,new_version:'v'+run,requested_by:rq?.by??null,open_threads:threads.filter(t=>t.severity!=='flagged').length,flagged:threads.filter(t=>t.severity==='flagged').length,
      resolved_since_version:resolved.filter(t=>t.since_current_version).length,
      added:resources.filter(r=>!was.has(r.id)).map(r=>({id:r.id,name:r.name,version:r.version})),
      removed:snap.resources.filter(r=>!now.has(r.id)).map(r=>({id:r.id,name:r.name,version:r.version}))}
  }
  const workflow=[...(revise?catalog.workflow('revision'):[]),...cat.workflow].map(itemText)
  // Adapted documents: the reference document's approved version (or its latest, marked not approved) for the first step.
  const ref=referenceOf(board,docId)
  let reference=null
  if(ref&&firstStep){
    const use=ref.approved??ref.latest
    const v=use&&(await q('SELECT n,content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,ref.document,use.step,use.n]))[0]
    const used=current&&(await q('SELECT reference FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,docId,stepId,current.n]))[0]?.reference
    const refDoc=board.documents.find(d=>d.id===ref.document)
    reference={document:ref.document,name:ref.name,country:refDoc.country,language:refDoc.language,approved:!!ref.approved,
      version:use?{deliverable:ref.document+'-'+use.step,n:use.n}:null,content:v?.content??null,used_for_current:used??null,
      // RUN-20: no pause. The version gets a non-blocking comment naming the reference version, unless the user chose to go ahead.
      ...(!ref.approved?{note:'Not approved yet: draft from this version. The saved version gets a non-blocking comment naming it'+(referenceDecided(board,docId)?' (left out: the user chose to go ahead)':'')+'.'}:{})}
  }
  const base=current?.n??0
  // RUN-16: within a run, the content template and the source manifest are sent in full at the first step only; later
  // steps name them by digest (the same digest means the same text). full: true sends them again.
  const short=!firstStep&&!full&&!revise
  const tpl=cat.content_template
  const sources=resources.map(r=>{const st=states.get(r.id);return {id:r.id,category:r.category,name:r.name,type:r.type,version:r.version,searchable:!!st&&st.text!=='no_text',
    original:st?.original??(r.file_mode==='stored'?'stored':'pending'),...(st?.note?{text:st.text,note:st.note}:{})}})
  const sheets=step.type==='checklist'?await factSheets(docId):null
  const projectAnswers=(answers??[]).filter(a=>a&&a.text)
  return {
    deliverable:code,project:project.id,run,version:'v'+run,
    document:{id:doc.id,name:doc.name,code:doc.code,variant:doc.variant,part:doc.part,country:doc.country,language:doc.language,filename:doc.filename,
      population:(project.planning?.populations??[]).find(p=>p.id===doc.population)??null,based_on:doc.based_on??null,
      supplied:!!doc.supplied,published:needsRedaction(doc),
      // P1-1, P1-3: a generate_if_missing document is drafted only while the sponsor gives none; their file replaces it.
      ...(sourceRule?{source_rule:sourceRule}:{}),
      ...(sourceRule==='generate_if_missing'?{if_supplied:'If the user gives the sponsor\'s own file for this document, record it with supply_document instead of drafting: the drafted versions move to History.'}:{})},
    // P1-4: the cover letter writes the reason of every document the plan marks Not required.
    ...(doc.code==='B1_cover-letter'?{not_required:notRequiredOf(board,doc.id)}:{}),
    planning:{part1_scope:project.planning?.part1_scope??null,reference_package:project.planning?.reference_package??null,format_choice:project.planning?.format_choice??null},
    reference,
    step:{id:step.id,type:step.type,name:step.name,instruction:step.instruction,index:idx+1,of:info.steps.length,...(step.type==='custom'&&step.review_view?{view:step.review_view}:{})},
    status:status.status,base,earlier_issues:earlier,...(revise?{revise:true}:{}),
    instructions:workflow,
    // A revision answers comments on the current version: the content template's full text (up to 80 KB for a consent
    // form) is left out, so the call that brings the comments stays small and quick; it is one read away if a comment needs
    // it. So is the styling guide, except in the Style step, which fills the Word fields.
    content_template:tpl?{id:tpl.id,name:tpl.name,version:tpl.version,digest:digest(tpl.body),
      ...(revise?{text_left_out:'Not needed to answer comments. If a comment needs the template\'s wording, read it with read_ctis what: catalog_item, id '+tpl.id+'.'}
        :short?{text_left_out:'Sent at '+docId+'-'+info.steps[0]+' of this run (same digest). Call get_ctis_step with full: true if you no longer have it.'}
        :{text:tpl.body,checklist:tpl.parsed.checklist})}:null,
    ...(revise||short?{}:{planning_checklist:cat.planning_checklist}),
    styling:revise&&step.type!=='style'&&cat.styling?{id:cat.styling.id,version:cat.styling.version,kind:cat.styling.kind}:cat.styling,
    input:revise?(final?{deliverable:docId+'-'+info.last,version:'v'+info.complete,...final}:null):input?{deliverable:docId+'-'+prevStep,...input}:null,
    current:current??null,
    // A stored scan is not searchable: its note says what to ask the user for (text-based PDF, Word file or pasted text).
    // original: pending while only an extract or pasted text is stored; ask for the file only if this step needs it.
    ...(short?{sources_digest:digest(sources),sources_left_out:'The source list is unchanged since '+docId+'-'+info.steps[0]+' when the digest matches. Call get_ctis_step with full: true to have it again.'}
      :{sources,sources_digest:digest(sources)}),
    threads,revision,
    // RUN-15: the fact sheets of the documents already finished, to compare (differences are comments, input_required).
    ...(sheets?{fact_sheets:sheets}:{}),
    // RUN-19: answers a person gave for the whole project. Apply them; do not ask again.
    ...(projectAnswers.length?{project_answers:projectAnswers}:{}),
    ...(resolved.length?{resolved_by_people:resolved,resolved_rule:resolvedRule}:{}),
    output:revise?'save_ctis action save_version with base '+base+' and changes against '+docId+' v'+info.complete+' (only the changed sections), and addressed (each open comment you answered, with its deliverable and a one-line reply). Comments a person resolved are ignored (resolved_rule). If nothing needs to change, send changes with no sections: the request is closed without a new version and the run moves on.'
      :outputs[step.type]+(prevStep&&step.type!=='style'?' You may send changes (only the sections you changed) instead of the full content: the server applies them to '+docId+'-'+prevStep+'.':'')
        +(step.type==='qc'?' Also send facts: the fact sheet of this document (names, dates, visit_schedule, contacts, compensation, insurance), each fact with its label, value and section.':'')
        +(step.type==='checklist'&&sheets?.length?' Compare this document with fact_sheets: each difference is a finding (conflict, input_required), naming the other document. Send compared: the ids of the fact sheets you actually used (a difference raised, or a fact taken from one); only those make this document Outdated when they change.':''),
    next:!canRun?'You can work on this deliverable, but only the owner or a project editor can run the rest of the plan.'
      :prevStep&&!info.inRun.has(prevStep)?'Run '+docId+'-'+prevStep+' first: '+code+' works on its output.'
      :revise?'Save with base '+base+'. The result names the next step of this revision: follow it without waiting for the user.'
      :'Do the work, then save with save_ctis (action save_version, deliverable '+code+', base '+base+'). Nothing a person must answer stops the run: assume the standard default or leave a [[...]] placeholder, raise it as a finding, and go on. The result says what to run next: follow it without waiting for the user.'
  }
}

// P1-4: the plan's documents decided as Not required, with the reason, for the cover letter (Part I first, in plan order).
export function notRequiredOf(board,exceptId){
  return board.documents.filter(d=>d.not_required&&d.id!==exceptId).sort((a,b)=>(a.part==='I'?0:1)-(b.part==='I'?0:1)||a.position-b.position)
    .map(d=>({document:d.id,code:d.code,variant:d.variant,name:d.name,part:d.part,country:d.country,reason:d.not_required}))
}
