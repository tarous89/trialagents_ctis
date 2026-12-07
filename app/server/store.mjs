import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import {check,parse,inputs,splitDeliverable,stepTypes,stepNames,uuid,planFilename} from './rules.mjs'
import {redactDocx,redactPdf,redactContent} from './redact.mjs'
import {projectAccess,requireOwner,requireEdit,requireComment,teamActive} from './access.mjs'
import {loadBoard,visibleBoard,effectiveResources} from './board.mjs'
import {cell,documentStatuses,finalStatus,nextStep,canApprove,orderedDocuments,issueCount,flaggedCount,openRevision,referenceOf,inReferencePackage,applicableSteps,redactionStatus,deviationStatus,awaitingFile,needsRedaction,sourceMatches,isRedactedName,ACTION_REQUIRED,APPROVED} from './status.mjs'
import {applyChanges} from './content.mjs'
import {attachUpload,attachText,searchPassages,snippet,storeFile,readFile as readStoredFile,extractText,textState,readableNote,sourceStates,receipt,sha256,kindOf,MAX_FILE_BYTES} from './sources.mjs'
import {currentCatalog,catalogFile,submissionNote} from './catalog.mjs'
import {fillTemplate} from './word.mjs'
import {stepContext} from './step-context.mjs'
const DOCX='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const extOf=mime=>mime==='application/pdf'?'.pdf':mime===DOCX?'.docx':'.txt'
const mimeOfKind={pdf:'application/pdf',docx:DOCX,text:'text/plain'}
import {enqueue,link as mailLink,mailTypes,wants} from './mail.mjs'
import {groundClaims,checklistView} from './evidence.mjs'

// Notifications go to the project owner (and mentioned people); the outbox checks access and switches again at send time.
async function ownerEmail(q,project){return (await one(q,'SELECT email FROM ctis.account WHERE user_id=$1',[project.owner_id]))?.email}
// How people see a document in emails: its number and name, never its ID (#4 Cover letter, not D04).
const docNumber=id=>{const m=/^D0*(\d+)$/.exec(String(id??''));return m?'#'+m[1]:String(id??'')}

const json=JSON.stringify
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v
const digest=v=>createHash('sha256').update(json(canonical(v))).digest('hex')
const person=u=>[u.firstName,u.lastName].filter(Boolean).join(' ')||u.email
const one=async(q,sql,p)=>(await q(sql,p))[0]
// Assistants act for a person, but some actions are for people only (docs/MCP.md §3).
export const assistantSource=s=>s==='Claude'||s==='ChatGPT'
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
    const st=documentStatuses(board,d.id)
    if(st.some(s=>s.status===ACTION_REQUIRED))needAction++
    if(finalStatus(board,d.id,st).status===APPROVED)approved++
  }
  return {documents:board.documents.length,need_action:needAction,approved}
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
    if(!d.supplied)continue
    const fits=sources.filter(r=>!used.has(r.id)&&sourceMatches(d,r)).map(r=>({resource:r.id,name:r.name,file:r.file_name,version:r.version,redacted:isRedactedName(r.name)||isRedactedName(r.file_name)}))
    const full=fits.find(f=>!f.redacted),red=fits.find(f=>f.redacted)
    if(d.awaiting_file&&(full||red))d.suggested_source=full??red
    if(red&&d.published&&!d.redaction?.supplied&&d.redaction?.status!=='done')d.suggested_redacted=red
  }
  return view
}

function planView(c,board,cat=null){
  const a=c.access,b=visibleBoard(board,a)
  // Submission notes: what the country's planning checklist says others must fill in or sign.
  const noteOf=d=>cat?cat.planningRows(d,{submission_type:a.project.submission_type}).map(submissionNote).find(Boolean)??null:null
  const nationalOf=d=>cat?.contentTemplate(d)?.header.national_template??null
  const documents=orderedDocuments(b).map(d=>{
    const statuses=documentStatuses(board,d.id).filter(s=>a.canSeeStep(d.id,s.step))
    const ref=referenceOf(board,d.id)
    const fin=finalStatus(board,d.id),mime=fin.version&&board.files.get(cell(d.id,fin.step)+'|'+fin.version)
    return {...d,published:needsRedaction(d),
      cells:statuses.map(s=>{const sup=s.step===applicableSteps(board,d.id)[0]?.id&&board.current.get(cell(d.id,s.step))?.supplied
        return {...s,deliverable:d.id+'-'+s.step,issues:board.issues.get(cell(d.id,s.step))||0,flagged:board.flagged.get(cell(d.id,s.step))||0,...(sup?{supplied:{held_outside:!!sup.held_outside,name:sup.name??''}}:{})}}),
      final:{...fin,...(mime?{ext:extOf(mime)}:{})},redaction:redactionStatus(board,d.id),submission_note:noteOf(d),deviation:deviationStatus(board,d.id,!!nationalOf(d)),...(awaitingFile(board,d)?{awaiting_file:true}:{}),
      ...(inReferencePackage(board,d)?{reference_package:true}:{}),...(ref?{reference:{document:ref.document,approved:!!ref.approved}}:{})}
  })
  const canRun=a.owner||a.projectRole==='editor'
  return {project:projectView(a.project),role:a.owner?'owner':a.projectRole||'shared',steps:board.steps,documents,
    summary:summarize(b),next:canRun?nextStep(board):null}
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
async function threadsOf(c,doc,step){
  return c.q(`SELECT t.number,t.kind,t.category,t.severity,t.key,t.version_n,t.anchor,t.text,t.status,t.mentions,t.actor_name,t.source,t.created_at,t.resolved_by,t.edited_at,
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
  check(f.status===APPROVED,'Approve the final document of '+documentId+' first: the redacted version is made from the approved final version.',409)
  const v=await one(c.q,'SELECT n,content,file_id,supplied FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,documentId,f.step,f.version])
  const file=v.file_id?await readStoredFile(c.q,v.file_id):null
  const kind=file?kindOf(file.name,file.mime):'content'
  return {d,f,v,file,kind}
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
    await q('INSERT INTO ctis.document(project_id,id,name,part,country,language,variant,code,filename,position,catalog,population,based_on,supplied,redact) SELECT $2,id,name,part,country,language,variant,code,filename,position,catalog,population,based_on,supplied,redact FROM ctis.document WHERE project_id=$1 AND removed_at IS NULL',[src.id,id])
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
    const docIds=new Set()
    for(const d of documents){
      check(!docIds.has(d.id),'Document '+d.id+' appears twice');docIds.add(d.id)
      // Part I is shared (EU), except its national-language versions (a label, cover letter or synopsis in a member
      // state's language), which may carry that member state's code. Part II is always one member state.
      check(d.part==='I'||d.country!=='EU',d.id+': Part II documents use a member state code, not EU')
    }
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
      await q(`INSERT INTO ctis.step(project_id,id,type,name,instruction,position,paused) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(project_id,id) DO UPDATE SET type=EXCLUDED.type,name=EXCLUDED.name,instruction=EXCLUDED.instruction,position=EXCLUDED.position,paused=EXCLUDED.paused,removed_at=NULL`,
        [pid,s.id,s.type,s.name||stepNames[s.type],s.instruction,i,s.paused])
    await q('UPDATE ctis.step SET removed_at=now() WHERE project_id=$1 AND removed_at IS NULL AND NOT (id=ANY($2))',[pid,[...taken]])
    for(const [i,d] of documents.entries())
      await q(`INSERT INTO ctis.document(project_id,id,name,part,country,language,variant,code,filename,position,catalog,population,based_on,supplied,redact) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT(project_id,id) DO UPDATE SET name=EXCLUDED.name,part=EXCLUDED.part,country=EXCLUDED.country,language=EXCLUDED.language,variant=EXCLUDED.variant,
          code=EXCLUDED.code,filename=EXCLUDED.filename,position=EXCLUDED.position,catalog=EXCLUDED.catalog,population=EXCLUDED.population,based_on=EXCLUDED.based_on,
          supplied=EXCLUDED.supplied,redact=EXCLUDED.redact,removed_at=NULL`,
        [pid,d.id,d.name,d.part,d.country,d.language,d.variant,d.code,d.filename,i,json(d.catalog),d.population,d.based_on??null,d.supplied,d.redact??null])
    await q('UPDATE ctis.document SET removed_at=now() WHERE project_id=$1 AND removed_at IS NULL AND NOT (id=ANY($2))',[pid,[...docIds]])
    await q('DELETE FROM ctis.cell_na WHERE project_id=$1',[pid])
    for(const x of na)await q('INSERT INTO ctis.cell_na VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[pid,x.document,x.step])
    // Countries used by the plan are added to the project, keeping the existing order.
    const countries=[...c.access.project.countries]
    for(const d of documents)if(d.part==='II'&&!countries.includes(d.country))countries.push(d.country)
    // The user's decision to go ahead with unapproved references stays (it names the reference, so a changed one asks again).
    const keep=c.access.project.planning?.reference_use,plann=planning&&(keep?{...planning,reference_use:keep}:planning)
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

  'step.context':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),canRun=c.access.owner||c.access.projectRole==='editor'
    if(c.input.deliverable){const [doc,step]=splitDeliverable(c.input.deliverable);check(c.access.canSeeStep(doc,step),'Deliverable '+c.input.deliverable+' not found',404)}
    else check(canRun,'Only the owner or a project editor can run the plan. Name a deliverable you can work on.',403)
    try{return await stepContext({q:c.q,project:c.access.project,board,catalog:await currentCatalog(c.q),deliverable:c.input.deliverable,revise:c.input.revise,canRun})}
    catch(e){check(false,e.message,e.status??500)}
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
    const versions=await c.q('SELECT n,created_at,actor_name,source,restored_from,note FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 ORDER BY n',[pid,doc,step])
    const n=c.input.n??versions.at(-1)?.n
    // known: the version the view already holds (PERF-3). When it is the one to show, its body is not read or sent again.
    const unchanged=!!n&&c.input.known===n&&versions.some(v=>v.n===n)
    const version=n&&!unchanged?await one(c.q,'SELECT n,content,claims,fill,file_id,basis,resources,catalog,note,past_issues,restored_from,supplied,checks,actor_name,source,created_at FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,n]):null
    check(!c.input.n||version||unchanged,'Version '+c.input.n+' not found',404)
    const threads=await threadsOf(c,doc,step)
    const status=documentStatuses(board,doc).find(x=>x.step===step)
    // A Checklist step shows the checklist itself: every item of the content template with its result.
    const stepRow=board.steps.find(x=>x.id===step)
    if(version&&stepRow?.type==='checklist'){
      const cat=await currentCatalog(c.q)
      version.checklist=checklistView(cat.contentTemplate(board.documents.find(x=>x.id===doc)),version.checks,cat.workflow('checklist'))
    }
    // Flagged items stay visible: this step's, and the document's across its steps (carried into the final document).
    const flagged={step:board.flagged.get(key)||0,document:flaggedCount(board,doc)}
    // A revision asked for from the view: shown as "Revision requested" until the assistant saves the next version.
    const rq=openRevision(board,doc,step),revision=rq?{n:rq.n,by:rq.by,at:rq.at}:null
    // resources: false (the view) leaves the document's sources out; it loads them when the user opens them.
    const res=c.access.canSeeResources&&c.input.resources!==false?await effectiveResources(c.q,pid,doc):null
    // stamp: the project's change stamp as of this read (workspace.stamp), so the view knows later whether to read again.
    const stamp=(await one(c.q,'SELECT max(id)::text AS id FROM ctis.audit WHERE project_id=$1',[pid]))?.id??'0'
    return {deliverable:c.input.deliverable,document:d,step:s,status,flagged,revision,final:finalStatus(board,doc),versions,version,threads,
      ...(unchanged?{version_unchanged:n}:{}),stamp,
      first_step:applicableSteps(board,doc)[0]?.id===step,redaction:redactionStatus(board,doc),
      role:c.access.role(doc,step),resources:res,can_see_resources:!!c.access.canSeeResources}
  }},

  'version.save':{project:true,write:true,async run(c){
    const i=c.input,q=c.q,pid=c.access.project.id
    const board=await loadBoard(q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    const statuses=documentStatuses(board,doc),st=statuses.find(x=>x.step===step)
    check(st.status!=='not_applicable',i.deliverable+' is not part of the plan for this document',409)
    const cur=board.current.get(key),curN=cur?.n||0
    check(i.base===curN,'A newer version of '+i.deliverable+' exists. Read it and retry.',409,{current:curN})
    const applicable=statuses.filter(x=>x.status!=='not_applicable'),idx=applicable.findIndex(x=>x.step===step),prev=applicable[idx-1]
    const docRow=board.documents.find(x=>x.id===doc),stepRow=board.steps.find(x=>x.id===step)
    // A supplied document is never drafted: its first step records the sponsor's file (document.supply).
    check(!(docRow.supplied&&idx===0),doc+' is supplied by the sponsor. Record its file with save_ctis action supply_document (a file the user gave you, a stored source, or held_outside), or ask the user to upload it in the workspace.',409)
    if(prev){
      check(prev.version,'Run '+doc+'-'+prev.step+' first: this step works on its output.',409,{blocked_by:doc+'-'+prev.step})
    }
    // A requested revision that needs no change (every comment was resolved, so ignored, or answered without a change):
    // empty changes close the request without a new version, so later steps are not marked as changed, and the run
    // moves on. The answers in addressed are still posted.
    const nothing=i.changes&&!i.content&&!i.changes.sections.length&&!i.changes.remove.length&&i.changes.title===undefined
    if(nothing&&curN>0&&openRevision(board,doc,step)){
      check(!i.findings.length,'Findings need a new version: send the changed sections.')
      for(const a of i.addressed){
        const t=await threadOf(c,doc,step,a.thread)
        await q('INSERT INTO ctis.thread_reply(thread_id,text,actor,actor_name,source) VALUES($1,$2,$3,$4,$5)',[t.id,a.reply,c.user.id,person(c.user),c.source])
        if(a.resolve)await q("UPDATE ctis.thread SET status='resolved',resolved_by=$2,resolved_source=$3,resolved_at=now() WHERE id=$1",[t.id,c.user.id,c.source])
      }
      await q("UPDATE ctis.revision_request SET status='done',done_version=$4,done_at=now() WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND status='requested'",[pid,doc,step,curN])
      await touch(c)
      await audit(c,'revision.unchanged',i.deliverable,{n:curN,addressed:i.addressed.map(a=>a.thread),note:i.note??''})
      const after=await loadBoard(q,c.access.project)
      return {deliverable:i.deliverable,n:curN,unchanged:true,status:documentStatuses(after,doc).find(x=>x.step===step),findings:[],past_issues:[],
        flagged:{step:after.flagged.get(cell(doc,step))||0,document:flaggedCount(after,doc)},next:c.access.owner||c.access.projectRole==='editor'?nextStep(after):null}
    }
    // Earlier steps with unresolved issues: refused unless the user asked to move on; then they are continued and flagged.
    const pastIssues=applicable.slice(0,Math.max(idx,0)).filter(x=>x.version&&!x.continued&&issueCount(board,doc,x.step)>0)
    let flagged=[]
    if(pastIssues.length){
      const codes=pastIssues.map(x=>doc+'-'+x.step)
      check(i.continue_past,codes.join(', ')+' needs action. Tell the user what is unresolved and ask whether to move on anyway; if they agree, save again with continue_past: true (in ChatGPT: ctis_continue_past).',409,{blocked_by:codes})
      for(const x of pastIssues){
        await q('INSERT INTO ctis.continued(project_id,document_id,step_id,version_n,actor) VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,document_id,step_id) DO UPDATE SET version_n=EXCLUDED.version_n,actor=EXCLUDED.actor,created_at=now()',[pid,doc,x.step,x.version,c.user.id])
        const open=await q("SELECT number,category,text FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND status='open' AND severity='input_required' ORDER BY number",[pid,doc,x.step])
        flagged.push({deliverable:doc+'-'+x.step,version:x.version,source_changed:x.sourceChanged,open})
        await audit(c,'continue.set',doc+'-'+x.step,{n:x.version,asked_in_chat:true,for:i.deliverable})
      }
    }
    const basis=prev?{step:prev.step,n:prev.version}:null
    // The first content step of an adapted document records which version of its reference it was drafted from.
    const ref=!prev&&referenceOf(board,doc),refUsed=ref&&(ref.approved?{document:ref.document,...ref.approved,approved:true}:ref.latest?{document:ref.document,...ref.latest,approved:false}:null)
    let content=i.content,claims=i.claims??[],checks=i.checks,touched=null
    // Neither content nor changes: the step keeps its input as it is (for example a Checklist on a supplied document).
    if(!i.content&&!i.changes){
      check(prev,'Send the content: '+i.deliverable+' is the first step of '+doc+'.')
      content=(await one(q,'SELECT content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,prev.step,prev.version])).content
    }
    if(i.changes){
      check(curN>0,'There is no version to revise yet. Send the full content.',409)
      const old=await one(q,'SELECT content,claims,checks FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,curN])
      ;({content,touched}=applyChanges(old.content,i.changes))
      claims=[...old.claims.filter(x=>!touched.has(x.section)),...(i.claims??[])]
      // A revision keeps the checklist results it does not report again.
      const again=new Set(i.checks.map(x=>x.id))
      checks=[...(old.checks??[]).filter(x=>!again.has(x.id)),...i.checks]
    }
    // TrialAgents AI raises only what a person must act on (catalog/workflow/findings.md); comments are for people.
    check(!i.findings.some(f=>f.category==='comment'),'Findings are only for what a person must act on: missing, conflict or decision. Fix everything else in the document and say what you corrected in note.')
    const ids=new Set(content.sections.map(s=>s.id))
    for(const x of [...claims,...i.findings,...checks])check(!x.section||ids.has(x.section),'Unknown section '+x.section)
    // Evidence: source name, version, location and the quoted sentence from the stored passage; the words located in the text.
    const resourcesNow=await effectiveResources(q,pid,doc)
    claims=await groundClaims(q,claims,{resources:new Map(resourcesNow.map(r=>[r.id,r])),sections:content.sections})
    const n=curN+1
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
        fileId=await storeFile(q,{ownerId:owner,name:docRow.filename+'_v'+n+'.docx',mime:DOCX,buffer:r.buffer})
        // Empty Word fields and images that could not be added are completed later: flagged, never blocking.
        for(const m of r.missing){const sl=slots.find(x=>x.id===m);wordFindings.push({category:'missing',severity:'flagged',text:'Fill the Word field '+m+(sl?.description?': '+sl.description:''),key:'word-'+m})}
        for(const img of r.images.filter(x=>!x.ok))wordFindings.push({category:'missing',severity:'flagged',text:'An image could not be added: upload it as a PNG or JPEG file in the workspace.',key:'image-'+img.file})
        for(const x of styling.chain)used.push({id:x.id,version:x.version})
      }
    }
    const findings=[...i.findings,...wordFindings.filter(w=>!i.findings.some(f=>f.key===w.key))]
    // The sponsor's file passes through the later steps of a supplied document unchanged.
    let supplied=null
    if(docRow.supplied&&prev&&!fileId){
      const b=await one(q,'SELECT file_id,supplied FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,prev.step,prev.version])
      fileId=b.file_id;supplied=b.supplied
    }
    await q(`INSERT INTO ctis.version(project_id,document_id,step_id,n,content,claims,fill,file_id,basis,resources,catalog,note,past_issues,actor,actor_name,source,reference,supplied,checks)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [pid,doc,step,n,json(content),json(claims),i.fill?json(i.fill):null,fileId,json(basis),json(resourcesNow),json(used),i.note,json(flagged),c.user.id,person(c.user),c.source,refUsed?json(refUsed):null,supplied?json(supplied):null,json(checks)])
    // Findings: re-reported keys keep their thread and number; in a revision, findings on untouched sections carry over; others are superseded.
    const open=await q("SELECT id,number,key,anchor FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND kind='finding' AND status='open'",[pid,doc,step])
    const keep=new Set(),saved=[],ignored=[]
    let number=await nextNumber(q,pid,doc,step)
    for(const f of findings){
      const anchor=json({section:f.section,quote:f.quote})
      const known=f.key&&await one(q,'SELECT id,number,status,resolved_source FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND key=$4',[pid,doc,step,f.key])
      // Resolved by a person: ignored. It is not raised again; the document keeps the default wording or the blank.
      if(known&&resolvedByPerson(known)){ignored.push({number:known.number,text:f.text});continue}
      if(known){
        await q("UPDATE ctis.thread SET category=$2,text=$3,anchor=$4,version_n=$5,severity=$6,status='open',resolved_by=NULL,resolved_source=NULL,resolved_at=NULL WHERE id=$1",[known.id,f.category,f.text,anchor,n,f.severity??'input_required'])
        keep.add(known.id);saved.push({number:known.number,category:f.category,severity:f.severity??'input_required',text:f.text})
      }else{
        await q(`INSERT INTO ctis.thread(id,project_id,document_id,step_id,number,kind,category,version_n,anchor,text,key,actor,actor_name,source,severity)
          VALUES($1,$2,$3,$4,$5,'finding',$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[randomUUID(),pid,doc,step,number,f.category,n,anchor,f.text,f.key??null,c.user.id,person(c.user),c.source,f.severity??'input_required'])
        saved.push({number:number++,category:f.category,severity:f.severity??'input_required',text:f.text})
      }
    }
    for(const t of open){
      if(keep.has(t.id))continue
      if(touched&&!touched.has(t.anchor?.section))await q('UPDATE ctis.thread SET version_n=$2 WHERE id=$1',[t.id,n])
      else await q("UPDATE ctis.thread SET status='resolved',resolved_by='system',resolved_source='system',resolved_at=now() WHERE id=$1",[t.id])
    }
    for(const a of i.addressed){
      const t=await threadOf(c,doc,step,a.thread)
      await q('INSERT INTO ctis.thread_reply(thread_id,text,actor,actor_name,source) VALUES($1,$2,$3,$4,$5)',[t.id,a.reply,c.user.id,person(c.user),c.source])
      if(a.resolve)await q("UPDATE ctis.thread SET status='resolved',resolved_by=$2,resolved_source=$3,resolved_at=now() WHERE id=$1",[t.id,c.user.id,c.source])
    }
    await snapshotFindings(q,pid,doc,step,n)
    await touch(c)
    await audit(c,'version.saved',i.deliverable,{n,mode:i.changes?'changes':'full',findings:saved.length,addressed:i.addressed.map(a=>a.thread)})
    // The revision the user asked for is this version: the run moves on from here.
    await q("UPDATE ctis.revision_request SET status='done',done_version=$4,done_at=now() WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND status='requested' AND version_n<=$5",[pid,doc,step,n,i.base])
    {
      // No email per saved draft. One email when a document needs the owner: its name and step, and what to answer.
      const p=c.access.project,to=await ownerEmail(q,p),d=docRow.name
      // Flagged items are completed later: they need no email.
      const fresh=saved.filter(f=>f.severity==='input_required'&&!open.some(t=>t.number===f.number))
      if(fresh.length)await enqueue(q,{owner:p.owner_id,project:pid,recipient:to,category:'finding',dedupe:'finding:'+pid+':'+i.deliverable+':'+n,
        subject:'Action needed: '+d+' ('+stepRow.name+')',
        message:docNumber(doc)+' '+d+' in '+p.name+' needs your input. The '+stepRow.name+' (version '+n+') has '+(fresh.length===1?'one question':fresh.length+' questions')+' for you:\n\n'
          +fresh.map(f=>'• '+f.text).join('\n')+'\n\nReply in the comments or in the chat, then ask the assistant for a new version.',link:mailLink(pid,i.deliverable)})
    }
    const after=await loadBoard(q,c.access.project)
    const fin=finalStatus(after,doc)
    const carried=flaggedCount(after,doc)
    if(fin.status==='awaiting_approval'&&fin.step===step){const p=c.access.project,to=await ownerEmail(q,p)
      await enqueue(q,{owner:p.owner_id,project:pid,recipient:to,category:'approval',dedupe:'approval:'+pid+':'+i.deliverable+':'+n,
        subject:docRow.name+' is ready for your approval',message:docNumber(doc)+' '+docRow.name+' in '+p.name+' has finished its last step ('+stepRow.name+', version '+n+'). Read it and approve the final document in TrialAgents CTIS.'
          +(carried?' '+(carried===1?'One flagged item is':carried+' flagged items are')+' carried into the final document, to complete later.':''),link:mailLink(pid,i.deliverable)})}
    const notFound=claims.filter(x=>x.located===false).map(x=>({section:x.section,text:x.text}))
    const unchecked=claims.filter(x=>x.kind==='source'&&x.source?.checked===false).map(x=>({section:x.section,text:x.text,passage:x.source.passage}))
    return {deliverable:i.deliverable,n,status:documentStatuses(after,doc).find(x=>x.step===step),findings:saved,...(ignored.length?{ignored}:{}),past_issues:flagged,flagged:{step:after.flagged.get(cell(doc,step))||0,document:carried},
      ...(notFound.length?{claims_not_in_text:notFound.slice(0,20)}:{}),...(unchecked.length?{claims_passage_missing:unchecked.slice(0,20)}:{}),file:fileId?(stepRow.type==='style'?docRow.filename+'_v'+n+'.docx':supplied?.name??null):null,
      next:c.access.owner||c.access.projectRole==='editor'?nextStep(after):null}
  }},

  // A supplied document's file, recorded on its first step: uploaded (by a person or by the assistant from a file the
  // user gave it), a stored source, or confirmed as held outside TrialAgents CTIS. It is not drafted.
  'document.supply':{project:true,write:true,async run(c){
    const i=c.input,q=c.q,pid=c.access.project.id,board=await loadBoard(q,c.access.project)
    const d=board.documents.find(x=>x.id===i.document)
    check(d&&c.access.canSeeDocument(i.document),'Document '+i.document+' not found',404)
    check(d.supplied,i.document+' is not marked as supplied in the plan. Save the plan with supplied: true for it first.',409)
    const first=applicableSteps(board,d.id)[0];check(first,i.document+' has no step that applies',409)
    requireEdit(c.access,d.id,first.id)
    const owner=c.access.project.owner_id,key=cell(d.id,first.id)
    const wantsRedacted=!!(i.redacted_resource||i.redacted_file),givesFull=!!(i.resource||i.file||i.held_outside)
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
      await q(`INSERT INTO ctis.version(project_id,document_id,step_id,n,content,claims,file_id,basis,resources,catalog,note,actor,actor_name,source,supplied)
        VALUES($1,$2,$3,$4,$5,'[]',$6,NULL,$7,'[]',$8,$9,$10,$11,$12)`,
        [pid,d.id,first.id,n,json(content),fileId,json(await effectiveResources(q,pid,d.id)),i.note||(i.held_outside?'Held outside TrialAgents CTIS':'Supplied: '+name),c.user.id,person(c.user),c.source,json(supplied)])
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
    return {deliverable:d.id+'-'+first.id,n,supplied,...(redacted?{redacted}:{}),passages:chunks.length,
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
      instructions:guide,
      output:kind==='pdf'
        ?'The final document is a PDF. Before redacting, ask the user to choose: upload the Word version as a new supplied version (best), or redact this PDF with the pages that contain redactions turned into images (their text can no longer be copied or searched). Then save_ctis action save_redaction with document '+d.id+', terms and pdf_method: pages_as_images.'
        :'save_ctis action save_redaction with document '+d.id+' and terms: each exact text to redact as it appears in the document, with its category. The server redacts the approved file and checks the result.'}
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
    await touch(c)
    await audit(c,'document.redacted',d.id,{n,from_version:f.version,method,redactions:terms.reduce((a,t)=>a+t.count,0),pages:r.pages})
    return {document:d.id,n,from:{deliverable:d.id+'-'+f.step,version:f.version},method,
      file:kind==='content'?base+'.txt':base+extOf(mimeOfKind[kind]),
      found:terms.filter(t=>t.count).map(t=>({text:t.text,category:t.category,count:t.count})),
      not_found:terms.filter(t=>!t.count).map(t=>t.text),pages_as_images:r.pages,warnings:r.warnings}
  }},
  // Deviation statement (only where the content template is a required national template): what the approved final
  // document changes in the national template's fixed text, and why. Made after the final document is approved.
  'deviation.context':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===c.input.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+c.input.document+' not found',404)
    const cat=await currentCatalog(c.q),tpl=cat.contentTemplate(d),nat=tpl?.header.national_template
    check(nat,d.id+' does not use a required national template, so it needs no deviation statement.',409)
    const f=finalStatus(board,d.id)
    check(f.status===APPROVED,'Approve the final document of '+d.id+' first: the deviation statement describes the final document.',409)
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
    check(f.status===APPROVED,'Approve the final document of '+d.id+' first.',409)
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

  'redaction.file':{project:true,async run(c){
    const board=await loadBoard(c.q,c.access.project),d=board.documents.find(x=>x.id===c.input.document)
    check(d&&c.access.canSeeDocument(d.id),'Document '+c.input.document+' not found',404)
    const n=c.input.n??board.redactions.get(d.id)?.n
    check(n,'There is no redacted version of '+d.id+' yet',404)
    const f=await redactedFile(c,d,n)
    return {name:f.name,mime:f.mime,size:f.buffer.length,content_base64:f.buffer.toString('base64')}
  }},

  'version.restore':{project:true,write:true,people:true,async run(c){
    const i=c.input,q=c.q,pid=c.access.project.id
    const board=await loadBoard(q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    const curN=board.current.get(key)?.n||0
    check(i.base===curN,'A newer version of '+i.deliverable+' exists.',409,{current:curN})
    check(i.n<curN,'Choose an earlier version to restore')
    const n=curN+1
    const v=await one(q,`INSERT INTO ctis.version(project_id,document_id,step_id,n,content,claims,fill,file_id,basis,resources,catalog,note,restored_from,actor,actor_name,source,supplied)
      SELECT project_id,document_id,step_id,$5,content,claims,fill,file_id,basis,resources,catalog,'Restored from v'||n,n,$6,$7,$8,supplied FROM ctis.version
      WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4 RETURNING n`,[pid,doc,step,i.n,n,c.user.id,person(c.user),c.source])
    check(v,'Version '+i.n+' not found',404)
    // The restored version's own findings come back on their original threads; the current ones are superseded.
    const {findings}=await one(q,'SELECT findings FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[pid,doc,step,i.n])
    await q("UPDATE ctis.thread SET status='resolved',resolved_by='system',resolved_source='system',resolved_at=now() WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND kind='finding' AND status='open'",[pid,doc,step])
    for(const f of findings)await q("UPDATE ctis.thread SET status='open',category=$5,text=$6,anchor=$7,version_n=$8,severity=$9,resolved_by=NULL,resolved_source=NULL,resolved_at=NULL WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND number=$4",
      [pid,doc,step,f.number,f.category,f.text,json(f.anchor),n,f.severity??'input_required'])
    await snapshotFindings(q,pid,doc,step,n)
    await touch(c)
    await audit(c,'version.restored',i.deliverable,{n,from:i.n})
    return {deliverable:i.deliverable,n}
  }},

  'comment.create':{project:true,write:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable),pid=c.access.project.id
    requireComment(c.access,doc,step)
    check(i.version<=(board.current.get(key)?.n||0),'Version '+i.version+' not found',404)
    await mentionable(c,i.mentions)
    const number=await nextNumber(c.q,pid,doc,step)
    await c.q(`INSERT INTO ctis.thread(id,project_id,document_id,step_id,number,kind,category,version_n,anchor,text,mentions,actor,actor_name,source)
      VALUES($1,$2,$3,$4,$5,'comment','comment',$6,$7,$8,$9,$10,$11,$12)`,[randomUUID(),pid,doc,step,number,i.version,json(i.anchor),i.text,i.mentions,c.user.id,person(c.user),c.source])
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
    await touch(c)
    await audit(c,'thread.replied',i.deliverable,{number,...(i.check?{check:i.check}:{})})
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

  'continue.set':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    const st=documentStatuses(board,doc).find(x=>x.step===step)
    check(st.status===ACTION_REQUIRED,'Nothing needs action on '+i.deliverable,409)
    check(board.current.get(key).n===i.n,'Version '+i.n+' is not the current version',409)
    await c.q('INSERT INTO ctis.continued(project_id,document_id,step_id,version_n,actor) VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,document_id,step_id) DO UPDATE SET version_n=EXCLUDED.version_n,actor=EXCLUDED.actor,created_at=now()',
      [c.access.project.id,doc,step,i.n,c.user.id])
    await touch(c)
    await audit(c,'continue.set',i.deliverable,{n:i.n})
    return {deliverable:i.deliverable,continued:i.n}
  }},
  'continue.undo':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    await c.q('DELETE FROM ctis.continued WHERE project_id=$1 AND document_id=$2 AND step_id=$3',[c.access.project.id,doc,step])
    await touch(c)
    await audit(c,'continue.undone',i.deliverable)
    return {deliverable:i.deliverable,continued:null}
  }},
  // Revise and continue: the user's request, kept on the server so any later turn (or another conversation) picks it up.
  'revision.request':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step,key}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    check(board.current.get(key)?.n===i.n,'Version '+i.n+' is not the current version',409)
    await c.q(`INSERT INTO ctis.revision_request(project_id,document_id,step_id,version_n,requested_by,requested_name,source) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(project_id,document_id,step_id) WHERE status='requested' DO UPDATE SET version_n=EXCLUDED.version_n,requested_by=EXCLUDED.requested_by,requested_name=EXCLUDED.requested_name,source=EXCLUDED.source,created_at=now()`,
      [c.access.project.id,doc,step,i.n,c.user.id,person(c.user),c.source])
    await touch(c)
    await audit(c,'revision.requested',i.deliverable,{n:i.n})
    return {deliverable:i.deliverable,revision:{n:i.n,by:person(c.user)}}
  }},
  'revision.cancel':{project:true,write:true,people:true,async run(c){
    const i=c.input,board=await loadBoard(c.q,c.access.project),{doc,step}=deliverableOf(c,board,i.deliverable)
    requireEdit(c.access,doc,step)
    await c.q("UPDATE ctis.revision_request SET status='cancelled',done_at=now() WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND status='requested'",[c.access.project.id,doc,step])
    await touch(c)
    await audit(c,'revision.cancelled',i.deliverable)
    return {deliverable:i.deliverable,revision:null}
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
    const why=canApprove(board,doc,step,i.n);check(!why,why,409)
    await c.q('INSERT INTO ctis.approval(project_id,document_id,step_id,version_n,plan_rev,actor,actor_name) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [c.access.project.id,doc,step,i.n,c.access.project.plan_rev,c.user.id,person(c.user)])
    await touch(c)
    await audit(c,'final.approved',i.deliverable,{n:i.n,plan_rev:c.access.project.plan_rev})
    return {deliverable:i.deliverable,approved:i.n}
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
    const done=await completeSource(c,row,{...i,file:sameFile?undefined:i.file,notes:existing?i.notes||undefined:undefined})
    await audit(c,existing?'resource.completed':'resource.recorded',i.name,{id,category:i.category,version:i.version,attached,...(existing?{reused:true}:{}),
      file:i.file?(done.reason?'pending':'stored'):undefined,text:i.text?(i.part?'part '+i.part+' of '+i.parts:'whole'):undefined},c.access?.project??{owner_id:ownerId,id:null})
    if(!existing){
      const older=await one(c.q,"SELECT version FROM ctis.resource WHERE owner_id=$1 AND category=$2 AND lower(name)=lower($3) AND id<>$4 AND version<>$5 ORDER BY created_at DESC LIMIT 1",[ownerId,i.category,i.name,id,i.version])
      if(older){const to=(await one(c.q,'SELECT email FROM ctis.account WHERE user_id=$1',[ownerId]))?.email
        await enqueue(c.q,{owner:ownerId,project:c.access?.project.id,recipient:to,category:'source',dedupe:'source:'+id,subject:'New version of '+i.name,
          message:i.name+(i.version?' v'+i.version:'')+' was recorded'+(older.version?' (earlier: v'+older.version+')':'')+'. Documents made with the earlier version may need a rerun.',link:mailLink(c.access?.project.id)})}
    }
    return sourceResult(c,id,{...done,...(sameFile?{duplicate_of:sameFile.id}:{})},{attached,...(existing?{reused:true}:{})})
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
    const v=n&&await one(c.q,'SELECT file_id FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,doc,step,n])
    check(v?.file_id,'This version has no Word file',404)
    const f=await readStoredFile(c.q,v.file_id)
    return {name:f.name,mime:f.mime,size:f.size,content_base64:f.buffer.toString('base64')}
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
    check(c.services.billing,'Billing is unavailable',503)
    const a=await one(c.q,'SELECT * FROM ctis.account WHERE user_id=$1 FOR UPDATE',[c.user.id])
    const r=await c.services.billing.checkout(c.q,a,c.user)
    await audit(c,'billing.checkout',null,{},{owner_id:c.user.id,id:null})
    return r
  }},
  'billing.portal':{people:true,input:empty,async run(c){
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
      if(f.status!=='approved'){manifest.push({document:d.id,name:d.name,status:f.status});continue}
      const v=await one(c.q,'SELECT file_id,content FROM ctis.version WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4',[c.access.project.id,d.id,f.step,f.version])
      const stored=v.file_id&&await readStoredFile(c.q,v.file_id)
      const name=d.filename+'_v'+f.version+(stored?extOf(stored.mime):'.txt')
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
  await q(`UPDATE ctis.version SET findings=coalesce((SELECT json_agg(json_build_object('number',number,'category',category,'severity',severity,'text',text,'anchor',anchor,'key',key) ORDER BY number)
      FROM ctis.thread WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND kind='finding' AND status='open'),'[]') WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$4`,[pid,doc,step,n])
}
async function notifyComment(c,code,number,text,mentions,reply=false){
  const p=c.access.project,owner=await ownerEmail(c.q,p),me=c.user.email.toLowerCase()
  const to=new Set([...(p.owner_id!==c.user.id?[owner]:[]),...mentions].map(e=>e.toLowerCase()).filter(e=>e!==me))
  if(!to.size)return
  const [docId,stepId]=code.split('-')
  const [named]=await c.q('SELECT d.name AS document,s.name AS step FROM ctis.document d JOIN ctis.step s ON s.project_id=d.project_id AND s.id=$3 WHERE d.project_id=$1 AND d.id=$2',[p.id,docId,stepId])
  const what=(named?.document??code)+(named?.step?' ('+named.step+')':'')
  for(const r of to)await enqueue(c.q,{owner:p.owner_id,project:p.id,recipient:r,category:'comment',dedupe:'comment:'+p.id+':'+code+':'+number+':'+Date.now()+':'+r,
    subject:(mentions.map(m=>m.toLowerCase()).includes(r)?person(c.user)+' mentioned you on ':person(c.user)+(reply?' replied on ':' commented on '))+what,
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
    return db.transaction(async q=>{
      // The account is written only when it is new or its email or name changed: a read then takes no row lock and
      // waits for no write (opening a document while the assistant saves was slow).
      const email=user.email.toLowerCase(),name=person(user),known=await one(q,'SELECT email,display_name FROM ctis.account WHERE user_id=$1',[user.id])
      if(!known||known.email!==email||known.display_name!==name)await q(`INSERT INTO ctis.account(user_id,email,display_name) VALUES($1,$2,$3)
        ON CONFLICT(user_id) DO UPDATE SET email=EXCLUDED.email,display_name=EXCLUDED.display_name`,[user.id,email,name])
      let d
      if(def.write){
        d=digest({op:request.op,project:request.project??null,input,revision:request.revision??null})
        const prior=await one(q,'SELECT digest,result FROM ctis.receipt WHERE actor=$1 AND key=$2',[user.id,request.requestId])
        if(prior){check(prior.digest===d,'This request ID was already used for a different change',409);return prior.result}
      }
      const c={q,user,source,input,request,services}
      if(def.project)c.access=await projectAccess(q,user,request.project,{lock:!!def.write})
      const result=JSON.parse(json(await def.run(c)))
      if(def.write)await q('INSERT INTO ctis.receipt(actor,key,digest,result) VALUES($1,$2,$3,$4)',[user.id,request.requestId,d,json(result)])
      return result
    })
  }
}
