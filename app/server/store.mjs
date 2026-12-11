import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import {check,parse,inputs,splitDeliverable,stepTypes,stepNames,uuid,planFilename,CtisError} from './rules.mjs'
import {redactDocx,redactPdf,redactContent} from './redact.mjs'
import {projectAccess,requireOwner,requireEdit,requireComment,teamActive} from './access.mjs'
import {loadBoard,visibleBoard,effectiveResources} from './board.mjs'
import {cell,documentStatuses,finalStatus,nextStep,canApprove,orderedDocuments,issueCount,flaggedCount,blockingCount,openRevision,referenceOf,referenceDecided,inReferencePackage,applicableSteps,redactionStatus,deviationStatus,awaitingFile,needsRedaction,sourceMatches,isRedactedName,runInfo,runState,generated,suppliedFile,personSteps,signoffOf,APPROVED} from './status.mjs'
import {applyChanges} from './content.mjs'
import {attachUpload,attachText,searchPassages,snippet,storeFile,readFile as readStoredFile,extractText,textState,readableNote,sourceStates,receipt,sha256,kindOf,MAX_FILE_BYTES} from './sources.mjs'
import {currentCatalog,catalogFile,submissionNote} from './catalog.mjs'
import {fillTemplate} from './word.mjs'
import {stepContext,notRequiredOf} from './step-context.mjs'
const DOCX='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const extOf=mime=>mime==='application/pdf'?'.pdf':mime===DOCX?'.docx':'.txt'
const mimeOfKind={pdf:'application/pdf',docx:DOCX,text:'text/plain'}
import {enqueue,link as mailLink,mailTypes,wants} from './mail.mjs'
import {groundClaims,checklistView,sectionText} from './evidence.mjs'

// Notifications go to the project owner (and mentioned people); the outbox checks access and switches again at send time.
// How people see a document in emails: its number and name, never its ID (#4 Cover letter, not D04).
const docNumber=id=>{const m=/^D0*(\d+)$/.exec(String(id??''));return m?'#'+m[1]:String(id??'')}

const json=JSON.stringify
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v
const digest=v=>createHash('sha256').update(json(canonical(v))).digest('hex')
const person=u=>[u.firstName,u.lastName].filter(Boolean).join(' ')||u.email
const one=async(q,sql,p)=>(await q(sql,p))[0]
// Assistants act for a person, but some actions are for people only (docs/MCP.md §3).
export const assistantSource=s=>s==='Claude'||s==='ChatGPT'
const assistantSources=['Claude','ChatGPT']
// ChatGPT and its workspace start no purchase (OpenAI app review, 5.1-5.2): billing is managed in the browser app.
const chatgptSource=s=>String(s??'').startsWith('ChatGPT')
const billingInApp='Billing is managed in your TrialAgents account at https://ctis.trialagents.com/?tab=settings&section=Billing'
// A thread a person resolved (in the browser or the assistant's workspace view), not the system or an assistant answering it.
// Activity that changes neither the plan nor a status: the workspace does not redraw for it (workspace.stamp).
const quietActions=['comment.edited','reply.edited','thread.replied','request.failed','reference.use','resource.recorded',
  'resource.completed','resource.updated','resource.uploaded','resources.changed','document.resources.changed']
export const resolvedByPerson=t=>t.status==='resolved'&&!['system','assistant','Claude','ChatGPT'].includes(t.resolved_source??'web')
const empty=z.strictObject({})

async function audit(c,action,target,details={},project=c.access?.project){
  await c.q('INSERT INTO ctis.audit(owner_id,project_id,actor,actor_name,source,action,target,details) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [project?.owner_id??c.user.id,project?.id??null,c.user.id,person(c.user),c.source,action,target??null,json(details)])
}
const bumpRevision=(c,extra='')=>c.q(`UPDATE ctis.project SET revision=revision+1${extra},updated_at=now() WHERE id=$1 RETURNING revision,plan_rev`,[c.access.project.id]).then(r=>r[0])
const touch=c=>c.q('UPDATE ctis.project SET updated_at=now() WHERE id=$1',[c.access.project.id])
function expectRevision(c){
  const current=c.access.project.revision
  check(c.request.revision===current,'The project changed since you read it. Read it again and retry.',409,{revision:current})
}

function deliverableOf(c,board,code){
  const [doc,step]=splitDeliverable(code)
  const d=board.documents.find(x=>x.id===doc),s=board.steps.find(x=>x.id===step)
  check(d&&s&&c.access.canSeeStep(doc,step),'Deliverable '+code+' not found',404)
  return {doc,step,d,s,key:cell(doc,step)}
}

const projectView=(p,extra={})=>({id:p.id,code:p.code,name:p.name,sponsor:p.sponsor,phase:p.phase,eu_ct_number:p.eu_ct_number,
  submission_type:p.submission_type,countries:p.countries,planning:p.planning??{},revision:p.revision,plan_rev:p.plan_rev,updated_at:p.updated_at,created_at:p.created_at,...extra})

function summarize(board){
  let needAction=0,approved=0
  for(const d of board.documents){
    const f=finalStatus(board,d.id)
    if(['ready_for_review','failed'].includes(f.status))needAction++
    if(f.status===APPROVED||f.approved)approved++
  }
  return {documents:board.documents.length,need_action:needAction,approved}
}
// BOARD-2: the live run, for the progress line above the board: "Running: #14 Recruitment and consent — Source QC (step 3
// of 4)", or Paused (with Continue) when it has not moved for 10 minutes, or Failed with the reason.
function progressOf(board){
  let best=null
  for(const d of board.documents){
    const f=finalStatus(board,d.id)
    if(!['running','revision_running','paused','failed'].includes(f.status)||!f.running)continue
    const info=runInfo(board,d.id),at=new Date(f.running.at??0).getTime()
    if(best&&best.at>=at)continue
    const step=f.running.step,stepRow=board.steps.find(s=>s.id===step)
    best={at,document:d.id,name:d.name,status:f.status,run:f.running.run,version:'v'+f.running.run,revision:info.complete>0,
      step,step_name:stepRow?.name??step,step_index:Math.max(1,info.steps.indexOf(step)+1),steps:info.steps.length,...(f.reason?{reason:f.reason}:{})}
  }
  if(!best)return null
  const {at,...out}=best;return out
}

// Stored sources of the project that look like a supplied document's own file, or its sponsor-redacted version, for
// documents still waiting for them. Shown in the plan and given to the assistant; a person or the assistant confirms.
async function withSourceSuggestions(c,view,board){
  if(!c.access.canSeeResources||!(c.access.owner||c.access.projectRole==='editor'))return view
  const sources=await c.q(`SELECT r.id,r.name,r.type,r.version,f.name AS file_name FROM ctis.resource r JOIN ctis.project_resource pr ON pr.resource_id=r.id
    LEFT JOIN ctis.file f ON f.id=r.file_id WHERE pr.project_id=$1 AND r.category='source' AND r.file_id IS NOT NULL ORDER BY r.created_at DESC`,[c.access.project.id])
  if(!sources.length)return view
  const used=new Set([...board.current.values()].map(v=>v.supplied?.resource).filter(Boolean))
  for(const d of view.documents){
    // P1-3: a generate_if_missing document is offered a matching source as the sponsor's file too.
    const replaceable=!d.supplied&&!d.not_required&&d.source_rule==='generate_if_missing'
    if(!d.supplied&&!replaceable)continue
    const fits=sources.filter(r=>!used.has(r.id)&&sourceMatches(d,r)).map(r=>({resource:r.id,name:r.name,file:r.file_name,version:r.version,redacted:isRedactedName(r.name)||isRedactedName(r.file_name)}))
    const full=fits.find(f=>!f.redacted),red=fits.find(f=>f.redacted)
    if(d.to_be_supplied&&(full||red))d.suggested_source=full??red
    // A national-language version takes only a file that names its member state or language.
    const national=d.variant&&new RegExp('(^|[^A-Za-z])('+d.variant+'|'+d.language+')([^A-Za-z]|$)','i')
    if(replaceable){if(full&&(!national||national.test(full.name+' '+(full.file??''))))d.suggested_source={...full,replaces:true};continue}
    if(red&&d.published&&!d.redaction?.supplied&&d.redaction?.status!=='done')d.suggested_redacted=red
  }
  return view
}

// A supplied document still waiting for its file takes a matching source of the project by itself (the protocol a
// person uploads under Sources, or the assistant records): the plan shows it as In sources, with no extra step. Only one
// clear match is taken; a file named as redacted is also recorded as the document's redacted version when it is published.
const suppliesFromSources=new Set(['resource.record','resource.complete','resource.upload','resources.set','document.resources.set','plan.save'])
async function autoSupply(c){
  const q=c.q,done=[]
  const pids=c.request.project?[c.request.project]
    :c.input.resource?(await q('SELECT project_id FROM ctis.project_resource WHERE resource_id=$1',[c.input.resource])).map(r=>r.project_id):[]
  for(const pid of pids){
    let access;try{access=await projectAccess(q,c.user,pid,{lock:true})}catch{continue}
    if(!(access.owner||access.projectRole==='editor')||!access.canSeeResources)continue
    const board=await loadBoard(q,access.project)
    const sources=await q(`SELECT r.id,r.name,r.type,r.version,f.name AS file_name FROM ctis.resource r JOIN ctis.project_resource pr ON pr.resource_id=r.id
      JOIN ctis.file f ON f.id=r.file_id WHERE pr.project_id=$1 AND r.category='source' ORDER BY r.created_at DESC`,[pid])
    if(!sources.length)continue
    const used=new Set([...board.current.values()].map(v=>v.supplied?.resource).filter(Boolean))
    for(const d of board.documents){
      if(!d.supplied||d.not_required||!awaitingFile(board,d)||!access.canSeeDocument(d.id))continue
      const fits=sources.filter(r=>!used.has(r.id)&&sourceMatches(d,r))
      const full=fits.filter(r=>!isRedactedName(r.name)&&!isRedactedName(r.file_name)),pick=full.length===1?full[0]:!full.length&&fits.length===1?fits[0]:null
      if(!pick)continue
      const redacted=isRedactedName(pick.name)||isRedactedName(pick.file_name)
      const c2={...c,access,input:{document:d.id,resource:pick.id,held_outside:false,sponsor_version:pick.version??'',note:'Taken from sources: '+(pick.file_name||pick.name),
        ...(redacted&&needsRedaction(d)?{redacted_resource:pick.id}:{})}}
      try{await ops['document.supply'].run(c2)}catch(e){if(e instanceof CtisError)continue;throw e}
      used.add(pick.id);done.push({project:pid,document:d.id,source:pick.id,file:pick.file_name||pick.name,...(redacted?{redacted:true}:{})})
    }
  }
  return done
}

// December 2026: the review sidebar of a custom step the assistant runs, and its checklist (from labelled checks).
function customView(step,version){
  if(step?.review_view)return step.review_view
  if(version?.checks?.length)return 'checklist'
  return version?.claims?.length?'qc':'comments'
}
const customChecklist=checks=>(checks??[]).map(x=>({id:x.id,text:x.label??x.id,result:x.result,...(x.note?{note:x.note}:{}),...(x.section?{section:x.section}:{})}))

function planView(c,board,cat=null){
  const a=c.access,b=visibleBoard(board,a)
  // Submission notes: what the country's planning checklist says others must fill in or sign.
  const noteOf=d=>cat?cat.planningRows(d,{submission_type:a.project.submission_type}).map(submissionNote).find(Boolean)??null:null
  const nationalOf=d=>cat?.contentTemplate(d)?.header.national_template??null
  const documents=orderedDocuments(b).map(d=>{
    const statuses=documentStatuses(board,d.id).filter(s=>a.canSeeStep(d.id,s.step))
    const ref=referenceOf(board,d.id)
    const fin=finalStatus(board,d.id),mime=fin.version&&board.files.get(cell(d.id,fin.step)+'|'+fin.version)
    // P1-2: where the row stands: supplied, to_be_supplied, generated or not_required (with its reason).
    const source=d.not_required?'not_required':d.supplied?(awaitingFile(board,d)?'to_be_supplied':'supplied'):'generated'
    // A plan saved before P1-1 has no stored source rule: the Part I checklist gives it until the plan is saved again.
    const rule=d.source_rule??cat?.sourceRule(d,{submission_type:a.project.submission_type})??null
    return {...d,source_rule:rule,source,published:needsRedaction(d),
      cells:statuses.map(s=>{const sup=s.step===applicableSteps(board,d.id)[0]?.id&&board.current.get(cell(d.id,s.step))?.supplied
        return {...s,deliverable:d.id+'-'+s.step,issues:board.issues.get(cell(d.id,s.step))||0,flagged:board.flagged.get(cell(d.id,s.step))||0,...(sup?{supplied:{held_outside:!!sup.held_outside,name:sup.name??'',...(sup.resource?{in_sources:true}:{})}}:{})}}),
      final:{...fin,...(mime?{ext:extOf(mime)}:{})},redaction:redactionStatus(board,d.id),submission_note:noteOf(d),deviation:deviationStatus(board,d.id,!!nationalOf(d)),...(awaitingFile(board,d)?{to_be_supplied:true}:{}),
      ...(inReferencePackage(board,d)?{reference_package:true}:{}),...(ref?{reference:{document:ref.document,approved:!!ref.approved||!!suppliedFile(board,ref.document)}}:{})}
  })
  const canRun=a.owner||a.projectRole==='editor'
  return {project:projectView(a.project),role:a.owner?'owner':a.projectRole||'shared',steps:board.steps,documents,
    summary:summarize(b),progress:progressOf(b),next:canRun?nextStep(board):null}
}

// The project's sources and templates, each with what is stored: its text (from the file, an extract, pasted) and
// whether the original file is stored or still pending, in one line the assistant can repeat (receipt).
async function projectSources(c){
  const rows=await c.q(`SELECT r.id,r.category,r.name,r.type,r.version,r.doc_date,r.file_mode,r.file_id,r.extract FROM ctis.resource r
    JOIN ctis.project_resource pr ON pr.resource_id=r.id WHERE pr.project_id=$1 ORDER BY r.category,r.name`,[c.access.project.id])
  const states=await sourceStates(c.q,rows.map(r=>r.id))
  return rows.map(({file_id,extract,...r})=>{const st=states.get(r.id)
    return {...r,text:st?.text??'none',original:file_id?'stored':'pending',receipt:st?.receipt??receipt({...r,file_id,extract},{}),...(st?.note?{note:st.note}:{})}})
}
// The original file and the text the assistant sends, added to a source (resource.record and resource.complete).
// A file that cannot be stored (unreadable, too large, not PDF, Word or text) does not fail the call: the source keeps
// what was sent and its original stays pending, with the reason. The same bytes as another source of the project are
// reported (duplicate_of); the same bytes as this source's own file are not stored again.
async function completeSource(c,r,i){
  const q=c.q,out={}
  if(i.file){
    const buffer=Buffer.from(i.file.content_base64,'base64'),hash=sha256(buffer)
    const own=r.file_id&&await one(q,'SELECT sha256 FROM ctis.file WHERE id=$1',[r.file_id])
    if(own?.sha256!==hash){
      const other=await one(q,`SELECT r.id FROM ctis.resource r JOIN ctis.file f ON f.id=r.file_id WHERE r.owner_id=$1 AND f.sha256=$2 AND r.id<>$3`
        +(c.access?' AND r.id IN (SELECT resource_id FROM ctis.project_resource WHERE project_id=$4)':'')+' ORDER BY r.created_at LIMIT 1',[r.owner_id,hash,r.id,...(c.access?[c.access.project.id]:[])])
      if(other)out.duplicate_of=other.id
      try{out.file=await attachUpload(q,{resourceId:r.id,ownerId:r.owner_id,name:i.file.name,mime:i.file.mime,buffer})}
      catch(e){out.reason=e.message}
    }
  }
  if(i.text){
    try{await attachText(q,{resourceId:r.id,text:i.text,origin:i.origin,part:i.part})}catch(e){check(false,e.message,e.status??400)}
    const ex=r.extract??{},received=i.part?[...new Set([...(ex.parts===i.parts?ex.received??[]:[]),i.part])].sort((a,b)=>a-b):[1]
    const extract={...ex,parts:i.parts??1,received,...(i.coverage!==undefined?{coverage:i.coverage}:{})}
    await q('UPDATE ctis.resource SET extract=$2,updated_at=now() WHERE id=$1',[r.id,json(extract)])
  }
  if(i.notes&&i.notes!==r.notes)await q('UPDATE ctis.resource SET notes=$2,updated_at=now() WHERE id=$1',[r.id,i.notes])
  return out
}
// What recording or completing a source returns: whether text is stored and searchable, whether the original is,
// and the one-line receipt.
async function sourceResult(c,id,done,extra={}){
  const st=(await sourceStates(c.q,[id])).get(id),row=await one(c.q,'SELECT name,version,file_id,extract FROM ctis.resource WHERE id=$1',[id])
  const passages=(await one(c.q,'SELECT count(*)::int AS n FROM ctis.resource_text WHERE resource_id=$1',[id])).n
  const parts=row.extract?.parts>1?{parts:{expected:row.extract.parts,received:row.extract.received??[]}}:{}
  return {resource:id,...extra,...(done.duplicate_of?{duplicate_of:done.duplicate_of}:{}),stored:!!st,passages,text:st?.text??null,note:done.file?.note??st?.note??null,
    original:row.file_id?'stored':'pending',...(done.reason?{original_reason:done.reason}:{}),...parts,receipt:st?.receipt??receipt(row,{})}
}

async function nextNumber(q,p,doc,step){
  return (await one(q,'SELECT coalesce(max(number),0)+1 AS n FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3',[p,doc,step])).n
}
async function mentionable(c,emails){
  if(!emails.length)return
  const p=c.access.project
  const owner=await one(c.q,'SELECT email FROM ctis.account WHERE user_id=$1',[p.owner_id])
  const granted=(await c.q('SELECT lower(grantee_email) AS e FROM ctis.share_grant WHERE project_id=$1 AND revoked_at IS NULL',[p.id])).map(r=>r.e)
  const allowed=new Set([owner.email.toLowerCase(),...granted])
  const missing=emails.filter(e=>!allowed.has(e.toLowerCase()))
  check(!missing.length,'Invite '+missing.join(', ')+' before mentioning them',400)
}
// The review threads of one deliverable as the workspace shows them; mine: the person may edit it.
// REV-1: the [[...]] placeholders still in a version (written as text or as placeholder blocks).
// VIEW-8: a download of a version that is not approved, or that still holds [[...]] placeholders, says DRAFT in its name
// (Consent-form_v2_DRAFT.docx). An approval stays on its version after a later one is made (REV-12).
const draftName=(name,draft)=>draft?String(name).replace(/(\.[A-Za-z0-9]{1,5})?$/,ext=>'_DRAFT'+ext):name
function approvedVersion(board,doc,step,n){
  const f=finalStatus(board,doc)
  return (f.status===APPROVED&&f.step===step&&f.version===n)||(board.approvals.get(doc)||[]).some(a=>a.step===step&&a.n===n)
}
export function placeholderCount(content){
  let n=0
  const scan=t=>{n+=(String(t??'').match(/\[\[[^\]]+\]\]/g)??[]).length}
  scan(content?.title)
  for(const s of content?.sections??[]){
    scan(s.heading)
    for(const b of s.blocks??[]){
      if(b.type==='placeholder'){n++;continue}
      scan(b.text);scan(b.caption)
      for(const i of b.items??[])typeof i==='string'?scan(i):(scan(i?.label),scan(i?.detail))
      for(const x of (b.rows??[]).flat())scan(x)
    }
  }
  return n
}
// VER-5: where a carried comment stands in the version shown: its words rewritten ("earlier wording"), or its section gone
// (detached). Nothing is dropped.
const anchorText=t=>String(t??'').replace(/[*_\[\]]/g,'').replace(/\s+/g,' ').trim().toLowerCase()
function anchorState(t,content){
  const a=t.anchor;if(!a?.section||!content)return null
  const sec=content.sections.find(x=>x.id===a.section)
  if(!sec)return 'detached'
  if(a.quote&&!anchorText(sectionText(sec)).includes(anchorText(a.quote)))return 'earlier_wording'
  return null
}
// VIEW-5: the comments of a version: every step's threads of the document (each with its deliverable), open ones and
// those of this version's run. An earlier version shows the threads of its own run.
async function documentThreads(c,doc,{run,current}){
  const rows=await c.q(`SELECT t.step_id,t.number,t.kind,t.category,t.severity,t.key,t.version_n,t.anchor,t.text,t.status,t.mentions,t.actor_name,t.source,t.created_at,t.resolved_by,t.edited_at,
      t.assumed,t.addressed_in,t.run,(t.kind='comment' AND t.actor=$3) AS mine,
      coalesce((SELECT json_agg(json_build_object('id',r.id,'text',r.text,'by',r.actor_name,'source',r.source,'at',r.created_at,'edited_at',r.edited_at,'mine',r.actor=$3) ORDER BY r.id) FROM ctis.thread_reply r WHERE r.thread_id=t.id),'[]') AS replies
    FROM ctis.thread t WHERE t.project_id=$1 AND t.document_id=$2 ORDER BY t.created_at,t.number`,[c.access.project.id,doc,c.user.id])
  return rows.filter(t=>c.access.canSeeStep(doc,t.step_id)&&(current?(t.status==='open'||t.run===run||t.run==null):t.run===run))
    .map(({step_id,...t})=>({...t,deliverable:doc+'-'+step_id,step:step_id}))
}
// REV-2: Revise is offered when something is new since the document's last request: a person's answer, a team comment,
// or a changed source or reference. unanswered: the assistant comments still open with no answer from a person.
async function reviseState(c,board,doc){
  const pid=c.access.project.id
  const last=await one(c.q,"SELECT max(created_at) AS at FROM ctis.revision_request WHERE project_id=$1 AND document_id=$2 AND status='done'",[pid,doc])
  const since=last?.at??null
  const [n]=await c.q(`SELECT
      (SELECT count(*)::int FROM ctis.thread_reply r JOIN ctis.thread t ON t.id=r.thread_id WHERE t.project_id=$1 AND t.document_id=$2
        AND NOT r.source=ANY($4::text[]) AND ($3::timestamptz IS NULL OR r.created_at>$3)) AS answers,
      (SELECT count(*)::int FROM ctis.thread t WHERE t.project_id=$1 AND t.document_id=$2 AND t.kind='comment' AND t.status='open'
        AND ($3::timestamptz IS NULL OR t.created_at>$3)) AS comments,
      (SELECT count(*)::int FROM ctis.thread t WHERE t.project_id=$1 AND t.document_id=$2 AND t.kind='finding' AND t.status='open'
        AND NOT EXISTS(SELECT 1 FROM ctis.thread_reply r WHERE r.thread_id=t.id AND NOT r.source=ANY($4::text[]))) AS unanswered`,[pid,doc,since,assistantSources])
  const f=finalStatus(board,doc),changed=!!(f.outdated?.length||f.reference_changed)
  return {enabled:n.answers+n.comments>0||changed,answers:n.answers,comments:n.comments,changed,unanswered:n.unanswered}
}
// REV-7: an answer in a revision. An assistant comment it answered closes (resolve); a team comment is marked "Addressed
// in vN" and left for a person to resolve.
async function address(c,t,a,run){
  await c.q('INSERT INTO ctis.thread_reply(thread_id,text,actor,actor_name,source) VALUES($1,$2,$3,$4,$5)',[t.id,a.reply,c.user.id,person(c.user),c.source])
  if(t.kind==='comment'){if(run)await c.q('UPDATE ctis.thread SET addressed_in=$2 WHERE id=$1',[t.id,run]);return}
  if(a.resolve)await c.q("UPDATE ctis.thread SET status='resolved',resolved_by=$2,resolved_source=$3,resolved_at=now() WHERE id=$1",[t.id,c.user.id,c.source])
}
// REV-6: has the text a resolved thread was about changed since? Its section (or the whole document) in the version the
// thread was on, against the content being saved.
async function sectionChangedSince(q,pid,doc,t,section,content){
  const v=await one(q,'SELECT content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,t.step_id,t.version_n])
  if(!v?.content)return false
  const norm=x=>String(x??'').replace(/\s+/g,' ').trim()
  const text=ct=>{if(!section)return norm(ct.sections.map(sectionText).join(' '));const sec=ct.sections.find(x=>x.id===section);return sec?norm(sectionText(sec)):null}
  return text(v.content)!==text(content)
}
async function threadsOf(c,doc,step){
  return c.q(`SELECT t.number,t.kind,t.category,t.severity,t.key,t.version_n,t.anchor,t.text,t.status,t.mentions,t.actor_name,t.source,t.created_at,t.resolved_by,t.edited_at,
      t.assumed,t.addressed_in,t.run,
      (t.kind='comment' AND t.actor=$4) AS mine,
      coalesce((SELECT json_agg(json_build_object('id',r.id,'text',r.text,'by',r.actor_name,'source',r.source,'at',r.created_at,'edited_at',r.edited_at,'mine',r.actor=$4) ORDER BY r.id) FROM ctis.thread_reply r WHERE r.thread_id=t.id),'[]') AS replies
    FROM ctis.thread t WHERE t.project_id=$1 AND t.document_id=$2 AND t.step_id=$3 ORDER BY t.number`,[c.access.project.id,doc,step,c.user.id])
}
// What a thread change returns: the deliverable's threads and status, so the workspace needs no second request.
// board: the one the operation already loaded; opened: how the change moved this step's count of open Input required
// threads (+1 a new comment or a reopened one, -1 a resolved one, 0 a reply, an edit or any flagged item). Only that
// count changes, so the board is not loaded a second time.
async function reviewOf(c,doc,step,board,opened=0){
  const key=cell(doc,step)
  if(opened)board={...board,issues:new Map(board.issues).set(key,Math.max(0,(board.issues.get(key)||0)+opened))}
  return {threads:await threadsOf(c,doc,step),status:documentStatuses(board,doc).find(x=>x.step===step)}
}
async function threadOf(c,doc,step,number){
  const t=await one(c.q,'SELECT * FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND number=$4',[c.access.project.id,doc,step,number])
  check(t,'Thread #'+number+' not found',404)
  return t
}
// A thread of a document by its number: on the step a deliverable code names, else on this step, else the one open thread
// of the document with that number (a revision answers comments made on any step of the version).
async function threadOfDocument(c,doc,number,deliverable,step){
  if(deliverable){const [d,s]=deliverable.split('-');check(d===doc,'Thread '+deliverable+' #'+number+' is not on '+doc,409);return threadOf(c,doc,s,number)}
  const here=await one(c.q,'SELECT * FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND number=$4',[c.access.project.id,doc,step,number])
  if(here)return here
  const any=await c.q("SELECT * FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND number=$3 ORDER BY (status='open') DESC,created_at DESC",[c.access.project.id,doc,number])
  check(any.length,'Thread #'+number+' not found',404)
  check(any.length===1||any.filter(t=>t.status==='open').length===1,'Several threads of '+doc+' have number '+number+': name the deliverable (for example '+doc+'-'+any[0].step_id+').',409)
  return any.find(t=>t.status==='open')??any[0]
}
// The run of one step version (status.mjs board.versions).
const runOfVersion=(board,doc,step,n)=>board.versions?.get(doc)?.find(v=>v.step===step&&v.n===n)?.run??null
// RUN-15: the fact sheets of the other documents with a finished version: each one's Source QC fact sheet of its latest
// complete run. Not their text.
async function factSheets(c,board,doc){
  const rows=await c.q('SELECT DISTINCT ON (document_id,run) document_id,run,step_id,n,facts FROM ctis.version WHERE project_id=$1 AND facts IS NOT NULL AND document_id<>$2 ORDER BY document_id,run,n DESC',[c.access.project.id,doc])
  const out=[]
  for(const r of rows){
    const info=runInfo(board,r.document_id)
    if(!info.complete||r.run!==info.complete)continue
    // P1-3: a document now supplied by the sponsor has no fact sheet; its generated ones are History.
    const d=board.documents.find(x=>x.id===r.document_id);if(!d||d.supplied||!c.access.canSeeDocument(d.id))continue
    out.push({document:d.id,name:d.name,country:d.country,language:d.language,run:r.run,version:'v'+r.run,facts:r.facts})
  }
  return out
}

// ---------- operations ----------
// write: needs a requestId and is replayed from its receipt; people: never from an assistant; project: needs request.project
// Plain text of a content version (for documents without a file).
const contentText=content=>[content.title,...content.sections.map(x=>[x.heading,...x.blocks.map(b=>b.text??(b.items??[]).map(i=>typeof i==='string'?i:[i.label,i.detail].filter(Boolean).join(': ')).join('\n')??(b.rows??[]).map(r=>r.join(' | ')).join('\n'))].filter(Boolean).join('\n\n'))].filter(Boolean).join('\n\n')

// A supplied file's text as content: one section per page (PDF) or heading (Word), at most 300 sections.
function suppliedContent(title,chunks){
  const groups=[]
  for(const ch of chunks){
    const label=ch.locator?.page?'Page '+ch.locator.page:ch.locator?.section??''
    const g=groups.at(-1)
    if(g&&g.label===label)g.texts.push(ch.text);else groups.push({label,texts:[ch.text]})
  }
  const per=Math.ceil(groups.length/300)||1,sections=[]
  for(let k=0;k<groups.length;k+=per){
    const part=groups.slice(k,k+per),label=part.length>1&&part[0].label.startsWith('Page ')?part[0].label.replace('Page','Pages')+'–'+part.at(-1).label.slice(5):part[0].label
    sections.push({id:'S'+String(sections.length+1).padStart(2,'0'),heading:label,
      blocks:part.flatMap(g=>g.texts).flatMap(t=>t.split(/\n{2,}/)).map(t=>t.trim()).filter(Boolean).slice(0,400).map(text=>({type:'paragraph',text:text.slice(0,20000)}))})
  }
  return {title,sections}
}

// The approved final version of a document that needs a redacted version, with its file.
async function finalForRedaction(c,board,documentId){
  const d=board.documents.find(x=>x.id===documentId)
  check(d&&c.access.canSeeDocument(documentId),'Document '+documentId+' not found',404)
  check(needsRedaction(d),documentId+' is not published in CTIS, so it needs no redacted version. If the user wants one anyway, set redact: true for it in the plan.',409)
  const f=finalStatus(board,documentId)
  check(f.status===APPROVED||f.approved,'Approve the final document of '+documentId+' first: the redacted version is made from the approved final version.',409)
  // RED-4: what is redacted is read only by people who can read the unredacted final version.
  check(c.access.canSeeStep(documentId,f.step),'Only people who can read the final version of '+documentId+' can prepare its redacted version.',403)
  const v=await one(c.q,'SELECT n,content,file_id,supplied FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,documentId,f.step,f.version])
  const file=v.file_id?await readStoredFile(c.q,v.file_id):null
  const kind=file?kindOf(file.name,file.mime):'content'
  return {d,f,v,file,kind}
}
// RED-2: where a redacted term stood: the sections of the final version whose text held it.
function placesOf(content,term){
  const t=String(term).toLowerCase(),out=[]
  for(const s of content?.sections??[])if(sectionText(s).toLowerCase().includes(t))out.push({section:s.id,heading:s.heading??''})
  return out
}
async function redactedFile(c,d,n){
  const r=await one(c.q,'SELECT n,version_n,file_id,content,method FROM ctis.redaction WHERE project_id=$1 AND document_id=$2 AND n=$3',[c.access.project.id,d.id,n])
  check(r,'Redacted version not found',404)
  if(r.file_id){const f=await readStoredFile(c.q,r.file_id);return {name:f.name,mime:f.mime,buffer:f.buffer}}
  return {name:d.filename+'_redacted_v'+r.version_n+'.txt',mime:'text/plain',buffer:Buffer.from(contentText(r.content))}
}

// Languages the country checklists list for each planned document (same country, code and variant or population),
// that the plan has no document in. Some are conditional (for example by region in Belgium): the assistant confirms them.
function languageCheck(cat,documents,project){
  const groups=new Map()
  for(const d of documents.filter(x=>x.part==='II')){
    const k=[d.country,d.code,d.variant,d.population].join('|')
    if(!groups.has(k))groups.set(k,{d,langs:new Set()})
    groups.get(k).langs.add(d.language)
  }
  const out=[]
  for(const {d,langs} of groups.values()){
    const rows=cat.planningRows(d,{submission_type:project.submission_type})
    const listed=[...new Set(rows.flatMap(r=>r.languages).filter(l=>l!=='all'))]
    if(listed.length<2)continue
    const missing=listed.filter(l=>!langs.has(l))
    if(missing.length)out.push({country:d.country,code:d.code,variant:d.variant,population:d.population||null,planned:[...langs],listed,missing})
  }
  return out
}

// The deviation statement's file: a Word document in the default layout, or plain text if that cannot be made.
async function deviationFile(c,d,content,version){
  const name=d.filename+'_deviations_v'+version
  try{
    const cat=await currentCatalog(c.q),st=cat.styling({code:'deviation-statement',variant:'',country:d.country,language:d.language,catalog:{}},null)
    const src=await catalogFile(c.q,cat.release,st.file.id)
    const r=await fillTemplate(src.buffer,{kind:st.kind,slots:st.slots,values:{},content,files:async()=>null})
    return {name:name+'.docx',mime:DOCX,buffer:r.buffer}
  }catch{return {name:name+'.txt',mime:'text/plain',buffer:Buffer.from(contentText(content))}}
}

const ops={
  'project.list':{input:empty,async run(c){
    const own=await c.q('SELECT * FROM ctis.project WHERE owner_id=$1 AND archived_at IS NULL ORDER BY updated_at DESC',[c.user.id])
    const shared=await c.q(`SELECT DISTINCT p.*,a.display_name AS owner_name FROM ctis.project p JOIN ctis.share_grant g ON g.project_id=p.id JOIN ctis.account a ON a.user_id=p.owner_id
      WHERE p.archived_at IS NULL AND g.revoked_at IS NULL AND (g.grantee_user_id=$1 OR lower(g.grantee_email)=lower($2))
        AND a.plan='team' AND (a.paid_until IS NULL OR a.paid_until>now()) ORDER BY p.updated_at DESC`,[c.user.id,c.user.email])
    const out=async(p,extra)=>{const a=await projectAccess(c.q,c.user,p.id,{open:false});return projectView(p,{...extra,...summarize(visibleBoard(await loadBoard(c.q,p),a))})}
    const sources=new Map((await c.q('SELECT project_id,count(*)::int AS n FROM ctis.project_resource WHERE project_id=ANY($1::uuid[]) GROUP BY 1',[own.map(p=>p.id)])).map(r=>[r.project_id,r.n]))
    // Archived projects are hidden from the list; the owner can show and restore them.
    const archived=await c.q('SELECT id,code,name,sponsor,countries,archived_at FROM ctis.project WHERE owner_id=$1 AND archived_at IS NOT NULL ORDER BY archived_at DESC',[c.user.id])
    const stamp=(await one(c.q,'SELECT max(id)::text AS id FROM ctis.audit WHERE owner_id=$1',[c.user.id]))?.id??'0'
    return {archived,stamp,projects:await Promise.all(own.map(p=>out(p,{resources:sources.get(p.id)||0}))),
      shared:await Promise.all(shared.map(async p=>{
        const a=await projectAccess(c.q,c.user,p.id,{open:false})
        const names=new Map((await c.q('SELECT id,name FROM ctis.document WHERE project_id=$1',[p.id])).map(d=>[d.id,d.name]))
        return {...await out(p,{owner_name:p.owner_name}),access:a.grants.map(g=>({scope:g.scope,document:g.document_id,document_name:names.get(g.document_id)??null,step:g.step_id,role:g.role,since:g.created_at}))}
      }))}
  }},
  'project.create':{write:true,async run(c){
    const i=c.input,id=randomUUID()
    const p=await one(c.q,`INSERT INTO ctis.project(id,owner_id,code,name,sponsor,phase,submission_type,eu_ct_number,countries) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [id,c.user.id,i.code,i.name,i.sponsor,i.phase,i.submission_type,i.eu_ct_number,[...new Set(i.countries)]])
    await audit(c,'project.created',p.code,{name:p.name},p)
    return {project:projectView(p)}
  }},
  'project.read':{project:true,input:empty,async run(c){
    const board=await loadBoard(c.q,c.access.project)
    const view=await withSourceSuggestions(c,planView(c,board,await currentCatalog(c.q)),board)
    // Sources and templates of the project, for the plan header and Project details (owner and whole-project shares).
    view.resources=c.access.canSeeResources?await projectSources(c):null
    // The change stamp as of this read (workspace.stamp): the open view compares it to see what changed since.
    view.stamp=(await one(c.q,'SELECT max(id)::text AS id FROM ctis.audit WHERE project_id=$1',[c.access.project.id]))?.id??'0'
    return view
  }},
  'project.update':{project:true,write:true,async run(c){
    requireOwner(c.access);expectRevision(c)
    const fields=Object.entries(c.input).filter(([,v])=>v!==undefined)
    check(fields.length,'Nothing to change')
    const sets=fields.map(([k],i)=>k+'=$'+(i+2)).join(',')
    await c.q(`UPDATE ctis.project SET ${sets} WHERE id=$1`,[c.access.project.id,...fields.map(([k,v])=>k==='countries'?[...new Set(v)]:v)])
    const r=await bumpRevision(c)
    await audit(c,'project.updated',c.access.project.code,{before:Object.fromEntries(fields.map(([k])=>[k,c.access.project[k]])),after:Object.fromEntries(fields)})
    return {revision:r.revision}
  }},
  'project.archive':{project:true,write:true,people:true,input:empty,async run(c){
    requireOwner(c.access)
    await c.q('UPDATE ctis.project SET archived_at=now() WHERE id=$1',[c.access.project.id])
    await audit(c,'project.archived',c.access.project.code)
    return {archived:true}
  }},
  'project.restore':{write:true,people:true,input:empty,async run(c){
    const id=parse(uuid,c.request.project)
    const p=await one(c.q,'SELECT * FROM ctis.project WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id,c.user.id])
    check(p,'Project not found',404);check(p.archived_at,'This project is not archived',409)
    await c.q('UPDATE ctis.project SET archived_at=NULL,updated_at=now() WHERE id=$1',[id])
    await audit(c,'project.restored',p.code,{},p)
    return {restored:true,project:id}
  }},
  'project.duplicate':{project:true,write:true,people:true,async run(c){
    requireOwner(c.access)
    const src=c.access.project,id=randomUUID(),q=c.q
    const p=await one(q,`INSERT INTO ctis.project(id,owner_id,code,name,sponsor,phase,submission_type,eu_ct_number,countries,duplicated_from,plan_rev)
      SELECT $2,owner_id,coalesce($3,code),coalesce($4,name||' (copy)'),sponsor,phase,submission_type,'',countries,id,1 FROM ctis.project WHERE id=$1 RETURNING *`,[src.id,id,c.input.code??null,c.input.name??null])
    await q('INSERT INTO ctis.project_resource SELECT $2,resource_id FROM ctis.project_resource WHERE project_id=$1',[src.id,id])
    await q('INSERT INTO ctis.document(project_id,id,name,part,country,language,variant,code,filename,position,catalog,population,based_on,supplied,redact,not_required,source_rule) SELECT $2,id,name,part,country,language,variant,code,filename,position,catalog,population,based_on,supplied,redact,not_required,source_rule FROM ctis.document WHERE project_id=$1 AND removed_at IS NULL',[src.id,id])
    await q('INSERT INTO ctis.step(project_id,id,type,name,instruction,position,paused) SELECT $2,id,type,name,instruction,position,paused FROM ctis.step WHERE project_id=$1 AND removed_at IS NULL',[src.id,id])
    await q('INSERT INTO ctis.cell_na SELECT $2,n.document_id,n.step_id FROM ctis.cell_na n JOIN ctis.document d ON d.project_id=$2 AND d.id=n.document_id JOIN ctis.step s ON s.project_id=$2 AND s.id=n.step_id WHERE n.project_id=$1',[src.id,id])
    await q('INSERT INTO ctis.document_resource_override SELECT $2,o.document_id,o.resource_id,o.op FROM ctis.document_resource_override o JOIN ctis.document d ON d.project_id=$2 AND d.id=o.document_id WHERE o.project_id=$1',[src.id,id])
    // Only the plan and the sources and templates are copied: no deliverables, comments, approvals or shares.
    await q('INSERT INTO ctis.plan_revision(project_id,rev,body,actor,actor_name,source) SELECT $2,1,body,$3,$4,$5 FROM ctis.plan_revision WHERE project_id=$1 AND rev=$6',[src.id,id,c.user.id,person(c.user),c.source,src.plan_rev])
    await audit(c,'project.duplicated',p.code,{from:src.code,from_project:src.id},p)
    return {project:projectView(p)}
  }},

  'plan.save':{project:true,write:true,async run(c){
    requireOwner(c.access);expectRevision(c)
    const {documents,steps,not_applicable,planning}=c.input,pid=c.access.project.id,q=c.q
    for(const d of documents)d.filename=planFilename(d,c.access.project.code)
    // Steps: standard types keep their code (DR, CL, QC, ST, TR, IG); custom steps are CS1, CS2, ...
    const existing=await q('SELECT id,type,removed_at FROM ctis.step WHERE project_id=$1',[pid])
    const taken=new Set(),resolved=[],reserved=new Set([...existing.map(e=>e.id),...steps.map(s=>s.id).filter(Boolean)])
    for(const s of steps){
      let id=s.id
      if(id){
        const e=existing.find(x=>x.id===id)
        const fits=e?e.type===s.type:s.type==='custom'?/^CS\d{1,2}$/.test(id):id===stepTypes[s.type]
        check(fits,'Step '+id+' does not match type '+s.type)
      }else if(s.type!=='custom')id=stepTypes[s.type]
      else{let k=1;while(reserved.has('CS'+k))k++;id='CS'+k;reserved.add(id)}
      check(!taken.has(id),'Step '+id+' appears twice');taken.add(id);resolved.push({...s,id})
    }
    // December 2026: a new step done by a person goes at the end of the plan (after every step the assistant runs); it is
    // done on the final version. It can be moved afterwards. view only applies to a custom step the assistant runs.
    const isNew=s=>!existing.some(e=>e.id===s.id&&!e.removed_at)
    resolved.sort((a,b)=>(a.performer==='person'&&isNew(a))-(b.performer==='person'&&isNew(b)))
    for(const s of resolved)if(s.performer==='person'||s.type!=='custom')delete s.view
    const docIds=new Set()
    for(const d of documents){
      check(!docIds.has(d.id),'Document '+d.id+' appears twice');docIds.add(d.id)
      // Part I is shared (EU), except its national-language versions (a label, cover letter or synopsis in a member
      // state's language), which may carry that member state's code. Part II is always one member state.
      check(d.part==='I'||d.country!=='EU',d.id+': Part II documents use a member state code, not EU')
    }
    // P1-1: every Part I document carries its source rule (from the Part I checklist when the plan does not give it).
    // P1-2: so that every Part I row is Supplied or To be supplied, generated, or Not required with a reason, a document
    // only the sponsor provides is saved as supplied (and, when it is not needed, not_required with the reason), and one
    // that is always drafted is not.
    const partI=await currentCatalog(q)
    for(const d of documents){
      if(d.part!=='I')continue
      d.source_rule??=partI.sourceRule(d,{submission_type:c.access.project.submission_type})??undefined
      const rule=d.source_rule,label=d.id+' ('+(d.code||d.name)+')'
      check(!((rule==='supplied'||rule==='check_applicability')&&!d.supplied),label+' has source rule '+rule+': only the sponsor provides it and it is never drafted. Save it with supplied: true (To be supplied until the file is given)'
        +(rule==='check_applicability'?'; if the protocol shows it is not needed, also give not_required with the reason.':'; if it is not needed, also give not_required with the reason.'))
      check(!(rule==='generate'&&d.supplied),label+' has source rule generate: it is always drafted from its sources. Save it with supplied: false.')
    }
    // P1-3: a generate_if_missing document whose generated versions a supplied file replaced stays supplied (a plan saved
    // from an earlier reading would otherwise turn the sponsor's file back into a draft).
    const files=new Map((await q(`SELECT v.document_id,max(v.run) AS run FROM ctis.version v JOIN ctis.document d ON d.project_id=v.project_id AND d.id=v.document_id
      WHERE v.project_id=$1 AND v.supplied IS NOT NULL AND d.supplied AND d.removed_at IS NULL GROUP BY 1`,[pid])).map(x=>[x.document_id,x.run]))
    for(const d of documents)if(d.source_rule==='generate_if_missing'&&!d.supplied&&files.has(d.id))
      check(false,d.id+' ('+(d.code||d.name)+') has a supplied file (v'+files.get(d.id)+'): the sponsor\'s file replaced the generated versions. Save it with supplied: true.',409)
    // Populations and reference documents: a document's population is one of the plan's populations,
    // and it may be adapted from another document of the plan (no cycles).
    const pops=new Set((planning?.populations??c.access.project.planning?.populations??[]).map(p=>p.id))
    for(const d of documents){
      check(!d.population||pops.has(d.population),d.id+': population '+d.population+' is not one of the plan\'s populations')
      if(d.based_on){
        check(d.based_on!==d.id&&docIds.has(d.based_on),d.id+': based_on '+d.based_on+' is not another document of the plan')
        // A participant document is adapted from the reference document of the same population.
        const refDoc=documents.find(y=>y.id===d.based_on)
        check(!d.population||!refDoc.population||refDoc.population===d.population,d.id+': based_on '+d.based_on+' is for population '+refDoc.population+', not '+d.population+'. Adapt from the reference document of the same population.')
        const seen=new Set([d.id]);let x=d.based_on
        while(x){check(!seen.has(x),d.id+': based_on links form a cycle');seen.add(x);x=documents.find(y=>y.id===x)?.based_on}
      }
    }
    const rp=planning?.reference_package
    check(!rp||documents.some(d=>d.country===rp.country&&d.language===rp.language),'The reference package '+(rp&&rp.country+' '+rp.language)+' has no documents in the plan')
    const stepOf=new Map(resolved.map(s=>[s.id,s.id]))
    for(const s of resolved)stepOf.set(stepTypes[s.type],s.id)
    const na=not_applicable.map(x=>{check(docIds.has(x.document)&&stepOf.has(x.step),'Not applicable cell '+x.document+'-'+x.step+' is not in the plan');return {document:x.document,step:stepOf.get(x.step)}})
    const before=await q('SELECT id FROM ctis.document WHERE project_id=$1 AND removed_at IS NULL',[pid])
    for(const [i,s] of resolved.entries())
      await q(`INSERT INTO ctis.step(project_id,id,type,name,instruction,position,paused,performer,review_view) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(project_id,id) DO UPDATE SET type=EXCLUDED.type,name=EXCLUDED.name,instruction=EXCLUDED.instruction,position=EXCLUDED.position,paused=EXCLUDED.paused,
          performer=EXCLUDED.performer,review_view=EXCLUDED.review_view,removed_at=NULL`,
        [pid,s.id,s.type,s.name||stepNames[s.type],s.instruction,i,s.paused,s.performer??'assistant',s.view??null])
    await q('UPDATE ctis.step SET removed_at=now() WHERE project_id=$1 AND removed_at IS NULL AND NOT (id=ANY($2))',[pid,[...taken]])
    for(const [i,d] of documents.entries())
      await q(`INSERT INTO ctis.document(project_id,id,name,part,country,language,variant,code,filename,position,catalog,population,based_on,supplied,redact,not_required,source_rule) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$18)
        ON CONFLICT(project_id,id) DO UPDATE SET name=EXCLUDED.name,part=EXCLUDED.part,country=EXCLUDED.country,language=EXCLUDED.language,variant=EXCLUDED.variant,
          code=EXCLUDED.code,filename=EXCLUDED.filename,position=EXCLUDED.position,catalog=EXCLUDED.catalog,population=EXCLUDED.population,based_on=EXCLUDED.based_on,
          supplied=EXCLUDED.supplied,redact=EXCLUDED.redact,source_rule=EXCLUDED.source_rule,removed_at=NULL,
          not_required=CASE WHEN $17 THEN EXCLUDED.not_required ELSE ctis.document.not_required END`,
        [pid,d.id,d.name,d.part,d.country,d.language,d.variant,d.code,d.filename,i,json(d.catalog),d.population,d.based_on??null,d.supplied,d.redact??null,d.not_required??null,d.not_required!==undefined,d.source_rule??null])
    await q('UPDATE ctis.document SET removed_at=now() WHERE project_id=$1 AND removed_at IS NULL AND NOT (id=ANY($2))',[pid,[...docIds]])
    await q('DELETE FROM ctis.cell_na WHERE project_id=$1',[pid])
    for(const x of na)await q('INSERT INTO ctis.cell_na VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[pid,x.document,x.step])
    // Countries used by the plan are added to the project, keeping the existing order.
    const countries=[...c.access.project.countries]
    for(const d of documents)if(d.part==='II'&&!countries.includes(d.country))countries.push(d.country)
    // The user's decision to go ahead with unapproved references stays (it names the reference, so a changed one asks again).
    const keep=c.access.project.planning?.reference_use,answers=c.access.project.planning?.answers
    const plann=planning&&{...planning,...(keep?{reference_use:keep}:{}),...(answers?{answers}:{})}
    await q('UPDATE ctis.project SET countries=$2'+(plann?',planning=$3':'')+' WHERE id=$1',plann?[pid,countries,json(plann)]:[pid,countries])
    const r=await bumpRevision(c,',plan_rev=plan_rev+1')
    const body={documents,steps:resolved,not_applicable:na,...(planning?{planning}:{})}
    await q('INSERT INTO ctis.plan_revision(project_id,rev,body,actor,actor_name,source) VALUES($1,$2,$3,$4,$5,$6)',[pid,r.plan_rev,json(body),c.user.id,person(c.user),c.source])
    const was=new Set(before.map(x=>x.id))
    await audit(c,'plan.saved',c.access.project.code,{plan_rev:r.plan_rev,documents:documents.length,steps:resolved.map(s=>s.id),
      added:[...docIds].filter(x=>!was.has(x)),removed:[...was].filter(x=>!docIds.has(x))})
    const project=await one(q,'SELECT * FROM ctis.project WHERE id=$1',[pid])
    const cat=await currentCatalog(q)
    const c2={...c,access:{...c.access,project}},board=await loadBoard(q,project)
    return {...await withSourceSuggestions(c2,planView(c2,board,cat),board),language_check:languageCheck(cat,documents,project)}
  }},

  // Round 13 (December 2026): reading a step changes nothing (the OpenAI scan: get_ctis_step is read-only). Marking
  // the run Running and resuming a Failed run moved to run.start (save_ctis action start_run).
  'step.context':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project);const canRun=c.access.owner||c.access.projectRole==='editor'
    if(c.input.deliverable){const [doc,step]=splitDeliverable(c.input.deliverable);check(c.access.canSeeStep(doc,step),'Deliverable '+c.input.deliverable+' not found',404)}
    else check(canRun,'Only the owner or a project editor can run the plan. Name a deliverable you can work on.',403)
    let ctx
    try{ctx=await stepContext({q:c.q,project:c.access.project,board,catalog:await currentCatalog(c.q),deliverable:c.input.deliverable,revise:c.input.revise,full:c.input.full,canRun,
      answers:c.access.project.planning?.answers??[],factSheets:doc=>factSheets(c,board,doc)})}
    catch(e){check(false,e.message,e.status??500)}
    return ctx
  }},
  // Round 13: the assistant starts or resumes the run (save_ctis action start_run). With resume (the user asked to
  // resume), a failure is cleared as run.continue does, for the named document or, without a deliverable, every failed
  // run. The deliverable the run goes on with is then marked Running (RUN-7); only this document's run state is written.
  'run.start':{project:true,write:true,async run(c){
    const canRun=c.access.owner||c.access.projectRole==='editor'
    check(canRun,'Only the owner or a project editor can run the plan',403)
    if(c.input.deliverable){const [doc,step]=splitDeliverable(c.input.deliverable);check(c.access.canSeeStep(doc,step),'Deliverable '+c.input.deliverable+' not found',404)}
    let resumed=[]
    if(c.input.resume){
      const doc=c.input.deliverable?splitDeliverable(c.input.deliverable)[0]:null
      resumed=(await c.q("UPDATE ctis.run_state SET failed=false,refused=0,reason='' WHERE project_id=$1 AND failed AND ($2::text IS NULL OR document_id=$2) RETURNING document_id",[c.access.project.id,doc])).map(x=>x.document_id)
      for(const d of resumed)await audit(c,'run.continued',d)
    }
    const board=await loadBoard(c.q,c.access.project)
    let ctx
    try{ctx=await stepContext({q:c.q,project:c.access.project,board,catalog:await currentCatalog(c.q),deliverable:c.input.deliverable,canRun,
      answers:c.access.project.planning?.answers??[],factSheets:doc=>factSheets(c,board,doc)})}
    catch(e){check(false,e.message,e.status??500)}
    let marked=false
    if(ctx.deliverable&&!ctx.stop&&ctx.run&&assistantSource(c.source)){
      const [doc,step]=ctx.deliverable.split('-')
      await c.q(`INSERT INTO ctis.run_state(project_id,document_id,run,step_id,holder,at) VALUES($1,$2,$3,$4,$5,now())
        ON CONFLICT(project_id,document_id) DO UPDATE SET run=EXCLUDED.run,step_id=EXCLUDED.step_id,holder=EXCLUDED.holder,at=now(),
          refused=CASE WHEN ctis.run_state.run=EXCLUDED.run AND ctis.run_state.step_id=EXCLUDED.step_id THEN ctis.run_state.refused ELSE 0 END,
          failed=CASE WHEN ctis.run_state.run=EXCLUDED.run AND ctis.run_state.step_id=EXCLUDED.step_id THEN ctis.run_state.failed ELSE false END`,
        [c.access.project.id,doc,ctx.run,step,c.source])
      marked=true
    }
    if(marked||resumed.length)await touch(c)
    return {resumed,next:ctx.stop?{stop:true,summary:ctx.summary}:{deliverable:ctx.deliverable,run:ctx.run,...(ctx.revise?{revise:true}:{})},running:marked}
  }},
  'catalog.planning':{async run(c){
    const cat=await currentCatalog(c.q),out=cat.planning(c.input)
    const guide=cat.workflow('planning')[0]
    return {...out,instructions:guide?{id:guide.id,version:guide.version,text:guide.body}:null}
  }},
  'catalog.search':{async run(c){return {items:(await currentCatalog(c.q)).search(c.input)}}},
  'catalog.item':{async run(c){
    const i=(await currentCatalog(c.q)).get(c.input.id);check(i,'Catalog item '+c.input.id+' not found',404)
    return {...i.header,category:i.category,text:i.body,checklist:i.parsed?.checklist}
  }},
  // The change stamp the open workspace asks for every few seconds (app/web/main.js): the last activity of the project
  // shown, or of every project the person owns. One indexed read; any write (a save, a comment, a resolve) moves it.
  // The view's change check (scope 0.1.22 §2). With since (the stamp it shows), others says whether anyone but this
  // view's own client (the same person through the same source) changed the plan or a status after it: its own writes
  // are drawn already, and replies, edits, sources, sharing and billing do not move a status (quietActions).
  'workspace.stamp':{input:z.strictObject({since:z.string().regex(/^\d{1,19}$/).optional()}),async run(c){
    const pid=c.request.project,since=c.input.since
    if(pid){parse(uuid,pid);await projectAccess(c.q,c.user,pid,{open:false})}
    const where=pid?'project_id=$1':'owner_id=$1',key=pid??c.user.id
    const [r]=await c.q('SELECT max(id)::text AS id FROM ctis.audit WHERE '+where,[key])
    const stamp=r?.id??'0'
    if(since===undefined||stamp===since)return {stamp,others:false}
    const [o]=await c.q('SELECT EXISTS(SELECT 1 FROM ctis.audit WHERE '+where+' AND id>$2::bigint AND NOT (actor=$3 AND source=$4) AND NOT action=ANY($5::text[]) AND action NOT LIKE \'share.%\' AND action NOT LIKE \'billing.%\') AS others',[key,since,c.user.id,c.source,quietActions])
    return {stamp,others:!!o.others}
  }},
  'next.step':{project:true,input:empty,async run(c){
    check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can run the plan',403)
    return nextStep(await loadBoard(c.q,c.access.project))
  }},

  // A document's sources and templates for the next run, loaded when the user opens them in the view.
  'document.resources':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===c.input.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+c.input.document+' not found',404)
    check(c.access.canSeeResources,'Sources are not shared with you',403)
    return {document:d.id,resources:await effectiveResources(c.q,c.access.project.id,d.id)}
  }},
  'deliverable.read':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),{doc,step,d,s,key}=deliverableOf(c,board,c.input.deliverable),pid=c.access.project.id
    const versions=await c.q('SELECT n,run,created_at,actor_name,source,restored_from,note FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 ORDER BY n',[pid,doc,step])
    const n=c.input.n??versions.at(-1)?.n
    // known: the version the view already holds (PERF-3). When it is the one to show, its body is not read or sent again.
    const unchanged=!!n&&c.input.known===n&&versions.some(v=>v.n===n)
    const version=n&&!unchanged?await one(c.q,'SELECT n,run,content,claims,fill,file_id,basis,resources,catalog,note,restored_from,supplied,checks,facts,compared,actor_name,source,created_at FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,n]):null
    check(!c.input.n||version||unchanged,'Version '+c.input.n+' not found',404)
    // VIEW-1: the view renders the stored Word file itself, from the same bytes the user downloads.
    if(version?.file_id&&c.input.file){const f=await readStoredFile(c.q,version.file_id)
      if(f.mime===DOCX)version.file={name:f.name,mime:f.mime,size:f.size,content_base64:f.buffer.toString('base64')}}
    const info=runInfo(board,doc),isFinal=step===info.last&&!d.supplied,latestN=versions.at(-1)?.n
    const shownRun=versions.find(v=>v.n===n)?.run??null,current=n===latestN
    const threads=isFinal&&n?await documentThreads(c,doc,{run:shownRun,current}):await threadsOf(c,doc,step)
    // VER-5: carried comments against the text shown.
    if(isFinal&&n){
      const shown=version?.content??(await one(c.q,'SELECT content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,n]))?.content
      for(const t of threads){const a=t.status==='open'?anchorState(t,shown):null;if(a)t.anchor_state=a}
    }
    // PERF-1: facts: false (the view) leaves a version's facts out unless it is a Source QC checkpoint; the Source QC tab
    // reads them with version.facts when it opens.
    const stepType=board.steps.find(x=>x.id===step)?.type
    const stepRow=board.steps.find(x=>x.id===step)
    // December 2026: a custom step the assistant runs shows the sidebar it chose (stored as review_view, or else what the
    // version holds: labelled checks a checklist, claims Source QC facts, otherwise comments).
    const view=stepRow?.type==='custom'&&version?customView(stepRow,version):null
    if(view)version.view=view
    if(version&&c.input.facts===false&&stepType!=='qc'&&view!=='qc'){delete version.claims;delete version.facts}
    const status=documentStatuses(board,doc).find(x=>x.step===step)
    // A Checklist step shows the checklist itself: every item of the content template with its result.
    if(view==='checklist')version.checklist=customChecklist(version.checks)
    if(version&&stepRow?.type==='checklist'){
      const cat=await currentCatalog(c.q)
      version.checklist=checklistView(cat.contentTemplate(board.documents.find(x=>x.id===doc)),version.checks,cat.workflow('checklist'))
    }
    // Flagged items stay visible: this step's, and the document's across its steps (carried into the final document).
    const flagged={step:board.flagged.get(key)||0,document:flaggedCount(board,doc)}
    // A revision asked for from the view: shown as "Revision requested" until the assistant saves the next version.
    const rq=openRevision(board,doc),revision=rq?{n:rq.n,run:rq.run,by:rq.by,at:rq.at,threads:rq.threads}:null
    // resources: false (the view) leaves the document's sources out; it loads them when the user opens them.
    const res=c.access.canSeeResources&&c.input.resources!==false?await effectiveResources(c.q,pid,doc):null
    // stamp: the project's change stamp as of this read (workspace.stamp), so the view knows later whether to read again.
    const stamp=(await one(c.q,'SELECT max(id)::text AS id FROM ctis.audit WHERE project_id=$1',[pid]))?.id??'0'
    // REV-1: Approve on the current final version whatever is open; the confirmation names the blocking comments and the
    // placeholders. REV-2: whether Revise has something new to send.
    const fin=finalStatus(board,doc)
    let approve=null,revise=null
    if(isFinal&&current&&n&&!info.inProgress&&shownRun===info.complete){
      const body=version?.content??(await one(c.q,'SELECT content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,n]))?.content
      approve={n,version:'v'+shownRun,blocking:blockingCount(board,doc),placeholders:placeholderCount(body)}
      revise=await reviseState(c,board,doc)
    }
    // PERF-1, VIEW-5: the final version's run, step by step (the checkpoints the Checklist and Source QC tabs read), and the
    // run's checklist, which is small. Its facts load when the Source QC tab opens (version.facts).
    let run_steps=null,checklists=null
    if(isFinal&&n&&shownRun){
      const made=await c.q('SELECT step_id,n FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND run=$3 ORDER BY n',[pid,doc,shownRun])
      run_steps=info.steps.filter(id=>c.access.canSeeStep(doc,id)).map(id=>{const st=board.steps.find(x=>x.id===id);return {deliverable:doc+'-'+id,step:id,type:st?.type,name:st?.name,n:made.filter(x=>x.step_id===id).at(-1)?.n??null}})
      // A custom step's sidebar: checklist (its labelled checks join the Checklist tab), qc (its facts join Source QC) or comments.
      for(const x of run_steps.filter(x=>x.type==='custom'&&x.n)){
        const v=await one(c.q,'SELECT checks,claims FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,x.step,x.n])
        x.view=customView(board.steps.find(st=>st.id===x.step),v);x.checks=v?.checks??[]
      }
      const cls=run_steps.filter(x=>(x.type==='checklist'||x.view==='checklist')&&x.n)
      if(cls.length){
        const cat=await currentCatalog(c.q),tpl=cat.contentTemplate(board.documents.find(x=>x.id===doc)),wf=cat.workflow('checklist')
        checklists=[]
        for(const x of cls){
          if(x.type==='custom'){checklists.push({deliverable:x.deliverable,name:x.name,n:x.n,items:customChecklist(x.checks)});continue}
          const v=await one(c.q,'SELECT checks FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,x.step,x.n])
          checklists.push({deliverable:x.deliverable,name:x.name,n:x.n,items:checklistView(tpl,v?.checks,wf)})}
      }
      for(const x of run_steps)delete x.checks
    }
    // December 2026: steps done by a person on the final version shown, and whether this user can mark them done.
    const canSign=c.access.owner||c.access.projectRole==='editor'
    const person_steps=isFinal&&n&&shownRun?personSteps(board,doc).map(st=>{const off=signoffOf(board,doc,st.id,shownRun)
      return {step:st.id,name:st.name,instruction:st.instruction,done:off?{by:off.by,at:off.at,note:off.note||''}:null,
        can_mark:canSign&&current&&shownRun===info.complete&&!info.inProgress}}):[]
    return {deliverable:c.input.deliverable,document:d,step:s,status,flagged,revision,final:fin,versions,version,threads,threads_scope:isFinal&&n?'document':'step',approve,revise,run_steps,checklists,person_steps,
      ...(unchanged?{version_unchanged:n}:{}),stamp,
      first_step:applicableSteps(board,doc)[0]?.id===step,redaction:redactionStatus(board,doc),
      role:c.access.role(doc,step),resources:res,can_see_resources:!!c.access.canSeeResources}
  }},

  // PERF-1: the facts of a Source QC version, read when the Source QC tab opens (not with the document).
  'version.facts':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,c.input.deliverable)
    const v=await one(c.q,'SELECT n,run,claims,facts FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,doc,step,c.input.n])
    check(v,'Version '+c.input.n+' of '+c.input.deliverable+' not found',404)
    return {deliverable:c.input.deliverable,n:v.n,run:v.run,claims:v.claims??[],facts:v.facts??null}
  }},
  'version.save':{project:true,write:true,async run(c){
    const i=c.input,q=c.q,pid=c.access.project.id
    const board=await loadBoard(q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    const cur=board.current.get(key),curN=cur?.n||0
    const docRow=board.documents.find(x=>x.id===doc),stepRow=board.steps.find(x=>x.id===step)
    // BOARD-5: no step runs on a supplied document; its file is recorded with document.supply.
    check(!docRow.supplied,doc+' is supplied by the sponsor: no step runs on it. Record its file with save_ctis action supply_document (a file the user gave you, a stored source, or held_outside), or ask the user to upload it in the workspace.',409)
    check(!docRow.not_required,doc+' is not required in this plan ('+docRow.not_required+').',409)
    const statuses=documentStatuses(board,doc),st=statuses.find(x=>x.step===step)
    check(st.status!=='not_applicable',i.deliverable+' is not part of the plan for this document',409)
    const info=runInfo(board,doc),idx=info.steps.indexOf(step),prevStep=info.steps[idx-1]
    const first=idx===0,revision=first?openRevision(board,doc):null
    // REV-4: a revision starts from the current version and saves changes only; what it does not name is copied unchanged.
    check(!(revision&&i.content),'A revision saves changes only: send the sections you change in changes; every other section of v'+info.complete+' is copied unchanged.',422)
    // RUN-3: the order of a run. A step saves once per run, after the step before it saved in the same run, on the
    // version it read (base). A refusal returns where the document is, so another conversation can pick it up there.
    const where=()=>{const n=nextStep(board),latest=[...info.inRun].map(([s,n])=>({step:s,n})).sort((a,b)=>info.steps.indexOf(b.step)-info.steps.indexOf(a.step))[0]
      return {run:info.latest,latest:latest?{deliverable:doc+'-'+latest.step,n:latest.n}:null,next:info.inProgress&&info.next?doc+'-'+info.next:null,next_step:n.stop?null:n.deliverable}}
    check(i.base===curN,(i.base<curN?'A newer version of '+i.deliverable+' exists (n '+curN+').':'base '+i.base+' does not match '+i.deliverable+': its current version is n '+curN+'.')+' Read it and retry with base '+curN+'.',409,{current:curN,...where()})
    let run
    if(first){
      // The first step starts a new run, unless the run in progress already has it.
      check(!(info.inProgress&&info.inRun.has(step)),doc+' is in the middle of run '+info.latest+': '+(info.next?'continue with '+doc+'-'+info.next:'it is finished')+'.',409,where())
      run=info.top+1
    }else{
      run=info.latest
      check(run>0&&info.inProgress,info.latest?doc+' v'+info.complete+' is complete. A new version starts from '+doc+'-'+info.steps[0]+'.':'Run '+doc+'-'+info.steps[0]+' first: '+i.deliverable+' works on its output.',409,{blocked_by:doc+'-'+info.steps[0],...where()})
      check(!info.inRun.has(step),i.deliverable+' was already saved in this run (v'+info.latest+'). '+(info.next?'Continue with '+doc+'-'+info.next+'.':''),409,where())
      check(info.inRun.has(prevStep),'Run '+doc+'-'+prevStep+' first: this step works on its output.',409,{blocked_by:doc+'-'+prevStep,...where()})
    }
    const prev=prevStep?{step:prevStep,version:info.inRun.get(prevStep)}:null
    // A requested revision that needs no change (every comment was resolved, so ignored, or answered without a change):
    // empty changes close the request without a new run, and the run moves on. The answers in addressed are still posted.
    const nothing=i.changes&&!i.content&&!i.changes.sections.length&&!i.changes.remove.length&&i.changes.title===undefined
    if(nothing&&revision){
      check(!i.findings.length,'Findings need a new version: send the changed sections.')
      for(const a of i.addressed)await address(c,await threadOfDocument(c,doc,a.thread,a.deliverable),a,null)
      await q("UPDATE ctis.revision_request SET status='done',done_version=$3,done_at=now() WHERE project_id=$1 AND document_id=$2 AND status='requested'",[pid,doc,info.complete])
      await q('DELETE FROM ctis.run_state WHERE project_id=$1 AND document_id=$2',[pid,doc])
      await touch(c)
      await audit(c,'revision.unchanged',i.deliverable,{run:info.complete,addressed:i.addressed.map(a=>a.thread),note:i.note??''})
      const after=await loadBoard(q,c.access.project)
      return {deliverable:i.deliverable,n:curN,run:info.complete,unchanged:true,status:documentStatuses(after,doc).find(x=>x.step===step),findings:[],
        flagged:{step:after.flagged.get(cell(doc,step))||0,document:flaggedCount(after,doc)},next:c.access.owner||c.access.projectRole==='editor'?nextStep(after):null}
    }
    check(!nothing,'changes hold no section: nothing to save. Send the sections you changed, or no changes to keep the input as it is.')
    const basis=prev?{step:prev.step,n:prev.version}:null
    // The first content step of an adapted document records which version of its reference it was drafted from.
    const ref=first&&referenceOf(board,doc),refUsed=ref&&(ref.approved?{document:ref.document,...ref.approved,approved:true}:ref.latest?{document:ref.document,...ref.latest,approved:false}:null)
    // What changes apply to (RUN-13, REV-4): a later step's input (the step before it in this run); a revision's first
    // step, the version under revision (the last step of the latest complete run).
    const inputOf=async(s,n)=>n?one(q,'SELECT content,claims,checks,facts,compared FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,s,n]):null
    const input=prev?await inputOf(prev.step,prev.version):info.complete?await inputOf(info.last,board.current.get(cell(doc,info.last))?.n):null
    let content=i.content,claims=i.claims??[],checks=i.checks,touched=null
    // Neither content nor changes: the step keeps its input as it is.
    if(!i.content&&!i.changes){
      check(prev,'Send the content: '+i.deliverable+' is the first step of '+doc+'.')
      content=input.content;claims=[...(input.claims??[]),...claims]
    }
    if(i.changes){
      check(input,'There is no version to change yet. Send the full content.',409)
      ;({content,touched}=applyChanges(input.content,i.changes))
      claims=[...(input.claims??[]).filter(x=>!touched.has(x.section)),...(i.claims??[])]
      // Checklist results it does not report again are kept.
      const again=new Set(i.checks.map(x=>x.id))
      checks=[...(input.checks??[]).filter(x=>!again.has(x.id)),...i.checks]
    }
    // TrialAgents AI raises only what a person must act on (catalog/workflow/findings.md); comments are for people.
    check(!i.findings.some(f=>f.category==='comment'),'Findings are only for what a person must act on: missing, conflict or decision. Fix everything else in the document and say what you corrected in note.')
    const ids=new Set(content.sections.map(s=>s.id))
    for(const x of [...claims,...i.findings,...checks])check(!x.section||ids.has(x.section),'Unknown section '+x.section)
    const resourcesNow=await effectiveResources(q,pid,doc)
    // RUN-9: a quote a Source QC claim gives must be in the stored text of its source, at the passage it names, after
    // whitespace is normalised. A source recorded by name only, or with no readable text, cannot be checked: counted.
    const quotes={checked:0,skipped:0}
    if(stepRow.type==='qc'){
      const norm=t=>String(t??'').replace(/\s+/g,' ').trim().toLowerCase(),missing=[]
      for(const x of i.claims??[]){
        if(x.kind!=='source')continue
        const r=x.source?.resource
        if(!r||!x.source.quote){quotes.skipped++;continue}
        const has=(await one(q,'SELECT count(*)::int AS n FROM ctis.resource_text WHERE resource_id=$1',[r])).n
        if(!has){quotes.skipped++;continue}
        const found=await one(q,"SELECT 1 FROM ctis.resource_text WHERE resource_id=$1 AND ($2::int IS NULL OR chunk=$2) AND position($3 in regexp_replace(lower(text),'\\s+',' ','g'))>0 LIMIT 1",[r,x.source.passage??null,norm(x.source.quote)])
        if(found)quotes.checked++;else missing.push({section:x.section,text:x.text,quote:x.source.quote,...(x.source.passage!=null?{passage:x.source.passage}:{})})
      }
      check(!missing.length,(missing.length===1?'A quote is':missing.length+' quotes are')+' not in the stored source text'+(missing.some(m=>m.passage!=null)?' at the passage named':'')+': '+missing.slice(0,5).map(m=>'"'+m.quote.slice(0,80)+'"').join('; ')+'. Quote the source word for word (read it with read_ctis what: sources), or cite it without a quote.',422,{quotes_not_found:missing.slice(0,20)})
    }
    // RUN-10: Style changes no fact. Each fact Source QC verified in this run must still read the same in its section,
    // unless the note says it was changed.
    if(stepRow.type==='style'){
      const qcStep=info.steps.find(s=>board.steps.find(x=>x.id===s)?.type==='qc'&&info.inRun.has(s))
      const qc=qcStep&&await inputOf(qcStep,info.inRun.get(qcStep))
      if(qc){
        const norm=t=>String(t??'').replace(/\*|__|\[\[|\]\]/g,'').replace(/\s+/g,' ').trim().toLowerCase()
        const text=new Map(content.sections.map(x=>[x.id,norm(sectionText(x))])),note=norm(i.note)
        const changed=(qc.claims??[]).filter(x=>x.located!==false&&x.text&&!(text.get(x.section)??'').includes(norm(x.text))&&!note.includes(norm(x.text)))
        check(!changed.length,'Style changes no fact. '+(changed.length===1?'This fact':'These facts')+' verified at Source QC '+(changed.length===1?'is':'are')+' no longer in the text: '+changed.slice(0,5).map(x=>'"'+x.text.slice(0,80)+'" ('+x.section+')').join('; ')+'. Keep the wording, or name each change in note.',422,{facts_changed:changed.slice(0,20).map(x=>({section:x.section,text:x.text}))})
      }
    }
    // Evidence: source name, version, location and the quoted sentence from the stored passage; the words located in the text.
    claims=await groundClaims(q,claims,{resources:new Map(resourcesNow.map(r=>[r.id,r])),sections:content.sections})
    const n=curN+1
    // RUN-14: the fact sheet (Source QC); RUN-15, RUN-18: the fact sheets a Checklist compared with, carried to the later
    // steps of the run so the final version knows them.
    const facts=stepRow.type==='qc'?(i.facts??null):(input&&prev?input.facts??null:null)
    // December 2026: only the fact sheets the Checklist says it used (i.compared) are kept, marked used; earlier versions
    // recorded every fact sheet offered, and those are no longer read as used (outdatedBy).
    const usedSheets=new Set(i.compared??[])
    const compared=stepRow.type==='checklist'?(await factSheets(c,board,doc)).filter(f=>usedSheets.has(f.document)).map(f=>({document:f.document,run:f.run,used:true})):(prev?input?.compared??[]:[])
    // Catalog items used, and for a Style step the filled Word file.
    const cat=await currentCatalog(q),guide=cat.contentTemplate(docRow)
    const used=[...i.catalog,...(guide?[{id:guide.id,version:guide.version}]:[])]
    let fileId=null
    const wordFindings=[]
    if(stepRow.type==='style'){
      const styling=cat.styling(docRow,guide)
      check(styling||!i.fill,'No styling is available for this document',409)
      if(styling){
        const tpl=styling.file,slots=styling.slots,unknown=Object.keys(i.fill??{}).filter(k=>!slots.some(x=>x.id===k))
        check(!unknown.length,'Unknown Word fields: '+unknown.join(', ')+'. Styling '+styling.item.id+' has: '+slots.map(x=>x.id).join(', '))
        const owner=c.access.project.owner_id,source=await catalogFile(q,cat.release,tpl.id)
        let r
        try{r=await fillTemplate(source.buffer,{kind:styling.kind,slots,values:i.fill??{},content,
          files:async id=>{const f=await readStoredFile(q,id);return f&&f.owner_id===owner?f:null}})}
        catch(e){check(false,'The Word file of styling '+styling.item.id+' could not be filled: '+e.message,422)}
        fileId=await storeFile(q,{ownerId:owner,name:docRow.filename+'_v'+run+'.docx',mime:DOCX,buffer:r.buffer})
        // Empty Word fields and images that could not be added are completed later: flagged, never blocking.
        for(const m of r.missing){const sl=slots.find(x=>x.id===m);wordFindings.push({category:'missing',severity:'flagged',text:'Fill the Word field '+m+(sl?.description?': '+sl.description:''),key:'word-'+m})}
        for(const img of r.images.filter(x=>!x.ok))wordFindings.push({category:'missing',severity:'flagged',text:'An image could not be added: upload it as a PNG or JPEG file in the workspace.',key:'image-'+img.file})
        for(const x of styling.chain)used.push({id:x.id,version:x.version})
      }
    }
    // RUN-20: drafted from a reference that is not approved: said in a comment that does not block, unless the user chose
    // to go ahead with it (set_reference_use).
    if(refUsed&&!refUsed.approved&&!referenceDecided(board,doc,ref)&&!i.findings.some(f=>f.key==='reference-unapproved'))
      wordFindings.push({category:'decision',severity:'flagged',key:'reference-unapproved',text:'Adapted from '+ref.document+' ('+ref.name+') v'+(runOfVersion(board,ref.document,refUsed.step,refUsed.n)??refUsed.n)+', which is not approved yet. If '+ref.document+' changes before approval, this document shows Reference changed.'})
    // P1-4: the cover letter's Draft names every document the plan marks Not required, with the reason: one that is not
    // in its text is a comment that does not block.
    if(docRow.code==='B1_cover-letter'&&stepRow.type==='draft'&&!docRow.supplied){
      const said=contentText(content).toLowerCase()
      for(const x of notRequiredOf(board,doc))if(!said.includes(x.name.toLowerCase())&&!(x.code&&said.includes(x.code.toLowerCase())))
        wordFindings.push({category:'missing',severity:'flagged',key:'not-required-'+x.document,...(content.sections.some(y=>y.id==='S08')?{section:'S08'}:{}),
          text:'The plan marks '+x.document+' '+x.name+(x.code?' ('+x.code+(x.variant?' '+x.variant:'')+')':'')+' as not required: '+x.reason+' Say so, with this reason, under Documents not submitted.'})
    }
    // P1-5: the wording of a licensed instrument is never drafted. A Draft that leaves its placeholder always carries the
    // blocking comment asking for the licensed text (the assistant's own, or this one when it gave none).
    if(stepRow.type==='draft'&&!docRow.supplied){
      const m=/\[\[Licensed (?:text|instructions) of ([^\]]{1,300})\]\]/i.exec(contentText(content))
      if(m&&!i.findings.some(f=>f.key==='licensed-text'))
        wordFindings.push({category:'missing',severity:'input_required',key:'licensed-text',
          text:'Give the licensed text of '+m[1].trim()+' from the licence holder: its wording cannot be drafted. Upload the licensed file on this document (it replaces the draft), or give it in the chat.'})
    }
    const findings=[...i.findings,...wordFindings.filter(w=>!i.findings.some(f=>f.key===w.key))]
    await q(`INSERT INTO ctis.version(project_id,document_id,step_id,n,content,claims,fill,file_id,basis,resources,catalog,note,actor,actor_name,source,reference,supplied,checks,run,facts,compared)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [pid,doc,step,n,json(content),json(claims),i.fill?json(i.fill):null,fileId,json(basis),json(resourcesNow),json(used),i.note,c.user.id,person(c.user),c.source,refUsed?json(refUsed):null,null,json(checks),run,facts?json(facts):null,json(compared)])
    // VER-3: a new run starts with the document's open comments carried over to it.
    if(first)await q("UPDATE ctis.thread SET run=$3 WHERE project_id=$1 AND document_id=$2 AND status='open'",[pid,doc,run])
    // Findings: re-reported keys keep their thread and number; in a revision, findings on untouched sections carry over; others are superseded.
    const open=await q("SELECT id,number,key,anchor FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND kind='finding' AND status='open'",[pid,doc,step])
    const keep=new Set(),saved=[],ignored=[]
    let number=await nextNumber(q,pid,doc,step)
    for(const f of findings){
      const anchor=json({section:f.section,quote:f.quote})
      const known=f.key&&await one(q,'SELECT id,number,status,resolved_source FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND key=$4',[pid,doc,step,f.key])
      // REV-6: resolved stays resolved. A key a person resolved or ignored, on any step of the document, is dropped: the
      // document keeps the default wording or the blank. Unless the section's text changed since: then it is raised again.
      const gone=f.key&&await one(q,"SELECT step_id,number,version_n,anchor,status,resolved_source FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND key=$3 AND status='resolved' ORDER BY resolved_at DESC NULLS LAST LIMIT 1",[pid,doc,f.key])
      const stillOpen=f.key&&await one(q,"SELECT 1 FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND key=$3 AND status='open' LIMIT 1",[pid,doc,f.key])
      if(gone&&!stillOpen&&resolvedByPerson(gone)&&!await sectionChangedSince(q,pid,doc,gone,f.section??gone.anchor?.section,content)){
        ignored.push({number:gone.number,key:f.key,text:f.text});continue
      }
      const sev=f.severity??'input_required'
      if(known){
        await q("UPDATE ctis.thread SET category=$2,text=$3,anchor=$4,version_n=$5,severity=$6,assumed=$7,status='open',resolved_by=NULL,resolved_source=NULL,resolved_at=NULL WHERE id=$1",[known.id,f.category,f.text,anchor,n,sev,f.assumed??null])
        keep.add(known.id);saved.push({number:known.number,category:f.category,severity:sev,text:f.text})
      }else{
        await q(`INSERT INTO ctis.thread(id,project_id,document_id,step_id,number,kind,category,version_n,anchor,text,key,actor,actor_name,source,severity,assumed,run)
          VALUES($1,$2,$3,$4,$5,'finding',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,[randomUUID(),pid,doc,step,number,f.category,n,anchor,f.text,f.key??null,c.user.id,person(c.user),c.source,sev,f.assumed??null,run])
        saved.push({number:number++,category:f.category,severity:sev,text:f.text})
      }
    }
    for(const t of open){
      if(keep.has(t.id))continue
      if(touched&&!touched.has(t.anchor?.section))await q('UPDATE ctis.thread SET version_n=$2 WHERE id=$1',[t.id,n])
      else await q("UPDATE ctis.thread SET status='resolved',resolved_by='system',resolved_source='system',resolved_at=now() WHERE id=$1",[t.id])
    }
    for(const a of i.addressed)await address(c,await threadOfDocument(c,doc,a.thread,a.deliverable,step),a,run)
    await q('UPDATE ctis.thread SET run=$4 WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND run IS DISTINCT FROM $4 AND version_n=$5',[pid,doc,step,run,n])
    await snapshotFindings(q,pid,doc,step,n)
    await touch(c)
    await audit(c,'version.saved',i.deliverable,{n,run,mode:i.changes?'changes':'full',findings:saved.length,addressed:i.addressed.map(a=>a.thread)})
    // The revision the user asked for starts with this run (Revision running until its last step saves).
    if(first)await q("UPDATE ctis.revision_request SET status='done',done_version=$3,done_at=now() WHERE project_id=$1 AND document_id=$2 AND status='requested'",[pid,doc,run])
    // RUN-7: where the run is now. A finished run leaves no state; the next step otherwise, touched now.
    const nextInRun=info.steps[idx+1]
    if(nextInRun)await q(`INSERT INTO ctis.run_state(project_id,document_id,run,step_id,holder,at,refused,failed,reason) VALUES($1,$2,$3,$4,$5,now(),0,false,'')
      ON CONFLICT(project_id,document_id) DO UPDATE SET run=EXCLUDED.run,step_id=EXCLUDED.step_id,holder=EXCLUDED.holder,at=now(),refused=0,failed=false,reason=''`,[pid,doc,run,nextInRun,c.source])
    else{
      await q('DELETE FROM ctis.run_state WHERE project_id=$1 AND document_id=$2',[pid,doc])
      // REV-3, VER-3: the finished version carries every open comment, also those added while it was made.
      await q("UPDATE ctis.thread SET run=$3 WHERE project_id=$1 AND document_id=$2 AND status='open' AND (run IS NULL OR run<$3)",[pid,doc,run])
    }
    // COM-5: a saved version emails nobody; what needs a person shows on the board and in the document view.
    const after=await loadBoard(q,c.access.project)
    const carried=flaggedCount(after,doc)
    const notFound=claims.filter(x=>x.located===false).map(x=>({section:x.section,text:x.text}))
    const unchecked=claims.filter(x=>x.kind==='source'&&x.source?.checked===false).map(x=>({section:x.section,text:x.text,passage:x.source.passage}))
    // Round 11: final_ready says this save finished the run (its last applicable step): only then does the workspace
    // inside the assistant open the document; earlier steps keep the plan on screen.
    const finalReady=runInfo(after,doc).complete===run
    return {deliverable:i.deliverable,n,run,version:'v'+run,final_ready:finalReady,status:documentStatuses(after,doc).find(x=>x.step===step),findings:saved,...(ignored.length?{ignored}:{}),flagged:{step:after.flagged.get(cell(doc,step))||0,document:carried},
      ...(stepRow.type==='qc'?{quotes}:{}),...(compared.length&&stepRow.type==='checklist'?{compared}:{}),
      ...(notFound.length?{claims_not_in_text:notFound.slice(0,20)}:{}),...(unchecked.length?{claims_passage_missing:unchecked.slice(0,20)}:{}),file:fileId?docRow.filename+'_v'+run+'.docx':null,
      next:c.access.owner||c.access.projectRole==='editor'?nextStep(after,{prefer:doc}):null}
  }},

  // A supplied document's file, recorded on its first step: uploaded (by a person or by the assistant from a file the
  // user gave it), a stored source, or confirmed as held outside TrialAgents CTIS. It is not drafted.
  'document.supply':{project:true,write:true,async run(c){
    const i=c.input,q=c.q,pid=c.access.project.id,board=await loadBoard(q,c.access.project)
    const d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(i.document),'Document '+i.document+' not found',404)
    const wantsRedacted=!!(i.redacted_resource||i.redacted_file),givesFull=!!(i.resource||i.file||i.held_outside)
    // P1-3: a generate_if_missing document is drafted only while the sponsor gives none; their file replaces it.
    const rule=d.source_rule??(await currentCatalog(q)).sourceRule(d,{submission_type:c.access.project.submission_type})
    const replaces=!d.supplied&&rule==='generate_if_missing'&&givesFull
    check(d.supplied||replaces,rule==='generate'?i.document+' is always drafted (source rule generate): it takes no supplied file.'
      :i.document+' is not marked as supplied in the plan. Save the plan with supplied: true for it first.',409)
    const first=applicableSteps(board,d.id)[0];check(first,i.document+' has no step that applies',409)
    requireEdit(c.access,d.id,first.id)
    const owner=c.access.project.owner_id,key=cell(d.id,first.id)
    // The generated runs stay as History (the latest complete one is named in the answer); the row becomes Supplied, the
    // assistant's open findings on them close, and an open revision request or run on them ends. Documents adapted from it
    // or compared with it show Outdated (outdatedBy).
    let replaced=null
    if(replaces){
      const info=runInfo(board,d.id)
      replaced=info.complete?'v'+info.complete:info.latest?'v'+info.latest:null
      await q('UPDATE ctis.document SET supplied=true WHERE project_id=$1 AND id=$2',[pid,d.id])
      await q("UPDATE ctis.thread SET status='resolved',resolved_by='system',resolved_source='system',resolved_at=now() WHERE project_id=$1 AND document_id=$2 AND kind='finding' AND status='open'",[pid,d.id])
      await q("UPDATE ctis.revision_request SET status='cancelled',done_at=now() WHERE project_id=$1 AND document_id=$2 AND status='requested'",[pid,d.id])
      await q('DELETE FROM ctis.run_state WHERE project_id=$1 AND document_id=$2',[pid,d.id])
      await audit(c,'document.replaced_by_supplied',d.id,{generated:replaced})
      d.supplied=true
    }
    if(wantsRedacted)check(needsRedaction(d),d.id+' is not published in CTIS, so it needs no redacted version.',409)
    if(!givesFull)check(board.current.get(key)?.supplied,'Give '+d.id+'\'s full file too (file or resource), or held_outside: true if the sponsor keeps the full version outside TrialAgents CTIS. The redacted version is recorded with it.',409)
    // A stored source of this project: its file, kind and text.
    async function fromResource(id){
      const ok=await one(q,`SELECT 1 FROM ctis.project_resource WHERE project_id=$1 AND resource_id=$2 UNION SELECT 1 FROM ctis.document_resource_override WHERE project_id=$1 AND resource_id=$2 AND op='add'`,[pid,id])
      check(ok,'That source is not used in this project',404)
      const r=await one(q,'SELECT r.name,r.file_id,r.scanned_pages,r.total_pages,f.name AS file_name,f.mime FROM ctis.resource r LEFT JOIN ctis.file f ON f.id=r.file_id WHERE r.id=$1',[id])
      check(r.file_id,'That source has no stored file. Ask the user to upload it in the workspace.',409)
      return {fileId:r.file_id,name:r.file_name,kind:kindOf(r.file_name,r.mime),scanned:r.scanned_pages,pages:r.total_pages}
    }
    async function fromUpload(file){
      const buffer=Buffer.from(file.content_base64,'base64'),kind=kindOf(file.name,file.mime)
      check(kind,'Upload a PDF, Word (.docx) or text file')
      check(buffer.length<=MAX_FILE_BYTES,'Files can be up to 25 MB',413)
      let text;try{text=await extractText(buffer,kind)}catch{check(false,'The file could not be read. Check that it is not password protected or damaged.')}
      return {fileId:await storeFile(q,{ownerId:owner,name:file.name,mime:mimeOfKind[kind],buffer}),name:file.name,kind,chunks:text.chunks,scanned:text.scanned,pages:text.pages}
    }
    let n=board.current.get(key)?.n||0,supplied=board.current.get(key)?.supplied??null,chunks=[],name='',kind=null,scan={scanned:0,pages:null}
    if(givesFull){
      let fileId=null,resource=null
      if(i.file){const u=await fromUpload(i.file);fileId=u.fileId;name=u.name;kind=u.kind;chunks=u.chunks;scan=u}
      else if(i.resource){const r=await fromResource(i.resource);fileId=r.fileId;name=r.name;kind=r.kind;resource=i.resource;scan=r
        chunks=await q("SELECT locator,text FROM ctis.resource_text WHERE resource_id=$1 AND origin='file' ORDER BY chunk",[i.resource])}
      const when=new Date().toISOString().slice(0,10)
      const content=i.held_outside
        ?{title:d.name,sections:[{id:'S01',heading:'Held outside TrialAgents CTIS',blocks:[{type:'note',tone:'info',
          text:'The final file is held by the sponsor outside TrialAgents CTIS'+(i.sponsor_version?' (version '+i.sponsor_version+')':'')+'. Confirmed as ready by '+person(c.user)+' ('+c.source+') on '+when+'.'}]}]}
        :suppliedContent(d.name,chunks)
      // Only a file that was given can be unreadable; one held outside has no text to read.
      const readable=(i.file||i.resource)?readableNote(name,textState(chunks.length,scan.scanned,scan.pages)):null
      if(!content.sections.length)content.sections.push({id:'S01',heading:'',blocks:[{type:'note',tone:'warning',text:readable}]})
      else if(readable)content.sections[0].blocks=[{type:'note',tone:'warning',text:readable},...content.sections[0].blocks].slice(0,400)
      supplied={name:i.held_outside?'':name,kind:kind??null,held_outside:i.held_outside,sponsor_version:i.sponsor_version,...(resource?{resource}:{})}
      n=n+1
      // Each supplied file is a version of its own (Supplied vN).
      await q(`INSERT INTO ctis.version(project_id,document_id,step_id,n,content,claims,file_id,basis,resources,catalog,note,actor,actor_name,source,supplied,run)
        VALUES($1,$2,$3,$4,$5,'[]',$6,NULL,$7,'[]',$8,$9,$10,$11,$12,$13)`,
        [pid,d.id,first.id,n,json(content),fileId,json(await effectiveResources(q,pid,d.id)),i.note||(i.held_outside?'Held outside TrialAgents CTIS':'Supplied: '+name),c.user.id,person(c.user),c.source,json(supplied),runInfo(board,d.id).latest+1])
      // A new file supersedes the findings on the previous one.
      await q("UPDATE ctis.thread SET status='resolved',resolved_by='system',resolved_source='system',resolved_at=now() WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND kind='finding' AND status='open'",[pid,d.id,first.id])
      await audit(c,'document.supplied',d.id+'-'+first.id,{n,file:name||null,held_outside:i.held_outside,resource})
    }
    // The sponsor's own redacted version: recorded as this document's redacted version for the supplied file n.
    let redacted=null
    if(wantsRedacted){
      const r=i.redacted_file?await fromUpload(i.redacted_file):await fromResource(i.redacted_resource)
      const rn=(await one(q,'SELECT coalesce(max(n),0)+1 AS n FROM ctis.redaction WHERE project_id=$1 AND document_id=$2',[pid,d.id])).n
      await q(`INSERT INTO ctis.redaction(project_id,document_id,n,step_id,version_n,file_id,content,method,terms,pages,warnings,note,actor,actor_name,source)
        VALUES($1,$2,$3,$4,$5,$6,NULL,'supplied','[]','[]','[]',$7,$8,$9,$10)`,
        [pid,d.id,rn,first.id,n,r.fileId,'Redacted version supplied: '+r.name,c.user.id,person(c.user),c.source])
      await audit(c,'document.redaction_supplied',d.id,{n:rn,for_version:n,file:r.name,resource:i.redacted_resource??null})
      redacted={n:rn,file:r.name}
    }
    await touch(c)
    const after=await loadBoard(q,c.access.project)
    return {deliverable:d.id+'-'+first.id,n,supplied,...(redacted?{redacted}:{}),...(replaces?{replaced_generated:replaced}:{}),passages:chunks.length,
      ...(givesFull&&!i.held_outside&&kind==='pdf'?(st=>({text:st.text,note:readableNote(name,st)}))(textState(chunks.length,scan.scanned,scan.pages)):{note:null}),
      next:c.access.owner||c.access.projectRole==='editor'?nextStep(after):null}
  }},

  // What the assistant needs to prepare a redacted version: the approved final text, the file kind and the redaction guide.
  'redaction.context':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),{d,f,v,file,kind}=await finalForRedaction(c,board,c.input.document)
    const prev=await one(c.q,'SELECT n,version_n,terms,note FROM ctis.redaction WHERE project_id=$1 AND document_id=$2 ORDER BY n DESC LIMIT 1',[c.access.project.id,d.id])
    const cat=await currentCatalog(c.q),guide=cat.workflow('redaction').map(w=>({id:w.id,name:w.name,version:w.version,text:w.body}))
    return {project:c.access.project.id,
      document:{id:d.id,name:d.name,code:d.code,variant:d.variant,part:d.part,country:d.country,language:d.language,filename:d.filename,supplied:d.supplied},
      final:{deliverable:d.id+'-'+f.step,version:f.version,file:file?{name:file.name,kind}:null},
      content:v.content,status:redactionStatus(board,d.id),
      previous:prev?{n:prev.n,from_version:prev.version_n,terms:prev.terms,note:prev.note}:null,
      // RED-3: the team's comments on the redacted version, answered by the next one.
      comments:(await c.q("SELECT text,quote,actor_name AS by,n AS on_redaction FROM ctis.redaction_comment WHERE project_id=$1 AND document_id=$2 AND status='open' ORDER BY id",[c.access.project.id,d.id])),
      instructions:guide,
      output:kind==='pdf'
        ?'The final document is a PDF. Before redacting, ask the user to choose: upload the Word version as a new supplied version (best), or redact this PDF with the pages that contain redactions turned into images (their text can no longer be copied or searched). Then save_ctis action save_redaction with document '+d.id+', terms and pdf_method: pages_as_images.'
        :'save_ctis action save_redaction with document '+d.id+' and terms: each exact text to redact as it appears in the document, with its category. The server redacts the approved file and checks the result.'
          // RED-6: the terms of the earlier redacted version are offered again; RED-3: the comments change them.
          +(prev?' Start from previous.terms (the redaction of v'+prev.version_n+'): keep each one that is still in the text, and add what is new.':'')
          +' Apply each of comments (the team\'s comments on the earlier redacted version): add, remove or correct terms as asked.'}
  }},
  'redaction.save':{project:true,write:true,async run(c){
    check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can redact documents',403)
    const i=c.input,q=c.q,pid=c.access.project.id,board=await loadBoard(q,c.access.project)
    const {d,f,v,file,kind}=await finalForRedaction(c,board,i.document)
    check(kind!=='pdf'||i.pdf_method,'The final document of '+d.id+' is a PDF. Ask the user to choose: upload the Word version (as a new supplied version) or redact the PDF with the affected pages turned into images; then call again with pdf_method: pages_as_images.',409)
    const base=d.filename+'_redacted_v'+f.version
    let r,method,fileId=null,content=null
    try{
      if(kind==='docx'){r=await redactDocx(file.buffer,i.terms);method='docx'}
      else if(kind==='pdf'){r=await redactPdf(file.buffer,i.terms,{title:base});method='pdf_pages_as_images'}
      else if(kind==='text'){
        const t=redactContent({title:'',sections:[{id:'S01',heading:'',blocks:[{type:'paragraph',text:file.buffer.toString('utf8')}]}]},i.terms)
        r={buffer:Buffer.from(t.content.sections[0].blocks[0].text),terms:t.terms,warnings:[],pages:[]};method='text'
      }else{r=redactContent(v.content,i.terms);method='text';content=r.content;r.warnings=[];r.pages=[]}
    }catch(e){check(false,e.message,e.status??422)}
    if(r.buffer)fileId=await storeFile(q,{ownerId:c.access.project.owner_id,name:base+(kind==='content'?'.txt':extOf(mimeOfKind[kind])),mime:mimeOfKind[kind]??'text/plain',buffer:r.buffer})
    const n=(await one(q,'SELECT coalesce(max(n),0)+1 AS n FROM ctis.redaction WHERE project_id=$1 AND document_id=$2',[pid,d.id])).n
    const terms=r.terms.map(t=>({text:t.text,category:t.category,reason:t.reason??'',count:t.count}))
    await q(`INSERT INTO ctis.redaction(project_id,document_id,n,step_id,version_n,file_id,content,method,terms,pages,warnings,note,actor,actor_name,source)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [pid,d.id,n,f.step,f.version,fileId,content?json(content):null,method,json(terms),json(r.pages),json(r.warnings),i.note,c.user.id,person(c.user),c.source])
    // RED-3: the comments on the earlier redacted version are answered by this one.
    const answered=await q("UPDATE ctis.redaction_comment SET status='answered',answered_in=$3 WHERE project_id=$1 AND document_id=$2 AND status='open' RETURNING id",[pid,d.id,n])
    await touch(c)
    await audit(c,'document.redacted',d.id,{n,from_version:f.version,method,redactions:terms.reduce((a,t)=>a+t.count,0),pages:r.pages,comments_answered:answered.length})
    return {document:d.id,n,from:{deliverable:d.id+'-'+f.step,version:f.version},method,
      file:kind==='content'?base+'.txt':base+extOf(mimeOfKind[kind]),
      found:terms.filter(t=>t.count).map(t=>({text:t.text,category:t.category,count:t.count})),
      not_found:terms.filter(t=>!t.count).map(t=>t.text),pages_as_images:r.pages,warnings:r.warnings,comments_answered:answered.length}
  }},
  // Deviation statement (only where the content template is a required national template): what the approved final
  // document changes in the national template's fixed text, and why. Made after the final document is approved.
  'deviation.context':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===c.input.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+c.input.document+' not found',404)
    const cat=await currentCatalog(c.q),tpl=cat.contentTemplate(d),nat=tpl?.header.national_template
    check(nat,d.id+' does not use a required national template, so it needs no deviation statement.',409)
    const f=finalStatus(board,d.id)
    check(f.status===APPROVED||f.approved,'Approve the final document of '+d.id+' first: the deviation statement describes the final document.',409)
    const v=await one(c.q,'SELECT content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,d.id,f.step,f.version])
    return {project:c.access.project.id,document:{id:d.id,name:d.name,code:d.code,variant:d.variant,country:d.country,language:d.language},
      final:{deliverable:d.id+'-'+f.step,version:f.version},content:v.content,
      national_template:{...nat,id:tpl.id,version_in_catalog:tpl.version,text:tpl.body},
      instructions:cat.workflow('deviation').map(w=>({id:w.id,version:w.version,text:w.body})),
      output:'save_ctis action save_deviation with document '+d.id+' and deviations: one entry per change to the national template\'s fixed text or structure (section, the template text, the change, the reason). An empty list states that the final document follows the template without deviations.'}
  }},
  'deviation.save':{project:true,write:true,async run(c){
    check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can make deviation statements',403)
    const i=c.input,q=c.q,pid=c.access.project.id,board=await loadBoard(q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+i.document+' not found',404)
    const cat=await currentCatalog(q),tpl=cat.contentTemplate(d),nat=tpl?.header.national_template
    check(nat,d.id+' does not use a required national template, so it needs no deviation statement.',409)
    const f=finalStatus(board,d.id)
    check(f.status===APPROVED||f.approved,'Approve the final document of '+d.id+' first.',409)
    const rows=[['Section','National template text','Change in this document','Reason'],...i.deviations.map(x=>[x.section,x.template_text,x.change,x.reason])]
    const content={title:'Deviations from the national template: '+d.name,sections:[
      {id:'S01',heading:'Document and template',blocks:[{type:'table',header:false,style:'info',rows:[
        ['Document',d.name+' ('+d.filename+', final version '+f.version+')'],['National template',nat.name+(nat.version?' ('+nat.version+')':'')],['Issued by',nat.authority],['Rule',nat.rule]]}]},
      {id:'S02',heading:'Deviations',blocks:i.deviations.length?[{type:'table',header:true,style:'standard',rows}]:[{type:'paragraph',text:'The document follows the national template without deviations from its fixed text or structure.'}]}]}
    const n=(await one(q,'SELECT coalesce(max(n),0)+1 AS n FROM ctis.deviation WHERE project_id=$1 AND document_id=$2',[pid,d.id])).n
    const file=await deviationFile(c,d,content,f.version)
    const fileId=await storeFile(q,{ownerId:c.access.project.owner_id,name:file.name,mime:file.mime,buffer:file.buffer})
    await q(`INSERT INTO ctis.deviation(project_id,document_id,n,step_id,version_n,template,items,content,file_id,note,actor,actor_name,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [pid,d.id,n,f.step,f.version,json({id:tpl.id,...nat}),json(i.deviations),json(content),fileId,i.note,c.user.id,person(c.user),c.source])
    await touch(c)
    await audit(c,'document.deviations',d.id,{n,from_version:f.version,deviations:i.deviations.length})
    return {document:d.id,n,from:{deliverable:d.id+'-'+f.step,version:f.version},deviations:i.deviations.length,file:file.name}
  }},
  'deviation.file':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===c.input.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+c.input.document+' not found',404)
    const n=c.input.n??board.deviations.get(d.id)?.n;check(n,'There is no deviation statement for '+d.id+' yet',404)
    const r=await one(c.q,'SELECT file_id FROM ctis.deviation WHERE project_id=$1 AND document_id=$2 AND n=$3',[c.access.project.id,d.id,n]);check(r,'Not found',404)
    const f=await readStoredFile(c.q,r.file_id)
    return {name:f.name,mime:f.mime,size:f.size,content_base64:f.buffer.toString('base64')}
  }},

  // RED-1, RED-2, RED-4: the redacted version in the document view: its file, its comments, and the Redactions list
  // (term, category, place), which holds the redacted text and so goes only to people who can read the final version.
  'redaction.read':{project:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+i.document+' not found',404)
    const n=i.n??board.redactions.get(d.id)?.n
    check(n,'There is no redacted version of '+d.id+' yet',404)
    const pid=c.access.project.id
    const r=await one(c.q,'SELECT n,step_id,version_n,file_id,content,method,terms,pages,warnings,note,actor_name,source,created_at FROM ctis.redaction WHERE project_id=$1 AND document_id=$2 AND n=$3',[pid,d.id,n])
    check(r,'Redacted version not found',404)
    const all=await c.q('SELECT n,version_n,method,actor_name,created_at FROM ctis.redaction WHERE project_id=$1 AND document_id=$2 ORDER BY n',[pid,d.id])
    const full=c.access.canSeeStep(d.id,r.step_id),run=v=>runOfVersion(board,d.id,r.step_id,v)??v
    let file=null
    if(r.file_id){const f=await readStoredFile(c.q,r.file_id);file={name:f.name,mime:f.mime,size:f.size,...(i.file&&f.mime===DOCX?{content_base64:f.buffer.toString('base64')}:{})}}
    let terms=null
    if(full){const v=await one(c.q,'SELECT content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,d.id,r.step_id,r.version_n])
      terms=r.terms.map(t=>({text:t.text,category:t.category,reason:t.reason??'',count:t.count??null,places:placesOf(v?.content,t.text)}))}
    const comments=await c.q('SELECT id,n,text,quote,status,answered_in,actor_name,source,created_at,actor=$3 AS mine FROM ctis.redaction_comment WHERE project_id=$1 AND document_id=$2 ORDER BY id',[pid,d.id,c.user.id])
    const st=redactionStatus(board,d.id),editor=c.access.owner||c.access.projectRole==='editor'
    return {document:{id:d.id,name:d.name,code:d.code,filename:d.filename,language:d.language,supplied:!!d.supplied},n:r.n,
      redactions:all.map(x=>({n:x.n,version:'v'+run(x.version_n),method:x.method,by:x.actor_name,at:x.created_at})),
      from:{deliverable:d.id+'-'+r.step_id,n:r.version_n,version:'v'+run(r.version_n)},method:r.method,status:st,file,
      text:!r.file_id&&r.content?contentText(r.content):null,pages:r.pages,warnings:r.warnings,note:r.note,by:r.actor_name,at:r.created_at,
      terms,terms_refused:!full,comments,can_comment:true,can_redact:editor&&full&&r.method!=='supplied',
      // RED-6: out of date: the terms of this version are offered again for the new final version.
      ...(st.status==='outdated'&&full&&r.method!=='supplied'?{offer:{final:'v'+(finalStatus(board,d.id).run??st.final),terms:r.terms.length}}:{})}
  }},
  'redaction.comment':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+i.document+' not found',404)
    const r=await one(c.q,'SELECT n FROM ctis.redaction WHERE project_id=$1 AND document_id=$2 AND n=$3',[c.access.project.id,d.id,i.n])
    check(r,'Redacted version not found',404)
    const row=await one(c.q,'INSERT INTO ctis.redaction_comment(project_id,document_id,n,text,quote,actor,actor_name,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [c.access.project.id,d.id,i.n,i.text,i.quote??null,c.user.id,person(c.user),c.source])
    await touch(c)
    await audit(c,'redaction.commented',d.id,{n:i.n,id:row.id})
    const comments=await c.q('SELECT id,n,text,quote,status,answered_in,actor_name,source,created_at,actor=$3 AS mine FROM ctis.redaction_comment WHERE project_id=$1 AND document_id=$2 ORDER BY id',[c.access.project.id,d.id,c.user.id])
    return {document:d.id,id:row.id,comments}
  }},
  'redaction.file':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===c.input.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+c.input.document+' not found',404)
    const n=c.input.n??board.redactions.get(d.id)?.n
    check(n,'There is no redacted version of '+d.id+' yet',404)
    const f=await redactedFile(c,d,n)
    return {name:f.name,mime:f.mime,size:f.buffer.length,content_base64:f.buffer.toString('base64')}
  }},

  // Restore an earlier final version: it becomes the next version (a run of its own, with that final checkpoint only).
  // Checkpoints of other steps are read-only in History (VER-2).
  'version.restore':{project:true,write:true,people:true,async run(c){
    const i=c.input,q=c.q,pid=c.access.project.id
    const board=await loadBoard(q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    const info=runInfo(board,doc),curN=board.current.get(key)?.n||0
    check(i.base===curN,'A newer version of '+i.deliverable+' exists.',409,{current:curN})
    check(step===info.last,'Only a final version can be restored. Earlier steps are checkpoints in History.',409)
    // P1-3: the sponsor's file replaced the generated versions; they are History only.
    check(!board.documents.find(x=>x.id===doc)?.supplied,doc+' is supplied by the sponsor: its generated versions are History and cannot be restored.',409)
    check(!info.inProgress,'A new version of '+doc+' is being made. Restore when it is finished or cancelled.',409)
    check(i.n<curN,'Choose an earlier version to restore')
    const n=curN+1,run=info.top+1
    const v=await one(q,`INSERT INTO ctis.version(project_id,document_id,step_id,n,content,claims,fill,file_id,basis,resources,catalog,note,restored_from,actor,actor_name,source,supplied,run,facts,compared)
      SELECT project_id,document_id,step_id,$5,content,claims,fill,file_id,basis,resources,catalog,'Restored from '||$9,n,$6,$7,$8,supplied,$10,facts,compared FROM ctis.version
      WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4 RETURNING n`,[pid,doc,step,i.n,n,c.user.id,person(c.user),c.source,'v'+(runOfVersion(board,doc,step,i.n)??i.n),run])
    check(v,'Version '+i.n+' not found',404)
    // The restored version's own findings come back on their original threads; the current ones are superseded.
    const {findings}=await one(q,'SELECT findings FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,i.n])
    await q("UPDATE ctis.thread SET status='resolved',resolved_by='system',resolved_source='system',resolved_at=now() WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND kind='finding' AND status='open'",[pid,doc,step])
    for(const f of findings)await q("UPDATE ctis.thread SET status='open',category=$5,text=$6,anchor=$7,version_n=$8,severity=$9,run=$10,assumed=$11,resolved_by=NULL,resolved_source=NULL,resolved_at=NULL WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND number=$4",
      [pid,doc,step,f.number,f.category,f.text,json(f.anchor),n,f.severity??'input_required',run,f.assumed??null])
    await q("UPDATE ctis.thread SET run=$3 WHERE project_id=$1 AND document_id=$2 AND status='open'",[pid,doc,run])
    await snapshotFindings(q,pid,doc,step,n)
    await touch(c)
    await audit(c,'version.restored',i.deliverable,{n,run,from:i.n})
    return {deliverable:i.deliverable,n,run}
  }},

  'comment.create':{project:true,write:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable),pid=c.access.project.id
    requireComment(c.access,doc,step)
    check(i.version<=(board.current.get(key)?.n||0),'Version '+i.version+' not found',404)
    await mentionable(c,i.mentions)
    const number=await nextNumber(c.q,pid,doc,step)
    // A comment belongs to the run of the version it was made on (REV-3: one made while a revision runs is carried to it).
    const run=runOfVersion(board,doc,step,i.version)
    await c.q(`INSERT INTO ctis.thread(id,project_id,document_id,step_id,number,kind,category,version_n,anchor,text,mentions,actor,actor_name,source,run)
      VALUES($1,$2,$3,$4,$5,'comment','comment',$6,$7,$8,$9,$10,$11,$12,$13)`,[randomUUID(),pid,doc,step,number,i.version,json(i.anchor),i.text,i.mentions,c.user.id,person(c.user),c.source,run??null])
    await touch(c)
    await audit(c,'comment.created',i.deliverable,{number,mentions:i.mentions})
    await notifyComment(c,i.deliverable,number,i.text,i.mentions)
    return {deliverable:i.deliverable,number,...await reviewOf(c,doc,step,board,1)}
  }},
  'thread.reply':{project:true,write:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
    requireComment(c.access,doc,step);await mentionable(c,i.mentions)
    const t=i.check?await checkThread(c,board,doc,step,i.check):await threadOf(c,doc,step,i.number),number=t.number
    await c.q('INSERT INTO ctis.thread_reply(thread_id,text,mentions,actor,actor_name,source) VALUES($1,$2,$3,$4,$5,$6)',[t.id,i.text,i.mentions,c.user.id,person(c.user),c.source])
    if(i.project){
      // RUN-19: only a person's answer, to a blocking comment, applies to the whole project; a later answer to the same
      // comment replaces it.
      check(!assistantSource(c.source),'Only a person can answer for the whole project',403)
      check(t.severity!=='flagged'&&t.status==='open','Only an answer to an open blocking comment can apply to the whole project',409)
      check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can answer for the whole project',403)
      const answers=(c.access.project.planning?.answers??[]).filter(a=>!(a.deliverable===i.deliverable&&a.number===number))
      answers.push({deliverable:i.deliverable,number,question:t.text,text:i.text,by:person(c.user),at:new Date().toISOString()})
      await c.q("UPDATE ctis.project SET planning=jsonb_set(coalesce(planning,'{}'::jsonb),'{answers}',$2::jsonb) WHERE id=$1",[c.access.project.id,json(answers.slice(-100))])
    }
    await touch(c)
    await audit(c,'thread.replied',i.deliverable,{number,...(i.check?{check:i.check}:{}),...(i.project?{project:true}:{})})
    await notifyComment(c,i.deliverable,number,i.text,i.mentions,true)
    return {deliverable:i.deliverable,number,...await reviewOf(c,doc,step,board)}
  }},
  'comment.edit':{project:true,write:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
    requireComment(c.access,doc,step)
    const t=await threadOf(c,doc,step,i.number)
    check(t.kind==='comment'&&t.actor===c.user.id,'Only the person who wrote a comment can edit it',403)
    await c.q('UPDATE ctis.thread SET text=$2,edited_at=now() WHERE id=$1',[t.id,i.text])
    await touch(c)
    await audit(c,'comment.edited',i.deliverable,{number:i.number})
    return {deliverable:i.deliverable,number:i.number,...await reviewOf(c,doc,step,board)}
  }},
  'reply.edit':{project:true,write:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
    requireComment(c.access,doc,step)
    const t=await threadOf(c,doc,step,i.number)
    const r=await one(c.q,'SELECT id,actor FROM ctis.thread_reply WHERE id=$1 AND thread_id=$2',[i.reply,t.id])
    check(r,'Reply not found',404);check(r.actor===c.user.id,'Only the person who wrote a reply can edit it',403)
    await c.q('UPDATE ctis.thread_reply SET text=$2,edited_at=now() WHERE id=$1',[r.id,i.text])
    await touch(c)
    await audit(c,'reply.edited',i.deliverable,{number:i.number,reply:r.id})
    return {deliverable:i.deliverable,number:i.number,...await reviewOf(c,doc,step,board)}
  }},
  'thread.resolve':{project:true,write:true,async run(c){return setThread(c,'resolved')}},
  'thread.reopen':{project:true,write:true,async run(c){return setThread(c,'open')}},

  // RUN-8, RUN-11: Continue on a paused or failed run. A failure is cleared so the run is offered again (nextStep); the
  // view then asks the assistant in the chat to continue.
  'run.continue':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+i.document+' not found',404)
    check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can run the plan',403)
    await c.q("UPDATE ctis.run_state SET failed=false,refused=0,reason='' WHERE project_id=$1 AND document_id=$2",[c.access.project.id,d.id])
    await touch(c)
    await audit(c,'run.continued',d.id)
    const info=runInfo(await loadBoard(c.q,c.access.project),d.id)
    return {document:d.id,run:info.inProgress?info.latest:info.top+1,next:info.inProgress&&info.next?d.id+'-'+info.next:d.id+'-'+info.steps[0]}
  }},
  // BOARD-6: the owner or an editor changes whether a document is required (with the reason it is not).
  'document.requirement':{project:true,write:true,async run(c){
    check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can change the plan',403)
    const i=c.input,board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d,'Document '+i.document+' not found',404)
    await c.q('UPDATE ctis.document SET not_required=$3 WHERE project_id=$1 AND id=$2',[c.access.project.id,d.id,i.not_required])
    await touch(c)
    await audit(c,'document.requirement',d.id,{not_required:i.not_required})
    return {document:d.id,not_required:i.not_required}
  }},
  // VER-2: History. Every checkpoint of a document, newest run first: v2·draft, v2·checklist, … Read-only; visible to
  // everyone who can read the document.
  'document.history':{project:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+i.document+' not found',404)
    const rows=await c.q('SELECT step_id,n,run,note,actor_name,source,created_at,restored_from,(file_id IS NOT NULL) AS has_file,(supplied IS NOT NULL) AS supplied FROM ctis.version WHERE project_id=$1 AND document_id=$2 ORDER BY run DESC NULLS LAST,created_at DESC,n DESC',[c.access.project.id,d.id])
    const info=runInfo(board,d.id),type=id=>board.steps.find(s=>s.id===id)
    const label=t=>({draft:'draft',checklist:'checklist',qc:'source-qc',style:'style'})[t?.type]??(t?.name??'').toLowerCase().replace(/\s+/g,'-')
    const runs=[]
    // P1-3: a supplied document's current version is its file on the first step; generated runs before it are History.
    const fileRun=d.supplied?board.current.get(cell(d.id,info.steps[0]))?.run??null:null
    for(const r of rows.filter(r=>c.access.canSeeStep(d.id,r.step_id))){
      let run=runs.find(x=>x.run===r.run)
      if(!run)runs.push(run={run:r.run,version:'v'+r.run,complete:r.run<=info.complete&&rows.some(x=>x.run===r.run&&x.step_id===info.last),checkpoints:[],
        ...(board.cancelled.get(d.id)?.has(r.run)?{cancelled:true}:{}),...(r.supplied?{supplied:true}:{}),
        ...(fileRun!=null&&!r.supplied&&r.run<fileRun?{replaced_by_supplied:true}:{})})
      run.checkpoints.push({deliverable:d.id+'-'+r.step_id,step:r.step_id,n:r.n,label:'v'+r.run+'·'+label(type(r.step_id)),note:r.note,by:r.actor_name,source:r.source,at:r.created_at,has_file:r.has_file,...(r.restored_from?{restored_from:r.restored_from}:{})})
    }
    for(const r of runs)r.checkpoints.sort((a,b)=>info.steps.indexOf(a.step)-info.steps.indexOf(b.step))
    // December 2026 (Versions panel): each version's final file, when it was made and by whom, and whether it was approved
    // (by whom and when). A supplied document's version is its file on the first step.
    const approvals=await c.q('SELECT step_id,version_n,actor_name,created_at FROM ctis.approval WHERE project_id=$1 AND document_id=$2 ORDER BY id',[c.access.project.id,d.id])
    const finalStep=d.supplied?info.steps[0]:info.last
    for(const r of runs){
      const fin=r.checkpoints.filter(x=>x.step===finalStep).at(-1)
      if(!fin)continue
      r.final={deliverable:fin.deliverable,n:fin.n,by:fin.by,source:fin.source,at:fin.at,has_file:fin.has_file,...(fin.restored_from?{restored_from:fin.restored_from}:{})}
      const ok=approvals.filter(a=>a.step_id===finalStep&&a.version_n===fin.n).at(-1)
      if(ok)r.approved={by:ok.actor_name,at:ok.created_at}
    }
    return {document:d.id,name:d.name,current:fileRun!=null?'v'+fileRun:info.complete?'v'+info.complete:null,running:!d.supplied&&info.inProgress?'v'+info.latest:null,runs}
  }},
  // REV-8: Changes since vN, section by section between the final versions of two runs (to: the current one).
  'version.compare':{project:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+i.document+' not found',404)
    const info=runInfo(board,d.id),to=i.to??info.complete
    check(info.last&&c.access.canSeeStep(d.id,info.last),'Document '+i.document+' not found',404)
    const finalOf=async run=>(await one(c.q,'SELECT content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND run=$4 ORDER BY n DESC LIMIT 1',[c.access.project.id,d.id,info.last,run]))?.content
    const [a,b]=await Promise.all([finalOf(i.from),finalOf(to)])
    check(a,'v'+i.from+' of '+d.id+' is not a finished version',404);check(b,'v'+to+' of '+d.id+' is not a finished version',404)
    const before=new Map(a.sections.map(x=>[x.id,x])),after=new Map(b.sections.map(x=>[x.id,x]))
    const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y)
    const sections=[...b.sections.map(x=>({id:x.id,heading:x.heading,change:!before.has(x.id)?'added':same(before.get(x.id),x)?'same':'changed'})),
      ...a.sections.filter(x=>!after.has(x.id)).map(x=>({id:x.id,heading:x.heading,change:'removed'}))]
    return {document:d.id,from:'v'+i.from,to:'v'+to,title_changed:a.title!==b.title,sections}
  }},
  // Revise and continue: the user's request, kept on the server so any later turn (or another conversation) picks it up.
  'revision.request':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    const info=runInfo(board,doc),fin=info.last&&board.current.get(cell(doc,info.last))
    // One request per document, on its latest finished version (vN), naming the threads it includes (REV-3).
    const state={current:fin?{deliverable:doc+'-'+info.last,n:fin.n,version:'v'+info.complete}:null,running:info.inProgress?'v'+info.latest:null}
    check(info.complete>0,doc+' has no finished version to revise yet.',409,state)
    check(!info.inProgress,'A new version of '+doc+' is already being made (v'+info.latest+').',409,state)
    check(step===info.last&&board.current.get(key)?.n===i.n,'Version '+i.n+' of '+i.deliverable+' is not the current version of '+doc+'.',409,state)
    // REV-3: the request is a snapshot: the open threads and the people's answers it includes. Comments added while the
    // revision runs are not in it; they stay open and are carried to the new version.
    const open=await c.q("SELECT id,step_id,number FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND status='open' ORDER BY step_id,number",[c.access.project.id,doc])
    const threads=open.map(t=>doc+'-'+t.step_id+'#'+t.number)
    const answers=open.length?(await c.q('SELECT id FROM ctis.thread_reply WHERE thread_id=ANY($1::uuid[]) AND NOT source=ANY($2::text[]) ORDER BY id',[open.map(t=>t.id),assistantSources])).map(r=>r.id):[]
    await c.q("UPDATE ctis.revision_request SET status='cancelled',done_at=now() WHERE project_id=$1 AND document_id=$2 AND step_id<>$3 AND status='requested'",[c.access.project.id,doc,step])
    await c.q(`INSERT INTO ctis.revision_request(project_id,document_id,step_id,version_n,requested_by,requested_name,source,run,threads,answers) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(project_id,document_id,step_id) WHERE status='requested' DO UPDATE SET version_n=EXCLUDED.version_n,requested_by=EXCLUDED.requested_by,requested_name=EXCLUDED.requested_name,source=EXCLUDED.source,run=EXCLUDED.run,threads=EXCLUDED.threads,answers=EXCLUDED.answers,created_at=now()`,
      [c.access.project.id,doc,step,i.n,c.user.id,person(c.user),c.source,info.complete,json(threads),json(answers)])
    await touch(c)
    await audit(c,'revision.requested',i.deliverable,{n:i.n,run:info.complete,threads:threads.length,answers:answers.length})
    return {deliverable:i.deliverable,revision:{n:i.n,version:'v'+info.complete,by:person(c.user),threads:threads.length,answers:answers.length}}
  }},
  'revision.cancel':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    const pid=c.access.project.id,info=runInfo(board,doc)
    const requested=await c.q("UPDATE ctis.revision_request SET status='cancelled',done_at=now() WHERE project_id=$1 AND document_id=$2 AND status='requested' RETURNING id",[pid,doc])
    // REV-11: a revision already running is cancelled too. Its checkpoints stay in History; the previous version stays
    // current; comments it carried go back to that version, and its own findings close with it.
    let cancelled=null
    if(!requested.length&&info.inProgress&&info.complete>0){
      cancelled=info.latest
      await c.q('INSERT INTO ctis.run_cancel(project_id,document_id,run,actor,actor_name) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[pid,doc,cancelled,c.user.id,person(c.user)])
      await c.q('DELETE FROM ctis.run_state WHERE project_id=$1 AND document_id=$2',[pid,doc])
      await c.q("UPDATE ctis.revision_request SET status='cancelled' WHERE project_id=$1 AND document_id=$2 AND status='done' AND done_version=$3",[pid,doc,cancelled])
      const start=(await one(c.q,'SELECT min(created_at) AS at FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND run=$3',[pid,doc,cancelled])).at
      await c.q("UPDATE ctis.thread SET status='resolved',resolved_by='system',resolved_source='system',resolved_at=now() WHERE project_id=$1 AND document_id=$2 AND run=$3 AND status='open' AND kind='finding' AND created_at>=$4",[pid,doc,cancelled,start])
      await c.q("UPDATE ctis.thread SET run=$4 WHERE project_id=$1 AND document_id=$2 AND run=$3 AND status='open'",[pid,doc,cancelled,info.complete])
    }else check(requested.length,'There is no revision of '+doc+' to cancel.',409,{current:info.complete?'v'+info.complete:null,running:info.inProgress?'v'+info.latest:null})
    await touch(c)
    await audit(c,'revision.cancelled',i.deliverable,cancelled?{run:cancelled}:{})
    return {deliverable:i.deliverable,revision:null,...(cancelled?{cancelled:'v'+cancelled,current:'v'+info.complete}:{})}
  }},
  // The user's answer to "approve the reference first, or go ahead with its current version?", so the run does not ask again.
  'reference.use':{project:true,write:true,async run(c){
    check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can run the plan',403)
    const i=c.input,p=c.access.project,board=await loadBoard(c.q,p),use={...(p.planning?.reference_use??{})}
    const ref=i.document&&referenceOf(board,i.document)
    if(i.document)check(ref,i.document+' is not adapted from another document',409)
    if(i.use==='ask')delete use[i.document??'*']
    else use[i.document??'*']={use:'latest',...(ref?{reference:ref.document}:{}),by:person(c.user),at:new Date().toISOString()}
    const planning={...(p.planning??{}),reference_use:use}
    await c.q('UPDATE ctis.project SET planning=$2 WHERE id=$1',[p.id,json(planning)])
    await touch(c)
    await audit(c,'reference.use',p.code,{document:i.document??'all',use:i.use,...(ref?{reference:ref.document}:{})})
    return {reference_use:use,next:nextStep(await loadBoard(c.q,{...p,planning}))}
  }},
  'approval.create':{project:true,write:true,people:true,async run(c){
    requireOwner(c.access)
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
    // REV-10: Approve names the version it acts on; if it moved, the refusal gives the current state.
    const why=canApprove(board,doc,step,i.n),info=runInfo(board,doc),cur=board.current.get(cell(doc,info.last))
    check(!why,why,409,{current:cur?{deliverable:doc+'-'+info.last,n:cur.n,version:'v'+info.complete}:null,running:info.inProgress?'v'+info.latest:null})
    await c.q('INSERT INTO ctis.approval(project_id,document_id,step_id,version_n,plan_rev,actor,actor_name) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [c.access.project.id,doc,step,i.n,c.access.project.plan_rev,c.user.id,person(c.user)])
    // REV-1: approved whatever is open; what was open is recorded with it.
    const v=await one(c.q,'SELECT content,supplied FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,doc,step,i.n])
    const blocking=blockingCount(board,doc),placeholders=v?.supplied?0:placeholderCount(v?.content)
    await touch(c)
    await audit(c,'final.approved',i.deliverable,{n:i.n,plan_rev:c.access.project.plan_rev,blocking,placeholders})
    return {deliverable:i.deliverable,approved:i.n,blocking,placeholders}
  }},

  // December 2026: a step done by a person (performer 'person') is marked done, or not done, on the document's latest
  // complete version, by the owner or an editor, in TrialAgents CTIS only.
  'step.signoff':{project:true,write:true,people:true,async run(c){
    check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can mark a step done',403)
    const i=c.input,board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+i.document+' not found',404)
    const s=personSteps(board,d.id).find(x=>x.id===i.step)
    check(s,'Step '+i.step+' is not a step done by a person for '+d.id,409)
    const info=runInfo(board,d.id)
    check(generated(d)&&info.complete&&!info.inProgress,'Mark '+s.name+' done once the final version is ready',409)
    const pid=c.access.project.id
    if(i.done)await c.q(`INSERT INTO ctis.step_signoff(project_id,document_id,step_id,run,actor,actor_name,note) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(project_id,document_id,step_id,run) DO UPDATE SET actor=EXCLUDED.actor,actor_name=EXCLUDED.actor_name,note=EXCLUDED.note,at=now()`,
      [pid,d.id,s.id,info.complete,c.user.id,person(c.user),i.note])
    else await c.q('DELETE FROM ctis.step_signoff WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND run=$4',[pid,d.id,s.id,info.complete])
    await touch(c)
    await audit(c,i.done?'step.signed_off':'step.signoff_undone',d.id+'-'+s.id,{run:info.complete})
    return {document:d.id,step:s.id,run:info.complete,done:i.done}
  }},

  'resource.record':{write:true,async run(c){
    const i=c.input
    let ownerId=c.user.id
    if(c.request.project){
      c.access=await projectAccess(c.q,c.user,c.request.project,{lock:true})
      check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can record sources for this project',403)
      ownerId=c.access.project.owner_id
    }
    // Recorded once: the same name and version (an assistant retrying, or recording again in a new conversation), or
    // the same file as a source of the project, is that source, completed with what was sent. Other versions stay apart.
    let existing=await one(c.q,'SELECT * FROM ctis.resource WHERE owner_id=$1 AND category=$2 AND lower(name)=lower($3) AND version=$4 ORDER BY created_at LIMIT 1',[ownerId,i.category,i.name,i.version])
    let sameFile=null
    if(!existing&&i.file){
      const hash=sha256(Buffer.from(i.file.content_base64,'base64'))
      existing=sameFile=await one(c.q,`SELECT r.* FROM ctis.resource r JOIN ctis.file f ON f.id=r.file_id WHERE r.owner_id=$1 AND r.category=$2 AND f.sha256=$3`
        +(c.access?' AND r.id IN (SELECT resource_id FROM ctis.project_resource WHERE project_id=$4)':'')+' ORDER BY r.created_at LIMIT 1',[ownerId,i.category,hash,...(c.access?[c.access.project.id]:[])])
    }
    const id=existing?.id??randomUUID()
    if(!existing)await c.q(`INSERT INTO ctis.resource(id,owner_id,category,name,type,version,doc_date,scope,notes,file_mode,link,actor,actor_name,source)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id,ownerId,i.category,i.name,i.type,i.version,i.doc_date,json(i.scope),i.notes,i.link?'link':'name',i.link??null,c.user.id,person(c.user),c.source])
    // Editors record sources for the project as the owner does, so the steps see them.
    const attached=!!(c.access&&i.attach_to_project&&(c.access.owner||c.access.projectRole==='editor'))
    if(attached)await c.q('INSERT INTO ctis.project_resource VALUES($1,$2) ON CONFLICT DO NOTHING',[c.access.project.id,id])
    const row=existing??await one(c.q,'SELECT * FROM ctis.resource WHERE id=$1',[id])
    // Round 13 (the OpenAI scan): recording adds only. A source recorded before gets what it still lacks (no file yet,
    // no text yet, a part not received yet, no notes); what it has is never replaced: unchanged lists it, and replacing
    // is save_ctis action complete_resource.
    const unchanged=[],add={...i}
    if(existing){
      const textRows=(await one(c.q,"SELECT count(*)::int AS n FROM ctis.resource_text WHERE resource_id=$1 AND origin<>'file'",[existing.id])).n
      const ex=existing.extract??{},newPart=!!i.part&&ex.parts===i.parts&&!(ex.received??[]).includes(i.part)
      if(i.file&&!sameFile&&existing.file_id){unchanged.push('file');add.file=undefined}
      if(sameFile)add.file=undefined
      if(i.text&&textRows&&!newPart){unchanged.push('text');add.text=undefined}
      if(i.notes&&existing.notes&&i.notes!==existing.notes)unchanged.push('notes')
      add.notes=existing.notes?undefined:i.notes||undefined
    }
    const done=await completeSource(c,row,add)
    await audit(c,existing?'resource.completed':'resource.recorded',i.name,{id,category:i.category,version:i.version,attached,...(existing?{reused:true}:{}),
      file:add.file?(done.reason?'pending':'stored'):undefined,text:add.text?(i.part?'part '+i.part+' of '+i.parts:'whole'):undefined,...(unchanged.length?{unchanged}:{})},c.access?.project??{owner_id:ownerId,id:null})
    return sourceResult(c,id,{...done,...(sameFile?{duplicate_of:sameFile.id}:{})},{attached,...(existing?{reused:true}:{}),...(unchanged.length?{unchanged}:{})})
  }},
  // Adds what a source still lacks: its original file (or a newer one), or text in parts (an extract or pasted text).
  // For the assistant as for people: a retry or a later conversation completes the source instead of recording another.
  'resource.complete':{write:true,async run(c){
    const i=c.input,r=await one(c.q,'SELECT * FROM ctis.resource WHERE id=$1',[i.resource])
    check(r,'Source or template not found',404)
    if(c.request.project){
      c.access=await projectAccess(c.q,c.user,c.request.project,{lock:true})
      check(c.access.owner||c.access.projectRole==='editor','Only the owner or a project editor can complete sources for this project',403)
      check(r.owner_id===c.access.project.owner_id,'Source or template not found',404)
    }else check(r.owner_id===c.user.id,'Source or template not found',404)
    const done=await completeSource(c,r,i)
    await audit(c,'resource.completed',r.name,{id:r.id,file:i.file?(done.reason?'pending':'stored'):undefined,text:i.text?(i.part?'part '+i.part+' of '+i.parts:'whole'):undefined,origin:i.text?i.origin:undefined},
      c.access?.project??{owner_id:r.owner_id,id:null})
    return sourceResult(c,r.id,done)
  }},
  // Uploads come through the app (browser or the workspace inside an assistant), never as tool arguments.
  'resource.upload':{write:true,people:true,async run(c){
    const i=c.input,buffer=Buffer.from(i.content_base64,'base64')
    const r=await one(c.q,'SELECT * FROM ctis.resource WHERE id=$1',[i.resource]);check(r,'Source or template not found',404)
    if(r.owner_id!==c.user.id){
      check(c.request.project,'Only the owner can upload this file',403)
      c.access=await projectAccess(c.q,c.user,c.request.project,{lock:true})
      check(c.access.project.owner_id===r.owner_id&&(c.access.owner||c.access.projectRole==='editor'),'Only the owner or a project editor can upload this file',403)
    }
    let out
    try{out=await attachUpload(c.q,{resourceId:r.id,ownerId:r.owner_id,name:i.name,mime:i.mime,buffer})}
    catch(e){check(false,e.message,e.status??400)}
    await audit(c,'resource.uploaded',r.name,{id:r.id,file:i.name,size:buffer.length,passages:out.chunks},c.access?.project??{owner_id:r.owner_id,id:null})
    return {resource:r.id,passages:out.chunks,text:out.text,note:out.note}
  }},
  'source.search':{project:true,async run(c){
    check(c.access.canSeeResources,'Sources are visible to the owner and to people the whole project is shared with',403)
    const i=c.input,pid=c.access.project.id
    const allowed=i.document?(await effectiveResources(c.q,pid,i.document)).map(r=>r.id)
      :(await c.q(`SELECT resource_id AS id FROM ctis.project_resource WHERE project_id=$1 UNION SELECT resource_id FROM ctis.document_resource_override WHERE project_id=$1 AND op='add'`,[pid])).map(r=>r.id)
    const ids=i.resource?allowed.filter(x=>x===i.resource):allowed
    check(!i.resource||ids.length,'That source is not used in this project',404)
    const names=new Map((await c.q('SELECT id,name,version,file_mode FROM ctis.resource WHERE id=ANY($1::uuid[])',[allowed])).map(r=>[r.id,r]))
    const rows=await searchPassages(c.q,ids,i.query,i.limit)
    // Stored sources whose text cannot (all) be read: scans. The note says what to ask the user for.
    const states=await sourceStates(c.q,ids),unreadable=[...states].filter(([,st])=>st.note&&st.text!=='searchable').map(([id,st])=>({name:names.get(id).name,text:st.text,note:st.note}))
    // Each passage says where its text came from: the file, the assistant's extract, or pasted text (file first).
    return {query:i.query,passages:rows.map(r=>({resource:r.resource_id,name:names.get(r.resource_id).name,version:names.get(r.resource_id).version,passage:r.chunk,origin:r.origin,locator:r.locator,text:snippet(r.text,i.query)})),
      not_stored:[...names.values()].filter(r=>ids.includes(r.id)&&!states.has(r.id)).map(r=>r.name),...(unreadable.length?{not_machine_readable:unreadable}:{})}
  }},
  // The project's sources with what each holds (read_ctis what: sources without a query): read before asking for a file.
  'source.list':{project:true,input:empty,async run(c){
    check(c.access.canSeeResources,'Sources are visible to the owner and to people the whole project is shared with',403)
    return {sources:await projectSources(c)}
  }},
  'source.read':{project:true,async run(c){
    check(c.access.canSeeResources,'Sources are visible to the owner and to people the whole project is shared with',403)
    const i=c.input,pid=c.access.project.id
    const ok=await one(c.q,`SELECT 1 FROM ctis.project_resource WHERE project_id=$1 AND resource_id=$2 UNION SELECT 1 FROM ctis.document_resource_override WHERE project_id=$1 AND resource_id=$2 AND op='add'`,[pid,i.resource])
    check(ok,'That source is not used in this project',404)
    const r=await one(c.q,'SELECT name,version FROM ctis.resource WHERE id=$1',[i.resource])
    // File passages are numbered from 1, extract and pasted text from 100001: next_from says where to read on.
    const rows=await c.q('SELECT chunk,locator,text,origin FROM ctis.resource_text WHERE resource_id=$1 AND chunk>=$2 ORDER BY chunk LIMIT $3',[i.resource,i.from,i.count+1])
    const total=(await one(c.q,'SELECT count(*)::int AS n FROM ctis.resource_text WHERE resource_id=$1',[i.resource])).n
    const st=(await sourceStates(c.q,[i.resource])).get(i.resource),more=rows.length>i.count
    return {resource:i.resource,name:r.name,version:r.version,passages:rows.slice(0,i.count).map(x=>({passage:x.chunk,origin:x.origin,locator:x.locator,text:x.text})),total,
      next_from:more?rows[i.count].chunk:null,...(st?{text:st.text,original:st.original,...(st.note?{note:st.note}:{})}:{})}
  }},
  'version.file':{project:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    const n=i.n??board.current.get(key)?.n
    const v=n&&await one(c.q,'SELECT file_id,content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,doc,step,n])
    check(v?.file_id,'This version has no Word file',404)
    const f=await readStoredFile(c.q,v.file_id)
    return {name:draftName(f.name,!approvedVersion(board,doc,step,n)||placeholderCount(v.content)>0),mime:f.mime,size:f.size,content_base64:f.buffer.toString('base64')}
  }},
  'resources.set':{project:true,write:true,async run(c){
    requireOwner(c.access)
    const pid=c.access.project.id,want=[...new Set(c.input.resources)]
    const valid=await c.q('SELECT id FROM ctis.resource WHERE owner_id=$1 AND id=ANY($2::uuid[])',[c.access.project.owner_id,want])
    check(valid.length===want.length,'Unknown source or template')
    const before=(await c.q('SELECT resource_id FROM ctis.project_resource WHERE project_id=$1',[pid])).map(r=>r.resource_id)
    await c.q('DELETE FROM ctis.project_resource WHERE project_id=$1',[pid])
    for(const r of want)await c.q('INSERT INTO ctis.project_resource VALUES($1,$2)',[pid,r])
    await touch(c)
    await audit(c,'resources.changed',c.access.project.code,{added:want.filter(x=>!before.includes(x)),removed:before.filter(x=>!want.includes(x))})
    return {resources:want}
  }},
  'document.resources.set':{project:true,write:true,async run(c){
    requireOwner(c.access)
    const i=c.input,pid=c.access.project.id
    const doc=await one(c.q,'SELECT id FROM ctis.document WHERE project_id=$1 AND id=$2 AND removed_at IS NULL',[pid,i.document]);check(doc,'Document '+i.document+' not found',404)
    const onProject=new Set((await c.q('SELECT resource_id FROM ctis.project_resource WHERE project_id=$1',[pid])).map(r=>r.resource_id))
    const valid=await c.q('SELECT id FROM ctis.resource WHERE owner_id=$1 AND id=ANY($2::uuid[])',[c.access.project.owner_id,[...i.add,...i.remove]])
    check(valid.length===new Set([...i.add,...i.remove]).size,'Unknown source or template')
    const set=(r,op)=>c.q('INSERT INTO ctis.document_resource_override VALUES($1,$2,$3,$4) ON CONFLICT(project_id,document_id,resource_id) DO UPDATE SET op=EXCLUDED.op',[pid,i.document,r,op])
    const clear=r=>c.q('DELETE FROM ctis.document_resource_override WHERE project_id=$1 AND document_id=$2 AND resource_id=$3',[pid,i.document,r])
    for(const r of i.add)await(onProject.has(r)?clear(r):set(r,'add'))
    for(const r of i.remove)await(onProject.has(r)?set(r,'remove'):clear(r))
    await touch(c)
    await audit(c,'document.resources.changed',i.document,{add:i.add,remove:i.remove})
    return {document:i.document,resources:await effectiveResources(c.q,pid,i.document)}
  }},

  'share.create':{project:true,write:true,people:true,async run(c){
    requireOwner(c.access)
    const i=c.input,p=c.access.project
    const account=await one(c.q,'SELECT * FROM ctis.account WHERE user_id=$1',[p.owner_id])
    check(teamActive(account),'Sharing is part of the Team plan',402)
    check(i.email.toLowerCase()!==account.email.toLowerCase(),'You already own this project')
    check((i.scope==='project')===(i.document===undefined)&&(i.scope==='deliverable')===(i.step!==undefined),'Choose a document for a document share, and a document and step for a deliverable share')
    if(i.document)check(await one(c.q,'SELECT 1 FROM ctis.document WHERE project_id=$1 AND id=$2 AND removed_at IS NULL',[p.id,i.document]),'Document '+i.document+' not found',404)
    if(i.step)check(await one(c.q,'SELECT 1 FROM ctis.step WHERE project_id=$1 AND id=$2 AND removed_at IS NULL',[p.id,i.step]),'Step '+i.step+' not found',404)
    const id=randomUUID()
    await c.q('INSERT INTO ctis.share_grant(id,owner_id,grantee_email,project_id,scope,document_id,step_id,role) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [id,p.owner_id,i.email,p.id,i.scope,i.document??null,i.step??null,i.role])
    await c.q('UPDATE ctis.account SET access_version=access_version+1 WHERE user_id=$1',[p.owner_id])
    await audit(c,'share.created',i.email,{id,scope:i.scope,document:i.document,step:i.step,role:i.role})
    const what=i.scope==='project'?'the project '+p.name:(await one(c.q,'SELECT name FROM ctis.document WHERE project_id=$1 AND id=$2',[p.id,i.document])).name+(i.step?' ('+((await one(c.q,'SELECT name FROM ctis.step WHERE project_id=$1 AND id=$2',[p.id,i.step]))?.name??i.step)+')':'')+' in '+p.name
    await enqueue(c.q,{owner:p.owner_id,project:p.id,recipient:i.email,category:'share',dedupe:'share:'+id,
      subject:person(c.user)+' shared '+p.name+' with you',message:person(c.user)+' shared '+what+' with you on TrialAgents CTIS. You can '+(i.role==='editor'?'comment and edit':'read and comment')+'. Sign in with this email address to open it.',link:mailLink(p.id,i.scope==='deliverable'?i.document+'-'+i.step:null)})
    return {share:id}
  }},
  'share.update':{project:true,write:true,people:true,async run(c){return changeShare(c,'role')}},
  'share.revoke':{project:true,write:true,people:true,async run(c){return changeShare(c,'revoke')}},

  'account.read':{input:empty,async run(c){
    const a=await one(c.q,'SELECT user_id,email,display_name,plan,paid_until,created_at,customer,subscription,checkout FROM ctis.account WHERE user_id=$1',[c.user.id])
    return {id:a.user_id,email:a.email,name:a.display_name,plan:a.plan,team:teamActive(a),paid_until:a.paid_until,since:a.created_at,
      billing:{customer:!!a.customer,subscription:!!a.subscription,checkout_started:!!a.checkout},billing_available:!!c.services.billing}
  }},
  // Team plan: Stripe Checkout and the customer portal. People only; the URL opens in the browser.
  'billing.checkout':{write:true,people:true,input:empty,async run(c){
    check(!chatgptSource(c.source),billingInApp,403)
    check(c.services.billing,'Billing is unavailable',503)
    const a=await one(c.q,'SELECT * FROM ctis.account WHERE user_id=$1 FOR UPDATE',[c.user.id])
    const r=await c.services.billing.checkout(c.q,a,c.user)
    await audit(c,'billing.checkout',null,{},{owner_id:c.user.id,id:null})
    return r
  }},
  'billing.portal':{people:true,input:empty,async run(c){
    check(!chatgptSource(c.source),billingInApp,403)
    check(c.services.billing,'Billing is unavailable',503)
    return c.services.billing.portal(c.q,await one(c.q,'SELECT * FROM ctis.account WHERE user_id=$1',[c.user.id]))
  }},
  'preferences.read':{input:empty,async run(c){
    const a=await one(c.q,'SELECT preferences FROM ctis.account WHERE user_id=$1',[c.user.id])
    return {types:mailTypes.map(([id,label,description])=>({id,label,description,on:wants(a.preferences,id)}))}
  }},
  'preferences.save':{write:true,async run(c){
    await c.q('UPDATE ctis.account SET preferences=preferences||$2 WHERE user_id=$1',[c.user.id,json(c.input)])
    return {saved:true}
  }},
  // The Sources or Templates registry: everything the person owns, with the projects and deliverables that use it.
  'resource.list':{async run(c){
    const rows=await c.q(`SELECT r.id,r.category,r.name,r.type,r.version,r.doc_date,r.notes,r.file_mode,r.link,r.actor_name,r.source,r.created_at,
        f.name AS file_name,f.size AS file_size,
        coalesce((SELECT json_agg(json_build_object('id',p.id,'code',p.code,'name',p.name) ORDER BY p.code) FROM ctis.project_resource pr JOIN ctis.project p ON p.id=pr.project_id
          WHERE pr.resource_id=r.id AND p.archived_at IS NULL),'[]') AS projects,
        (SELECT count(DISTINCT (v.project_id,v.document_id,v.step_id))::int FROM ctis.version v,jsonb_array_elements(v.resources) e WHERE e->>'id'=r.id::text) AS used_in
      FROM ctis.resource r LEFT JOIN ctis.file f ON f.id=r.file_id WHERE r.owner_id=$1 AND r.category=$2 ORDER BY r.name`,[c.user.id,c.input.category])
    const states=await sourceStates(c.q,rows.map(r=>r.id))
    return {resources:rows.map(r=>{const st=states.get(r.id);return st?{...r,...(st.note?{text:st}:{}),receipt:st.receipt,original:st.original}:r})}
  }},
  'resource.update':{write:true,async run(c){
    const {id,...fields}=c.input
    const r=await one(c.q,'SELECT * FROM ctis.resource WHERE id=$1 AND owner_id=$2',[id,c.user.id]);check(r,'Source or template not found',404)
    const set=Object.entries(fields).filter(([,v])=>v!==undefined);check(set.length,'Nothing to change')
    await c.q(`UPDATE ctis.resource SET ${set.map(([k],i)=>k+'=$'+(i+2)).join(',')},updated_at=now() WHERE id=$1`,[id,...set.map(([,v])=>v)])
    await audit(c,'resource.updated',r.name,{id,before:Object.fromEntries(set.map(([k])=>[k,r[k]])),after:Object.fromEntries(set)},{owner_id:c.user.id,id:null})
    return {resource:id}
  }},
  'resource.file':{async run(c){
    const r=await one(c.q,'SELECT owner_id,file_id FROM ctis.resource WHERE id=$1',[c.input.id]);check(r?.file_id,'No stored file',404)
    if(r.owner_id!==c.user.id){
      // People the whole project is shared with may open the project's stored sources.
      const projects=(await c.q('SELECT project_id FROM ctis.project_resource WHERE resource_id=$1',[c.input.id])).map(x=>x.project_id)
      let ok=false
      for(const p of projects){try{const a=await projectAccess(c.q,c.user,p,{open:false});if(a.canSeeResources){ok=true;break}}catch{}}
      check(ok,'No stored file',404)
    }
    const f=await readStoredFile(c.q,r.file_id)
    return {name:f.name,mime:f.mime,size:f.size,content_base64:f.buffer.toString('base64')}
  }},
  // Settings → Team: everyone the owner shares with, per item.
  'share.list':{input:empty,async run(c){
    return {shares:await c.q(`SELECT g.id,g.grantee_email AS email,g.scope,g.document_id AS document,g.step_id AS step,g.role,g.created_at,g.first_opened_at,
        p.id AS project,p.code,p.name AS project_name,d.name AS document_name
      FROM ctis.share_grant g JOIN ctis.project p ON p.id=g.project_id LEFT JOIN ctis.document d ON d.project_id=g.project_id AND d.id=g.document_id
      WHERE g.owner_id=$1 AND g.revoked_at IS NULL AND p.archived_at IS NULL ORDER BY lower(g.grantee_email),p.code,g.created_at`,[c.user.id])}
  }},
  // Download all: the approved version of every final document, with a manifest.
  'export.package':{project:true,input:empty,async run(c){
    const board=await loadBoard(c.q,c.access.project),files=[],manifest=[]
    for(const d of orderedDocuments(visibleBoard(board,c.access))){
      const f=finalStatus(board,d.id)
      if(f.status!=='approved'&&!f.approved){manifest.push({document:d.id,name:d.name,status:f.status});continue}
      const v=await one(c.q,'SELECT file_id,content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,d.id,f.step,f.version])
      const stored=v.file_id&&await readStoredFile(c.q,v.file_id)
      const name=draftName(d.filename+'_v'+f.version+(stored?extOf(stored.mime):'.txt'),placeholderCount(v.content)>0)
      const buffer=stored?stored.buffer:Buffer.from(contentText(v.content))
      files.push({name,buffer});manifest.push({document:d.id,name:d.name,file:name,deliverable:d.id+'-'+f.step,version:f.version,status:'approved'})
      // The redacted version for publication, when it was made from this approved version.
      const r=redactionStatus(board,d.id)
      if(r.status==='done'){
        const red=await redactedFile(c,d,r.n)
        files.push({name:red.name,buffer:red.buffer});manifest.push({document:d.id,name:d.name+' (redacted for publication)',file:red.name,version:f.version,status:'redacted'})
      }else if(r.status==='outdated')manifest.push({document:d.id,name:d.name+' (redacted for publication)',status:'out_of_date',redacted_from_version:r.version})
      const dv=board.deviations.get(d.id)
      if(dv&&dv.step_id===f.step&&dv.version_n===f.version){
        const row=await one(c.q,'SELECT file_id FROM ctis.deviation WHERE project_id=$1 AND document_id=$2 AND n=$3',[c.access.project.id,d.id,dv.n])
        const df=await readStoredFile(c.q,row.file_id);files.push({name:df.name,buffer:df.buffer});manifest.push({document:d.id,name:d.name+' (deviation statement)',file:df.name,version:f.version,status:'deviation_statement'})
      }
    }
    return {project:c.access.project.code,files:files.map(f=>({name:f.name,content_base64:f.buffer.toString('base64')})),manifest}
  }},
  'logs':{async run(c){
    const p=c.request.project
    if(p){c.access=await projectAccess(c.q,c.user,p);check(c.access.owner||c.access.projectRole,'Logs are available to the owner and to people the whole project is shared with',403)}
    const rows=await c.q(`SELECT id,project_id,actor_name,source,action,target,details,happened_at FROM ctis.audit
      WHERE ${p?'project_id=$1':'owner_id=$1'} AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT $3`,[p??c.user.id,c.input.before??null,c.input.limit])
    return {entries:rows,before:rows.length===c.input.limit?rows.at(-1).id:null}
  }},
  // A call from Claude or ChatGPT that did not run or failed. A failed request rolls back with everything it did, so
  // without this the activity log showed nothing at all (a rejected attachment, a stale workspace_context).
  // Recorded on the project when the person can open it, otherwise in their own log.
  'failure.record':{async run(c){
    check(assistantSource(c.source),'Only an assistant connection records its failed calls',403)
    let project=null
    if(c.request.project){try{parse(uuid,c.request.project);const a=await projectAccess(c.q,c.user,c.request.project,{open:false});project=a.project}catch{/* not this person's project: their own log */}}
    const i=c.input
    await audit(c,'request.failed',i.target??i.tool,{...i.details,tool:i.tool,stage:i.stage,status:i.status,error:i.error},project)
    return {recorded:true}
  }}
}

async function snapshotFindings(q,pid,doc,step,n){
  await q(`UPDATE ctis.version SET findings=coalesce((SELECT json_agg(json_build_object('number',number,'category',category,'severity',severity,'text',text,'anchor',anchor,'key',key,'assumed',assumed) ORDER BY number)
      FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND kind='finding' AND status='open'),'[]') WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4`,[pid,doc,step,n])
}
// COM-5: only the people mentioned are emailed; a comment or reply without a mention emails nobody, the owner included.
async function notifyComment(c,code,number,text,mentions,reply=false){
  const p=c.access.project,me=c.user.email.toLowerCase()
  const to=new Set(mentions.map(e=>e.toLowerCase()).filter(e=>e!==me))
  if(!to.size)return
  const [docId,stepId]=code.split('-')
  const [named]=await c.q('SELECT d.name AS document,s.name AS step FROM ctis.document d JOIN ctis.step s ON s.project_id=d.project_id AND s.id=$3 WHERE d.project_id=$1 AND d.id=$2',[p.id,docId,stepId])
  const what=(named?.document??code)+(named?.step?' ('+named.step+')':'')
  for(const r of to)await enqueue(c.q,{owner:p.owner_id,project:p.id,recipient:r,category:'comment',dedupe:'comment:'+p.id+':'+code+':'+number+':'+Date.now()+':'+r,
    subject:person(c.user)+' mentioned you on '+what,
    message:person(c.user)+(reply?' replied to comment ':' wrote comment ')+'#'+number+' on '+docNumber(docId)+' '+what+' in '+p.name+':\n\n'+text,link:mailLink(p.id,code)})
}
// The thread of a checklist item or a Source QC fact (key check-<id>): the one the assistant raised with it, or a new one
// on the first reply. A new one is flagged, so replying to a passed item never stops the document.
async function checkThread(c,board,doc,step,id){
  const pid=c.access.project.id,key='check-'+id
  const [known]=await c.q('SELECT * FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND key=$4 ORDER BY number DESC LIMIT 1',[pid,doc,step,key])
  if(known)return known
  const n=board.current.get(cell(doc,step))?.n
  check(n,'This step has no version yet',404)
  const v=await one(c.q,'SELECT checks,claims FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,n])
  let text,anchor={}
  if(id.startsWith('F')){
    const claim=(v.claims??[])[+id.slice(1)]
    check(claim,'Fact '+id+' not found',404)
    text='Fact: '+claim.text;anchor={...(claim.section?{section:claim.section}:{}),quote:claim.text}
  }else{
    const cat=await currentCatalog(c.q),items=checklistView(cat.contentTemplate(board.documents.find(x=>x.id===doc)),v.checks,cat.workflow('checklist'))
    const item=items.find(x=>x.id===id)
    check(item&&(v.checks??[]).length,'Checklist item '+id+' not found',404)
    text=id+' '+item.text;if(item.section)anchor={section:item.section}
  }
  const number=await nextNumber(c.q,pid,doc,step),tid=randomUUID()
  await c.q(`INSERT INTO ctis.thread(id,project_id,document_id,step_id,number,kind,category,version_n,anchor,text,key,severity,actor,actor_name,source)
    VALUES($1,$2,$3,$4,$5,'comment','comment',$6,$7,$8,$9,'flagged',$10,$11,$12)`,[tid,pid,doc,step,number,n,json(anchor),text.slice(0,4000),key,c.user.id,person(c.user),c.source])
  return {id:tid,number}
}
async function setThread(c,status){
  const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
  requireComment(c.access,doc,step)
  const t=await threadOf(c,doc,step,i.number)
  check(t.status!==status,'Thread #'+i.number+' is already '+status,409)
  await c.q('UPDATE ctis.thread SET status=$2,resolved_by=$3,resolved_at=$4,resolved_source=$5 WHERE id=$1',[t.id,status,status==='resolved'?c.user.id:null,status==='resolved'?new Date():null,status==='resolved'?c.source:null])
  await touch(c)
  await audit(c,'thread.'+(status==='resolved'?'resolved':'reopened'),i.deliverable,{number:i.number})
  return {deliverable:i.deliverable,number:i.number,...await reviewOf(c,doc,step,board,t.severity==='flagged'?0:status==='resolved'?-1:1),thread_status:status}
}
async function changeShare(c,what){
  requireOwner(c.access)
  const g=await one(c.q,'SELECT * FROM ctis.share_grant WHERE id=$1 AND project_id=$2 AND revoked_at IS NULL',[c.input.id,c.access.project.id])
  check(g,'Share not found',404)
  if(what==='revoke')await c.q('UPDATE ctis.share_grant SET revoked_at=now() WHERE id=$1',[g.id])
  else await c.q('UPDATE ctis.share_grant SET role=$2 WHERE id=$1',[g.id,c.input.role])
  await c.q('UPDATE ctis.account SET access_version=access_version+1 WHERE user_id=$1',[g.owner_id])
  await audit(c,'share.'+(what==='revoke'?'revoked':'updated'),g.grantee_email,{id:g.id,role:c.input.role})
  return {share:g.id,revoked:what==='revoke'}
}

export const operations=Object.keys(ops)

// execute(user, {op, project?, input, requestId?, revision?}, source) -> result
// source: 'web', 'Claude', 'ChatGPT', or the assistant workspace ('Claude workspace'), recorded in Logs.
// services: {billing} (stripeBilling); omitted in tests and in the dev server.
export function ctis(db,services={}){
  return async function execute(user,request,source='web'){
    check(user?.id&&user.email,'Sign in to TrialAgents CTIS',401)
    const def=ops[request?.op];check(def,'Unknown operation '+request?.op,400)
    check(!def.people||!assistantSource(source),'Only a person can do this, in TrialAgents CTIS',403)
    const input=parse(def.input??inputs[request.op],request.input)
    if(def.write)parse(uuid,request.requestId)
    if(def.project)parse(uuid,request.project)
    try{return await transact(input)}
    catch(e){
      // RUN-11: a refused save is rolled back with its transaction, so it is counted in a transaction of its own.
      if(request.op==='version.save'&&e.status>=400&&e.status<500&&![401,403,404].includes(e.status)&&!e.replayConflict)
        await countRefusal(db,user,{...request,source},input,e).catch(x=>console.error('ctis_refusal_not_counted',x?.message))
      throw e
    }
  async function transact(input){return db.transaction(async q=>{
      // The account is written only when it is new or its email or name changed: a read then takes no row lock and
      // waits for no write (opening a document while the assistant saves was slow).
      const email=user.email.toLowerCase(),name=person(user),known=await one(q,'SELECT email,display_name FROM ctis.account WHERE user_id=$1',[user.id])
      if(!known||known.email!==email||known.display_name!==name)await q(`INSERT INTO ctis.account(user_id,email,display_name) VALUES($1,$2,$3)
        ON CONFLICT(user_id) DO UPDATE SET email=EXCLUDED.email,display_name=EXCLUDED.display_name`,[user.id,email,name])
      let d
      if(def.write){
        d=digest({op:request.op,project:request.project??null,input,revision:request.revision??null})
        const prior=await one(q,'SELECT digest,result FROM ctis.receipt WHERE actor=$1 AND key=$2',[user.id,request.requestId])
        if(prior){if(prior.digest!==d)throw Object.assign(new CtisError('This request ID was already used for a different change',409),{replayConflict:true});return prior.result}
      }
      const c={q,user,source,input,request,services}
      if(def.project)c.access=await projectAccess(q,user,request.project,{lock:!!def.write})
      let out=await def.run(c)
      if(def.write&&suppliesFromSources.has(request.op)){const auto=await autoSupply(c);if(auto.length&&out&&typeof out==='object')out={...out,supplied_from_sources:auto}}
      const result=JSON.parse(json(out))
      if(def.write)await q('INSERT INTO ctis.receipt(actor,key,digest,result) VALUES($1,$2,$3,$4)',[user.id,request.requestId,d,json(result)])
      return result
    })}
  }
}

// RUN-11: three refused saves of the same step in a run mark the run Failed, with the last reason. Continue clears it.
export const FAIL_AFTER=3
async function countRefusal(db,user,request,input,e){
  await db.transaction(async q=>{
    const access=await projectAccess(q,user,request.project)
    const [doc,step]=String(input.deliverable??'').split('-')
    if(!doc||!step||!access.canSeeStep(doc,step))return
    const board=await loadBoard(q,access.project),info=runInfo(board,doc)
    if(!info.steps.includes(step))return
    const run=info.steps[0]===step&&!(info.inProgress&&info.inRun.has(step))?info.top+1:info.latest
    const row=await one(q,`INSERT INTO ctis.run_state(project_id,document_id,run,step_id,holder,at,refused,failed,reason) VALUES($1,$2,$3,$4,$5,now(),1,false,$6)
      ON CONFLICT(project_id,document_id) DO UPDATE SET holder=EXCLUDED.holder,at=now(),reason=EXCLUDED.reason,
        refused=CASE WHEN ctis.run_state.run=EXCLUDED.run AND ctis.run_state.step_id=EXCLUDED.step_id THEN ctis.run_state.refused+1 ELSE 1 END,
        run=EXCLUDED.run,step_id=EXCLUDED.step_id RETURNING refused`,[access.project.id,doc,run,step,request.source??'assistant',String(e.message??'').slice(0,500)])
    if(row.refused>=FAIL_AFTER)await q('UPDATE ctis.run_state SET failed=true WHERE project_id=$1 AND document_id=$2',[access.project.id,doc])
  })
}
