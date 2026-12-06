// The bundle get_ctis_step returns (docs/MCP.md §4): everything one step needs, from the server, never from chat history.
import {cell,documentStatuses,nextStep,referenceOf,referenceDecided,applicableSteps,needsRedaction} from './status.mjs'
import {effectiveResources} from './board.mjs'
import {sourceStates} from './sources.mjs'

const outputs={
  draft:'save_ctis action save_version with content (all sections, ids from the content template, everything missing marked [[...]]), a one-line note, and findings only for what a person must supply or decide. No claims: Source QC adds the evidence.',
  checklist:'save_ctis action save_version with the corrected document (every fix you could make applied; nothing about the checklist inside the document), checks (a result for every checklist item, with section; fact comparisons as source_qc), a one-line note of what you corrected, and findings only where a person must act (missing, conflict, decision; usually none).',
  qc:'save_ctis action save_version with the corrected document (every fact that differs from a clear source corrected), a claim for every fact (text: the exact words in the document; kind source with resource and passage, the quote if you have it; or standard, user, site, blank), a one-line note of what you corrected, and findings only where a person must act (usually none).',
  style:'save_ctis action save_version with the final content and fill (a value for each slot; choices with one of their values). The server writes the Word file and reports required slots left empty.',
  team:'save_ctis action save_version with a review summary as content and findings for each point a person must act on.',
  guide:'save_ctis action save_version with the content checked against the internal guidelines, and findings for deviations.',
  custom:'save_ctis action save_version with the result of the step as content, and findings for what needs a person.'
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

export async function stepContext({q,project,board,catalog,deliverable,revise=false,canRun}){
  let code=deliverable
  if(!code){
    const n=nextStep(board)
    if(n.stop)return {stop:true,summary:n.summary,next:'Nothing left to run. Tell the user the summary: which documents await approval (they approve in TrialAgents CTIS), which are blocked, with what needs a person'
      +(n.summary.awaitingFile.length?', which supplied documents still need their file ('+n.summary.awaitingFile.join(', ')+': the user uploads it in the workspace, gives it to you, or confirms it is held outside TrialAgents CTIS)':'')
      +(n.summary.toRedact.length?', and which approved documents can now get a redacted version for publication ('+n.summary.toRedact.join(', ')+'; redact only when the user asks or clicks Redact)':'')+'.'}
    code=n.deliverable
    // A revision the user asked for in the workspace: the context of a revision.
    if(n.revise)revise=true
  }
  const [docId,stepId]=code.split('-')
  const doc=board.documents.find(d=>d.id===docId),step=board.steps.find(s=>s.id===stepId)
  if(!doc||!step)throw Object.assign(new Error('Deliverable '+code+' is not in the plan'),{status:404})
  const statuses=documentStatuses(board,docId),status=statuses.find(s=>s.step===stepId)
  if(status.status==='not_applicable')throw Object.assign(new Error(code+' is not part of the plan for this document'),{status:409})
  const applicable=statuses.filter(s=>s.status!=='not_applicable'),idx=applicable.findIndex(s=>s.step===stepId),prev=applicable[idx-1]
  const versionOf=async(stepCode,n)=>n?(await q('SELECT n,content,claims,fill,note,created_at FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,docId,stepCode,n]))[0]:null
  const current=await versionOf(stepId,board.current.get(cell(docId,stepId))?.n)
  const input=prev?await versionOf(prev.step,prev.version):null
  const cat=catalog.forDeliverable(doc,step.type,{submission_type:project.submission_type})
  const threads=await q(threadSql,[project.id,docId,stepId])
  const resolvedRows=await q(resolvedSql,[project.id,docId,applicable.slice(0,Math.max(idx,0)+1).map(s=>s.step)])
  const resolved=resolvedRows.map(t=>({deliverable:docId+'-'+t.step_id,number:t.number,kind:t.kind,category:t.category,text:t.text,
    ...(t.anchor?.section?{section:t.anchor.section}:{}),...(t.anchor?.quote?{quote:t.anchor.quote}:{}),...(t.key?{key:t.key}:{}),...(t.last_reply?{last_reply:t.last_reply}:{}),
    ...(t.step_id===stepId&&current&&t.resolved_at&&new Date(t.resolved_at)>new Date(current.created_at)?{since_current_version:true}:{})}))
  const resources=await effectiveResources(q,project.id,docId),states=await sourceStates(q,resources.map(r=>r.id))
  // Earlier steps the user moved past keep their open issues visible here, and flagged items (completed later) too.
  const earlier=[]
  for(const s of applicable.slice(0,Math.max(idx,0)).filter(x=>x.status==='action_required'||board.flagged.get(cell(docId,x.step))))
    earlier.push({deliverable:docId+'-'+s.step,continued:s.continued,source_changed:s.sourceChanged,
      open:(await q(threadSql,[project.id,docId,s.step])).map(t=>({number:t.number,category:t.category,severity:t.severity,text:t.text}))})
  let revision=null
  if(revise){
    if(!current)throw Object.assign(new Error('There is no version of '+code+' to revise yet'),{status:409})
    const [snap]=await q('SELECT resources FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,docId,stepId,current.n])
    const was=new Set(snap.resources.map(r=>r.id)),now=new Set(resources.map(r=>r.id))
    revision={version:current.n,open_threads:threads.filter(t=>t.severity!=='flagged').length,flagged:threads.filter(t=>t.severity==='flagged').length,
      resolved_since_version:resolved.filter(t=>t.since_current_version).length,
      added:resources.filter(r=>!was.has(r.id)).map(r=>({id:r.id,name:r.name,version:r.version})),
      removed:snap.resources.filter(r=>!now.has(r.id)).map(r=>({id:r.id,name:r.name,version:r.version})),
      input_changed:status.sourceChanged}
  }
  const workflow=[...(revise?catalog.workflow('revision'):[]),...cat.workflow].map(itemText)
  const blocked=status.blockedBy?docId+'-'+status.blockedBy:null
  // Adapted documents: the reference document's approved version (or its latest, marked not approved) for the first content step and revisions.
  const ref=referenceOf(board,docId),firstStep=applicableSteps(board,docId)[0]?.id===stepId
  let reference=null
  if(ref&&(firstStep||revise)){
    const use=ref.approved??ref.latest
    const v=use&&(await q('SELECT n,content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,ref.document,use.step,use.n]))[0]
    const used=current&&(await q('SELECT reference FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[project.id,docId,stepId,current.n]))[0]?.reference
    const refDoc=board.documents.find(d=>d.id===ref.document)
    reference={document:ref.document,name:ref.name,country:refDoc.country,language:refDoc.language,approved:!!ref.approved,
      version:use?{deliverable:ref.document+'-'+use.step,n:use.n}:null,content:v?.content??null,used_for_current:used??null}
  }
  const unapprovedRef=reference&&!reference.approved&&firstStep&&!current&&!referenceDecided(board,docId)
  const base=current?.n??0
  // A supplied document's first step records the sponsor's file; the assistant never drafts it.
  const supplyStep=doc.supplied&&firstStep
  return {
    deliverable:code,project:project.id,
    document:{id:doc.id,name:doc.name,code:doc.code,variant:doc.variant,part:doc.part,country:doc.country,language:doc.language,filename:doc.filename,
      population:(project.planning?.populations??[]).find(p=>p.id===doc.population)??null,based_on:doc.based_on??null,
      supplied:!!doc.supplied,published:needsRedaction(doc)},
    planning:{part1_scope:project.planning?.part1_scope??null,reference_package:project.planning?.reference_package??null,format_choice:project.planning?.format_choice??null},
    reference,
    step:{id:step.id,type:step.type,name:step.name,instruction:step.instruction},
    status:status.status,base,blocked_by:blocked,earlier_issues:earlier,...(revise?{revise:true}:{}),
    instructions:workflow,
    // A revision changes the sections the comments ask about: the planning checklist (how the plan names and files the
    // document) is not needed, and the checklist is already at the end of the template's text.
    // A revision answers comments on the current version: the content template's full text (up to 80 KB for a consent
    // form) is left out, so the call that brings the comments stays small and quick; it is one read away if a comment needs
    // it. So is the styling guide, except in the Style step, which fills the Word fields.
    content_template:cat.content_template?{id:cat.content_template.id,name:cat.content_template.name,version:cat.content_template.version,
      ...(revise?{text_left_out:'Not needed to answer comments. If a comment needs the template\'s wording, read it with read_ctis what: catalog_item, id '+cat.content_template.id+'.'}
        :{text:cat.content_template.body,checklist:cat.content_template.parsed.checklist})}:null,
    ...(revise?{}:{planning_checklist:cat.planning_checklist}),
    styling:revise&&step.type!=='style'&&cat.styling?{id:cat.styling.id,version:cat.styling.version,kind:cat.styling.kind}:cat.styling,
    input:input?{deliverable:docId+'-'+prev.step,...input}:null,
    current:current??null,
    // A stored scan is not searchable: its note says what to ask the user for (text-based PDF, Word file or pasted text).
    // original: pending while only an extract or pasted text is stored; ask for the file only if this step needs it.
    sources:resources.map(r=>{const st=states.get(r.id);return {id:r.id,category:r.category,name:r.name,type:r.type,version:r.version,searchable:!!st&&st.text!=='no_text',
      original:st?.original??(r.file_mode==='stored'?'stored':'pending'),...(st?.note?{text:st.text,note:st.note}:{})}}),
    threads,revision,
    ...(resolved.length?{resolved_by_people:resolved,resolved_rule:resolvedRule}:{}),
    output:supplyStep?'save_ctis action supply_document with document '+docId+' and one of: file_base64 and file_name (a file the user gave you, if you can read its bytes), resource (a stored source holding the file), or held_outside: true (the user confirms the final file is ready outside TrialAgents CTIS). Add sponsor_version when you know it.'
      // Claims belong to Source QC; a Draft or Checklist revision sends none (as their guides say).
      :revise?'save_ctis action save_version with base '+base+' and changes (only the changed sections)'+(step.type==='qc'?', claims for those sections':'')+', and addressed (each open comment you answered, with a one-line reply). Comments a person resolved are ignored (resolved_rule). If nothing needs to change, send changes with no sections: the request is closed without a new version and the run moves on.'
      :doc.supplied?outputs[step.type]+' This document is supplied by the sponsor: do not rewrite it. Save without content or changes to keep the supplied file as it is, with findings for anything the user must fix in their file (they then supply a new version).'
      :outputs[step.type],
    next:!canRun?'You can work on this deliverable, but only the owner or a project editor can run the rest of the plan.'
      :supplyStep?docId+' ('+doc.name+') is supplied by the sponsor and is not drafted. Ask the user for the final file: they can upload it in the workspace (on this document), give it to you here, or confirm that it is ready and held outside TrialAgents CTIS. Then record it with save_ctis action supply_document. Other documents do not wait for it.'
      :blocked?code+' waits for '+blocked+', which needs action. Tell the user what is unresolved; if they ask to move on anyway, save with continue_past: true (in ChatGPT: ctis_continue_past).'
      :unapprovedRef?code+' is adapted from '+reference.document+' ('+reference.name+'), which is not approved yet'+(reference.version?' (latest '+reference.version.deliverable+' v'+reference.version.n+')':' and has no version yet')+'. Before drafting, ask the user: approve '+reference.document+' first in TrialAgents CTIS, or go ahead with the current version? Going ahead is fine; a later approval of a different version flags this document as Reference changed. If they go ahead, record it with save_ctis action set_reference_use (document '+docId+', or without a document for every adapted document of the run) so you do not ask again, then draft.'
      :revise?'Save with base '+base+', then follow the returned next unless the user asked for this revision only.'
      :'Do the work, then save with save_ctis (action save_version, deliverable '+code+', base '+base+'). The result says what to run next.'
  }
}
