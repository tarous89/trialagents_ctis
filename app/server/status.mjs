// Statuses are derived from the stored plan, versions (with their runs), threads, approvals and the run state. Only the
// run state (ctis.run_state) is stored for them. See docs/TECHNICAL.md §2 and docs/scope-single-final-deliverable.md §3, §5.

import {publishedByDefault} from './rules.mjs'

// Step cells (BOARD-1): not applicable, not started, running (the step a live run works on), done.
export const NOT_APPLICABLE='not_applicable',NOT_STARTED='not_started',RUNNING='running',DONE='done'
// A step done by a person (performer 'person'), once the final version is ready and until a person marks it done.
export const TO_DO='to_do'
// The final column of a generated document; supplied and not required documents have their own (finalStatus).
export const APPROVED='approved',READY_FOR_REVIEW='ready_for_review',REVISION_REQUESTED='revision_requested',
  REVISION_RUNNING='revision_running',PAUSED='paused',FAILED='failed',NEEDS_SOURCE='needs_source',
  TO_BE_SUPPLIED='to_be_supplied',SUPPLIED='supplied',HELD_OUTSIDE='held_outside',NOT_REQUIRED='not_required'
// RUN-7: a run touched (a step context read or a save) under 10 minutes ago is Running; older, Paused.
export const PAUSE_MS=10*60*1000
export const cell=(document,step)=>document+'|'+step

// board: {documents, steps, countries, na:Set, current:Map, versions:Map, runState:Map, issues:Map, flagged:Map,
//   approvals:Map, revisions:[], now}
//  current:  cell -> latest version {n, run, basis, reference, supplied, compared}
//  versions: document -> [{step, n, run}]          runState: document -> {run, step_id, at, refused, failed, reason}
//  issues:   cell -> open blocking threads (input_required)   flagged: cell -> open non-blocking threads
//  approvals: document -> [{step, n}] oldest first    revisions: [{document, step, n, run}] open requests, oldest first

// The steps the assistant runs on a document. A step done by a person (December 2026) is not run: it is done on the final
// version and marked done in the view (personSteps, ctis.step_signoff).
export const byPerson=s=>s?.performer==='person'
export function applicableSteps(board,documentId){
  return board.steps.filter(s=>!s.paused&&!byPerson(s)&&!board.na.has(cell(documentId,s.id)))
}
export function personSteps(board,documentId){
  return board.steps.filter(s=>!s.paused&&byPerson(s)&&!board.na.has(cell(documentId,s.id)))
}
// Who marked a person's step done on a run, if anyone: {by, at, note}.
export const signoffOf=(board,documentId,stepId,run)=>run?board.signoffs?.get(cell(documentId,stepId))?.find(x=>x.run===run)??null:null
const docOf=(board,id)=>board.documents.find(d=>d.id===id)
// The run of one step version.
export const runOf=(board,documentId,step,n)=>board.versions?.get(documentId)?.find(v=>v.step===step&&v.n===n)?.run??null
// Documents the assistant generates: not supplied by the sponsor, not decided as not required (BOARD-5, BOARD-6).
export const generated=d=>!!d&&!d.supplied&&!d.not_required

// Where a document's runs stand: the latest run, the latest complete run (its last applicable step saved), the steps the
// latest run has saved, and the step a run in progress needs next (after the furthest step it saved).
export function runInfo(board,documentId){
  const steps=applicableSteps(board,documentId).map(s=>s.id),last=steps.at(-1)
  // REV-11: a cancelled run keeps its checkpoints (History) but is not the run in progress; the next run takes the next
  // number (top+1).
  const all=board.versions?.get(documentId)??[],cancelled=board.cancelled?.get(documentId)
  const list=cancelled?all.filter(v=>!cancelled.has(v.run)):all
  const top=Math.max(0,...all.map(v=>v.run??0))
  const latest=Math.max(0,...list.map(v=>v.run??0))
  const complete=last?Math.max(0,...list.filter(v=>v.step===last).map(v=>v.run??0)):0
  const inRun=new Map();for(const v of list)if(v.run===latest&&(inRun.get(v.step)??0)<v.n)inRun.set(v.step,v.n)
  const inProgress=latest>complete
  const furthest=Math.max(-1,...steps.map((s,i)=>inRun.has(s)?i:-1))
  const next=inProgress?steps[furthest+1]??null:null
  // Each step's latest version outside cancelled runs (what the step cells show).
  const shown=new Map();for(const v of list)if((shown.get(v.step)?.n??0)<v.n)shown.set(v.step,{n:v.n,run:v.run})
  return {steps,last,latest,complete,inRun,inProgress,next,top,shown}
}
// The run state, if it belongs to the document's current or next run: fresh (Running), stale (Paused) or failed.
export function runState(board,documentId,info=runInfo(board,documentId)){
  const st=board.runState?.get(documentId)
  if(!st||st.run<info.latest||(st.run>info.top+1)||board.cancelled?.get(documentId)?.has(st.run))return null
  const fresh=(board.now??Date.now())-new Date(st.at).getTime()<PAUSE_MS
  return {run:st.run,step:st.step_id,at:st.at,fresh,failed:!!st.failed,refused:st.refused??0,reason:st.reason||''}
}

// Since runs, a step's input is always the step before it in the same run, so "Source changed" no longer occurs within a
// document (VER-6). Kept for callers; always false.
export const sourceChanged=()=>false

// The reference document a document is adapted from (based_on): its approved final version, if any, and its latest
// version of the last applicable step.
export function referenceOf(board,documentId){
  const doc=docOf(board,documentId),ref=doc?.based_on&&docOf(board,doc.based_on)
  if(!ref)return null
  const last=applicableSteps(board,ref.id).at(-1)
  const approved=last?(board.approvals.get(ref.id)||[]).filter(a=>a.step===last.id).at(-1)??null:null
  const cur=last&&board.current.get(cell(ref.id,last.id))
  return {document:ref.id,name:ref.name,approved:approved&&{step:approved.step,n:approved.n},latest:cur?{step:last.id,n:cur.n}:null}
}

// The user chose to go ahead with an unapproved reference (planning.reference_use): then the version's non-blocking
// comment about the reference is left out (RUN-20).
export function referenceDecided(board,documentId,ref=referenceOf(board,documentId)){
  const use=board.planning?.reference_use??{}
  return !!ref&&(use[documentId]?.reference===ref.document||!!use['*'])
}

// The open revision request of a document, if it still applies: it was asked on the document's latest complete version.
export function openRevision(board,documentId){
  const r=(board.revisions??[]).find(x=>x.document===documentId)
  if(!r)return null
  const info=runInfo(board,documentId),fin=info.last&&board.current.get(cell(documentId,info.last))
  return fin&&(r.run??fin.run)===info.complete&&info.complete>0?r:null
}

// "Reference changed": the first content step was drafted from a reference version that is no longer the approved one.
export function referenceChanged(board,documentId,stepId){
  if(applicableSteps(board,documentId)[0]?.id!==stepId)return false
  const used=board.current.get(cell(documentId,stepId))?.reference,ref=used&&referenceOf(board,documentId)
  if(!ref?.approved)return false
  return !used.approved||used.step!==ref.approved.step||used.n!==ref.approved.n
}

// Open comments of a document across its steps: blocking (input_required) and not (flagged). Nothing stops for them (RUN-2).
export const blockingCount=(board,documentId)=>applicableSteps(board,documentId).reduce((n,s)=>n+(board.issues.get(cell(documentId,s.id))||0),0)
export const flaggedCount=(board,documentId)=>applicableSteps(board,documentId).reduce((n,s)=>n+(board.flagged?.get(cell(documentId,s.id))||0),0)
export const issueCount=(board,documentId,stepId)=>board.issues.get(cell(documentId,stepId))||0

// A supplied document's file on its first step (its current version), or null.
export function suppliedFile(board,documentId){
  const d=docOf(board,documentId),first=d?.supplied&&applicableSteps(board,documentId)[0]
  const cur=first&&board.current.get(cell(documentId,first.id))
  return cur?{step:first.id,n:cur.n,run:cur.run}:null
}
// RUN-18: the documents whose fact sheets the final version used (compared with and relied on) and that have a newer
// version since; not every finished document whose fact sheet was offered.
// P1-3: also when such a document, or the reference it was adapted from (based_on), is now a file the sponsor supplied.
export function outdatedBy(board,documentId,info=runInfo(board,documentId)){
  const fin=info.last&&board.current.get(cell(documentId,info.last))
  if(!fin||fin.run!==info.complete)return []
  const out=[]
  // December 2026: only fact sheets the Checklist used (used: true); an earlier version listed every fact sheet offered.
  for(const c of (fin.compared??[]).filter(x=>x.used)){
    const file=suppliedFile(board,c.document),now=file?file.run:runInfo(board,c.document).complete
    if(now>c.run)out.push({document:c.document,name:docOf(board,c.document)?.name??c.document,compared:c.run,now,...(file?{supplied:true}:{})})
  }
  const d=docOf(board,documentId),file=d?.based_on&&suppliedFile(board,d.based_on)
  const used=file&&info.steps[0]&&board.current.get(cell(documentId,info.steps[0]))?.reference
  if(used&&used.document===d.based_on&&!(used.step===file.step&&used.n===file.n)&&!out.some(o=>o.document===d.based_on))
    out.push({document:d.based_on,name:docOf(board,d.based_on)?.name??d.based_on,compared:runOf(board,d.based_on,used.step,used.n)??used.n,now:file.run,supplied:true})
  return out
}

// Status of every step of one document, in plan order (BOARD-1).
export function documentStatuses(board,documentId){
  const d=docOf(board,documentId),info=runInfo(board,documentId),st=runState(board,documentId,info)
  const applicable=new Set(info.steps),people=new Set(personSteps(board,documentId).map(s=>s.id))
  return board.steps.map(s=>{
    // A step done by a person: on a generated document's latest complete version, To do until a person marks it done.
    if(people.has(s.id)){
      const base={step:s.id,version:null,run:null,person:true}
      if(!generated(d))return {...base,status:NOT_APPLICABLE}
      const off=info.complete&&!info.inProgress?signoffOf(board,documentId,s.id,info.complete):null
      if(off)return {...base,run:info.complete,status:DONE,by:off.by,at:off.at,...(off.note?{note:off.note}:{})}
      return {...base,status:info.complete&&!info.inProgress?TO_DO:NOT_STARTED,...(info.complete?{run:info.complete}:{})}
    }
    const cur=board.cancelled?.get(documentId)?info.shown.get(s.id):board.current.get(cell(documentId,s.id))
    const base={step:s.id,version:cur?.n??null,run:cur?.run??null,...(referenceChanged(board,documentId,s.id)?{referenceChanged:true}:{})}
    if(!applicable.has(s.id)||d?.not_required)return {...base,status:NOT_APPLICABLE}
    // A supplied document: its file is recorded on its first step; no step runs on it (BOARD-5).
    if(d?.supplied)return {...base,status:s.id===info.steps[0]?(cur?DONE:NOT_STARTED):NOT_APPLICABLE}
    if(info.latest&&(!info.inProgress||info.inRun.has(s.id)))
      return {...base,status:DONE,...(info.inProgress?{version:info.inRun.get(s.id),run:info.latest}:{})}
    const working=st&&st.fresh&&!st.failed&&st.step===s.id
    // BOARD-4: during a run the step cells show that run; an earlier run's version of a step not reached yet is in History.
    return {...base,version:null,run:null,status:working?RUNNING:NOT_STARTED}
  })
}

// A generated document whose required source (based_on) is a supplied document still to be supplied (RUN-12).
export function needsSource(board,d){
  const ref=d?.based_on&&docOf(board,d.based_on)
  if(!ref?.supplied)return null
  const first=applicableSteps(board,ref.id)[0]
  return first&&!board.current.get(cell(ref.id,first.id))?ref.id:null
}

// The final column (BOARD-1, §5).
export function finalStatus(board,documentId){
  const d=docOf(board,documentId),info=runInfo(board,documentId),last=info.last
  if(d?.not_required)return {status:NOT_REQUIRED,reason:d.not_required,step:null}
  if(!last)return {status:NOT_STARTED,step:null}
  const approvals=board.approvals.get(documentId)||[]
  if(d?.supplied){
    const first=info.steps[0],cur=board.current.get(cell(documentId,first))
    if(!cur)return {status:TO_BE_SUPPLIED,step:first}
    // Before BOARD-5 a supplied file was approved on its Checklist, a checkpoint of the same run (VER-7): that approval
    // still holds for the file it was given on.
    const ok=approvals.at(-1),okRun=ok&&(ok.step===first?(ok.n===cur.n?cur.run:null):runOf(board,documentId,ok.step,ok.n))
    if(ok&&okRun!=null&&okRun===cur.run)return {status:APPROVED,step:first,version:cur.n,run:cur.run,supplied:true}
    return {status:cur.supplied?.held_outside?HELD_OUTSIDE:SUPPLIED,step:first,version:cur.n,run:cur.run}
  }
  const st=runState(board,documentId,info),fin=info.complete?board.current.get(cell(documentId,last)):null
  const counts={open:blockingCount(board,documentId)+flaggedCount(board,documentId),blocking:blockingCount(board,documentId)}
  const prev=fin?{version:fin.n,run:info.complete}:{}
  // A run in progress (saved steps of a run not finished), or one just started (its first step context read).
  const starting=st&&st.run>info.top&&(st.fresh||st.failed)
  if(info.inProgress||starting){
    const run=info.inProgress?info.latest:st.run
    const status=st?.failed?FAILED:st?.fresh?(info.complete?REVISION_RUNNING:RUNNING):PAUSED
    return {status,step:last,...prev,running:{run,step:st?.step??info.next,at:st?.at??null},...(st?.failed?{reason:st.reason}:{}),...counts}
  }
  if(!info.latest){const src=needsSource(board,d);return src?{status:NEEDS_SOURCE,step:last,source:src}:{status:NOT_STARTED,step:last}}
  const outdated=outdatedBy(board,documentId,info)
  // "Reference changed" and "Outdated" sit next to each other on the final version (RUN-18).
  const extra={...counts,...(outdated.length?{outdated}:{}),...(referenceChanged(board,documentId,info.steps[0])?{reference_changed:true}:{})}
  const ok=approvals.filter(a=>a.step===last).at(-1),approved=!!ok&&ok.n===fin.n
  // A revision asked for on an approved version: the request shows; the approval stays on vN until vN+1 is approved (REV-12).
  if(openRevision(board,documentId))return {status:REVISION_REQUESTED,step:last,...prev,...extra,...(approved?{approved:true}:{})}
  if(approved)return {status:APPROVED,step:last,...prev,...extra}
  return {status:READY_FOR_REVIEW,step:last,...prev,...extra}
}

// Approval is the owner's click on the latest complete version (the last applicable step's). Open blocking comments do
// not prevent it; the view asks to confirm (decision 4, approval.create's confirm).
export function canApprove(board,documentId,stepId,n){
  const d=docOf(board,documentId),info=runInfo(board,documentId)
  const last=d?.supplied?info.steps[0]:info.last
  if(!last||last!==stepId)return 'Only the final version of a document can be approved'
  const cur=board.current.get(cell(documentId,stepId))
  if(!cur||cur.n!==n)return 'Only the current version can be approved'
  if(!d?.supplied&&info.inProgress)return 'A new version of this document is being made. Approve it when it is ready.'
  return null
}

// The redacted version for publication (docs/TECHNICAL.md §12). It is made from the approved final version (or the
// sponsor's supplied file), so it follows approval and needs none of its own: not_published, after_approval, ready (no
// redacted version yet), done (made from that version) or outdated (made from an earlier one).
export const needsRedaction=d=>d.redact??publishedByDefault(d.code)
export function redactionStatus(board,documentId){
  const d=docOf(board,documentId)
  // A document decided as not required is not submitted, so nothing of it is published (BOARD-6).
  if(!d||d.not_required||!needsRedaction(d))return {status:'not_published'}
  const r=board.redactions?.get(documentId)
  // The sponsor's own redacted version, given with the supplied file: done while that supplied file is current.
  if(r?.method==='supplied'){
    const base={n:r.n,version:r.version_n,file:r.file_name??null,mime:r.file_mime??null,supplied:true}
    return board.current.get(cell(documentId,r.step_id))?.n===r.version_n?{status:'done',...base}:{status:'outdated',...base}
  }
  const f=finalStatus(board,documentId)
  // A supplied file is final as the sponsor gave it; a generated document after its approval.
  if(f.status!==APPROVED&&!f.approved&&f.status!==SUPPLIED)return {status:'after_approval'}
  if(!r)return {status:'ready',version:f.version}
  const base={n:r.n,version:r.version_n,file:r.file_name??null,mime:r.file_mime??null}
  // A redaction made from a supplied file's Checklist before BOARD-5 is of the same file when it is of the same run.
  const same=r.step_id===f.step?r.version_n===f.version:d.supplied&&f.run!=null&&runOf(board,documentId,r.step_id,r.version_n)===f.run
  return same?{status:'done',...base}:{status:'outdated',...base,final:f.version}
}

// The deviation statement: only where the document's content template is a required national template (needed).
// Made from the approved final version: after_final, ready, done or outdated (as the redacted version).
export function deviationStatus(board,documentId,needed){
  if(!needed||docOf(board,documentId)?.not_required)return null
  const f=finalStatus(board,documentId)
  if(f.status!==APPROVED&&!f.approved)return {status:'after_final'}
  const r=board.deviations?.get(documentId)
  if(!r)return {status:'ready',version:f.version}
  return r.step_id===f.step&&r.version_n===f.version?{status:'done',n:r.n,version:r.version_n}:{status:'outdated',n:r.n,version:r.version_n,final:f.version}
}

// A supplied document still without its file ("To be supplied"; "Awaiting file" before BOARD-1).
export function toBeSupplied(board,d){
  if(!d.supplied||d.not_required)return false
  const first=applicableSteps(board,d.id)[0]
  return !!first&&!board.current.get(cell(d.id,first.id))
}
export const awaitingFile=toBeSupplied

// Part I first, then the reference package (country and language), then each country in project order, then by position.
export const inReferencePackage=(board,d)=>{const rp=board.planning?.reference_package;return !!rp&&d.part==='II'&&d.country===rp.country&&d.language===rp.language}
export function orderedDocuments(board){
  const rank=d=>d.part==='I'?-2:inReferencePackage(board,d)?-1:(i=>i<0?board.countries.length:i)(board.countries.indexOf(d.country))
  return [...board.documents].sort((a,b)=>rank(a)-rank(b)||a.position-b.position)
}

// The next step the assistant should run, or a stop summary (RUN-1, RUN-2, RUN-5, RUN-12, RUN-17). Nothing a person
// must answer stops a run: it is a comment on the version.
export function nextStep(board,{prefer}={}){
  const docs=orderedDocuments(board),gen=docs.filter(generated)
  const at=(d,step,extra={})=>({deliverable:d.id+'-'+step,document:d.id,step,...extra})
  // 1. A document in the middle of a run finishes first, a failed one only after Continue; after a save, the document
  // just saved goes on (RUN-1).
  for(const d of [...gen.filter(x=>x.id===prefer),...gen.filter(x=>x.id!==prefer)]){
    const info=runInfo(board,d.id),st=runState(board,d.id,info)
    if(info.inProgress&&info.next&&!st?.failed)return at(d,info.next,{run:info.latest})
  }
  // 2. A revision a person asked for comes before the next new document; it is a whole new run from the first step.
  for(const r of board.revisions??[]){
    const d=gen.find(x=>x.id===r.document)
    if(d&&openRevision(board,d.id)){
      const info=runInfo(board,d.id),st=runState(board,d.id,info)
      if(st?.failed&&st.run>info.top)continue
      return at(d,info.steps[0],{revise:true,run:info.top+1})
    }
  }
  const summary={approved:[],readyForReview:[],revisionRequested:[],failed:[],needsSource:[],toBeSupplied:[],toRedact:[],outdated:[]}
  for(const d of docs){
    if(d.not_required)continue
    if(toBeSupplied(board,d)){summary.toBeSupplied.push(d.id);continue}
    const info=runInfo(board,d.id),st=runState(board,d.id,info)
    if(generated(d)&&st?.failed&&(info.inProgress||st.run>info.top)){summary.failed.push({document:d.id,deliverable:d.id+'-'+st.step,reason:st.reason});continue}
    if(generated(d)&&!info.latest&&info.steps.length){
      const src=needsSource(board,d)
      if(src){summary.needsSource.push({document:d.id,source:src});continue}
      return at(d,info.steps[0],{run:1})
    }
    const final=finalStatus(board,d.id)
    if(final.outdated)summary.outdated.push(d.id)
    if(final.status===APPROVED||final.status===SUPPLIED){
      if(['ready','outdated'].includes(redactionStatus(board,d.id).status))summary.toRedact.push(d.id)
      if(final.status===APPROVED)summary.approved.push(d.id)
    }else if(final.status===READY_FOR_REVIEW)summary.readyForReview.push(d.id)
    else if(final.status===REVISION_REQUESTED)summary.revisionRequested.push(d.id)
  }
  return {stop:true,summary}
}

// Stored sources that look like a plan document's own file (the protocol, the IB, …), by the source's type, name and
// file name. A suggestion only: a person or the assistant confirms it by supplying the document with that source.
const looksLike={
  'D1_protocol':/\bprotocol\b(?!.*synopsis)/i,'D1_protocol-synopsis':/synopsis/i,'E1_IB':/investigator.?s brochure|\bIB\b/i,
  'E2_SmPC':/\bsmpc\b|summary of product characteristics/i,'G1_IMPD-Q':/\bimpd\b.*(quality|\bq\b)/i,'G1_IMPD-SE':/\bimpd\b.*(safety|efficacy|\bs-?e\b)/i,
  'F1_MIA':/manufactur\w* (and import )?authori[sz]ation|\bMIA\b/i,'F2_QP-GMP-declaration':/\bQP\b|qualified person/i,
  'I1_scientific-advice':/scientific advice/i,'I2_PIP':/\bPIP\b|paediatric investigation plan/i,'D3_DSMB-charter':/\bDSMB\b|\bDMC\b|data (safety )?monitoring (board|committee)/i,
  'H1_AxMPD':/\baxmpd\b|auxiliary medicinal product dossier/i,'O1_insurance-certificate':/insurance/i
}
export const isRedactedName=t=>/redact/i.test(t??'')
export function sourceMatches(d,r){
  const text=[r.type,r.name,r.file_name].filter(Boolean).join(' · ')
  const re=looksLike[d.code]
  // The CTIS title or filename carries the code (D1_Protocol_…, E1_IB_…); the document's own words must fit too.
  const [prefix,rest='']=String(d.code).split(/_(.*)/s),words=rest.split('-').map(w=>w.replace(/[^A-Za-z0-9]/g,'')).filter(Boolean)
  const coded=new RegExp('(^|[^A-Za-z0-9])'+prefix+'_'+words.join('[-_ ]+'),'i')
  if(r.file_name&&coded.test(r.file_name)&&(!re||re.test(text)))return true
  return !!re&&re.test(text)
}
