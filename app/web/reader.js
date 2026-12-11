// The deliverable dialog: the document, its review threads, versions, sources, and the workflow actions.
import {call,write,downloadUrl} from './api.js'
import {E,$,icon,host,statusLabel,statusClass,categories,tone,languageName,fmtDate,fmtTime,initials,inline,plural,toast,modal,closeModal,drawer,closeDrawer,field,options,formData,askAssistant,docNo,deliverableLabel} from './ui.js'
import {nav} from './nav.js'
import {documentStyleVars} from '../shared/document-style.mjs'
import {startOpening,mark,finishOpening} from './timing.js'
import {renderAsync} from 'docx-preview'

// {project, code, data, n, history, compose, section, focus, picked, drafts, editing, onChange}
// picked: the text selected in the document (quote and section), kept when the Comment button takes the click.
// drafts: reply text being typed per thread, kept while the panel redraws.
let ctx=null

const stepOutput={draft:'Draft text',qc:'Annotated text',style:'Styled Word document',checklist:'Checklist report',team:'Review summary',guide:'Guideline review',custom:'Step result'}

export async function openDeliverable(project,code,{n,onChange,onClose}={}){
  ctx={project,code,n,history:false,compose:null,drafts:{},replying:new Set(),onChange,onClose}
  startOpening(code)
  // The reader opens at once with what the plan already shows (name, step, status); the document fills in when it comes.
  if(!cached(ctx))drawLoading()
  await load()
  if(host==='browser'&&ctx?.project===project&&ctx.code===code&&ctx.data?.role==='owner'){
    const url=new URL(location.href)
    if(url.searchParams.get('action')==='invite'){
      url.searchParams.delete('action')
      history.replaceState(null,'',url)
      inviteDialog()
    }
  }
}
// PERF-2: what the reader keeps, in two parts. A version's body (content, claims, checks) never changes once saved, so it
// is kept by project, deliverable and version number. The review state (status, comments, revision, the versions list)
// changes often, so it is kept by deliverable with the project's change stamp it was read at (workspace.stamp).
// PERF-3: reopening a document draws what is kept at once and asks for the stamp only; if it moved, the reader reads the
// review state again and the body only if a new version came (the server leaves out the body the view already holds).
const bodies=new Map(),reviews=new Map()
const cacheKey=c=>c.project+'|'+c.code+'|'+(c.n??''),bodyKey=(c,n)=>c.project+'|'+c.code+'#'+n
const cached=c=>{
  const hit=reviews.get(cacheKey(c));if(!hit)return null
  const n=hit.data.version_unchanged??hit.data.version?.n
  const version=n?bodies.get(bodyKey(c,n)):null
  if(n&&!version)return null
  return {...structuredClone(hit.data),version:version?structuredClone(version):null}
}
// Reads under way, shared: a document whose read started on hover opens from that same request. A change made meanwhile
// (gen) keeps an older answer out of the cache.
const inflight=new Map();let gen=0
// A change made from this view: the review state of that project is read again (bodies stay: versions do not change).
window.addEventListener('ctis:write',e=>{gen++;for(const k of [...reviews.keys(),...inflight.keys()])if(!e.detail.project||k.startsWith(e.detail.project+'|')){reviews.delete(k);inflight.delete(k)}})
function fetchDeliverable(c){
  const key=cacheKey(c);let p=inflight.get(key)
  if(p)return p
  const g=gen,prev=reviews.get(key)?.data,knownN=c.n??prev?.version_unchanged??c.data?.version?.n
  const known=knownN&&bodies.has(bodyKey(c,knownN))?knownN:undefined
  // Sources load when the user opens them, not with every document.
  p=call('deliverable.read',{project:c.project,input:{deliverable:c.code,...(c.n?{n:c.n}:{}),resources:false,file:true,facts:false,...(known?{known}:{})}}).then(data=>{
    if(ctx?.project===c.project&&ctx.code===c.code){mark('bridge_ms');mark('payload_bytes',JSON.stringify(data).length)}
    if(data.version_unchanged){
      const body=bodies.get(bodyKey(c,data.version_unchanged))
      if(!body)throw Object.assign(new Error('The document changed while it was read. Try again.'),{status:409})
      data={...data,version:structuredClone(body)}
    }else if(data.version)bodies.set(bodyKey(c,data.version.n),structuredClone(data.version))
    if(g===gen){const {version,...review}=data;reviews.set(key,{data:structuredClone({...review,version_unchanged:version?.n??null}),stamp:data.stamp})}
    return data
  })
  inflight.set(key,p)
  p.catch(()=>{}).finally(()=>{if(inflight.get(key)===p)inflight.delete(key)})
  return p
}
// Pointing at a cell of the plan starts reading its document, so it is often there by the time of the click.
export function prefetchDeliverable(project,code){
  const c={project,code};if(cached(c)||inflight.has(cacheKey(c))||inflight.size>2)return
  fetchDeliverable(c).catch(()=>{})
}
export const readerOpen=(project,code)=>!!ctx&&ctx.project===project&&ctx.code===code
async function load(){
  const c=ctx,hit=cached(c)
  mark('cache_hit',!!hit)
  if(hit){
    c.data=hit;resetVersionState(c);draw();await c.rendering;if(ctx===c)finishOpening()
    // Kept from an earlier opening: one stamp check says whether anything changed since.
    void verify(c)
    return
  }
  let data
  try{data=structuredClone(await fetchDeliverable(c))}
  catch(e){if(ctx===c){drawFailed(e);mark('failed',true);finishOpening()}return}
  if(ctx!==c)return // another document was opened meanwhile
  c.data=data;resetVersionState(c);if(c.claim!=null&&!factsShown()?.[c.claim])c.claim=null;draw();await c.rendering;if(ctx===c)finishOpening()
}
// What belongs to one version: the facts read for its Source QC tab and the text preview.
function resetVersionState(c){
  const of=c.code+'#'+c.data?.version?.n
  if(c.facts&&c.facts.of!==of){c.facts=null;c.preview=false;if(c.sideTab==='qc')c.sideTab='comments'}
  if(!docMode())c.sideTab=null
}
async function verify(c){
  const kept=reviews.get(cacheKey(c));if(!kept)return
  let stamp;try{({stamp}=await call('workspace.stamp',{project:c.project}))}catch{return}
  if(stamp!==kept.stamp&&ctx===c)await refreshReader(c.project)
}
// Something changed in the project (the assistant saved, a colleague commented): read the open document again and show
// what changed, without losing what is being typed. A new version redraws the document; new comments, replies or a new
// status redraw only the review panel. Nothing happens while a comment is being written or edited, or a change saves.
export async function refreshReader(project){
  const c=ctx
  if(!c?.data||c.project!==project||c.n||c.compose||c.editing||c.revising||saving.size)return
  reviews.delete(cacheKey(c))
  let data;try{data=await fetchDeliverable(c)}catch{return}
  if(ctx!==c||!c.data||c.compose||c.editing||c.revising||saving.size)return
  const sig=d=>JSON.stringify([d.versions.at(-1)?.n,d.version?.n,d.revision?.n??null])
  const review=d=>JSON.stringify([d.status,d.threads,d.final,d.flagged])
  if(sig(data)!==sig(c.data)){
    const scroll=$('#overlay .readingSurface')?.scrollTop
    c.data=structuredClone(data);resetVersionState(c);draw()
    const surface=$('#overlay .readingSurface');if(surface&&scroll)surface.scrollTop=scroll
    toast('A new version of '+c.code+' is here: v'+data.version?.n)
  }else if(review(data)!==review(c.data)){
    Object.assign(c.data,structuredClone({status:data.status,threads:data.threads,final:data.final,flagged:data.flagged,revision:data.revision}))
    redrawSidebar()
  }
}
// The reader before its data: the document's name, step and status from the plan, and a quiet loading area. VIEW-7: when
// the read fails, the same frame says so with Retry; the loading state never stays.
function drawLoading(failed=null){
  const plan=nav.state?.plan,[docId,stepId]=ctx.code.split('-')
  const doc=plan?.project?.id===ctx.project?plan.documents.find(d=>d.id===docId):null,cell=doc?.cells.find(x=>x.step===stepId),step=plan?.steps.find(s=>s.id===stepId)
  if(!failed&&(!doc||!cell))return
  const name=doc?.name??ctx.code,s=cell
  const state=s?'<span class="state '+statusClass[s.status]+'">'+statusLabel[s.status]+'</span> <span>'+E(step?.name??'')+' · '+E(languageName(doc.language))+(s.run?' · v'+s.run:'')+'</span>':''
  const body=failed
    ?'<article class="paper loadfailed" role="alert" data-read-failed><div class="paperKicker"><span class="frag">'+(doc?E(docNo(doc.id))+' · '+E(doc.code||doc.id):E(ctx.code))+'</span></div><h3 class="loadingtitle">'+E(name)+'</h3>'
      +'<div class="noteBox warning">'+icon('info')+' The document could not be loaded'+(failed.status&&failed.status<500&&failed.message?': '+E(failed.message):'.')+' Nothing is lost.</div>'
      +'<p><button type="button" class="btn primary" data-retry-read>'+icon('redo')+' Retry</button></p></article>'
    :'<article class="paper loading" aria-busy="true"><div class="paperKicker"><span class="frag">'+E(docNo(doc.id))+' · '+E(doc.code||doc.id)+'</span></div><h3 class="loadingtitle">'+E(name)+'</h3><p class="muted">Loading the document…</p></article>'
  modal('<div class="modalhead"><div><h2 id="overlaytitle">'+E(name)+' <span class="titlecode">'+E(ctx.code)+'</span></h2></div><button type="button" class="iconbtn" data-close-reader aria-label="Close window">'+icon('close')+'</button></div>'
    +'<div class="modalbody"><div class="readerToolbar"><div class="readertitle">'+state+'</div></div>'
    +'<div class="reviewLayout"><div class="readingSurface">'+body+'</div>'
    +'<aside id="review-sidebar" class="reviewSidebar" aria-label="Review"'+(failed?'':' aria-busy="true"')+'><div class="railTop"><h3>Review</h3></div><p class="nothreads">'+(failed?'Not loaded.':'Loading…')+'</p></aside></div></div>',
    {drawer:true,onClose:()=>{const done=ctx?.onClose;ctx=null;done?.()}})
}
const drawFailed=e=>drawLoading(e??{})

function block(b){
  switch(b.type){
    case 'heading':return '<h4>'+inline(b.text)+'</h4>'
    case 'paragraph':return '<p>'+inline(b.text)+'</p>'
    case 'list':return (b.style==='number'?'<ol>':'<ul>')+b.items.map(i=>'<li>'+inline(i)+'</li>').join('')+(b.style==='number'?'</ol>':'</ul>')
    case 'table':return '<table class="visitTable'+(b.style==='info'?' infoTable':'')+'">'+b.rows.map((r,i)=>'<tr>'+r.map((c,j)=>{const th=(b.header&&b.style!=='info'&&i===0)||(b.style==='info'&&j===0);return (th?'<th>':'<td>')+inline(c)+(th?'</th>':'</td>')}).join('')+'</tr>').join('')+'</table>'+(b.caption?'<p class="caption">'+inline(b.caption)+'</p>':'')
    case 'note':return '<div class="noteBox '+E(b.tone)+'">'+inline(b.text)+'</div>'
    case 'placeholder':return '<p><mark class="missingInfo">['+E(b.text.replace(/^\[|\]$/g,''))+']</mark></p>'
    case 'timeline':return '<div class="timeline">'+b.items.map((it,i)=>(i?'<span class="tlArrow" aria-hidden="true">→</span>':'')+'<div class="tlStep"><strong>'+inline(it.label)+'</strong>'+(it.detail?'<small>'+inline(it.detail)+'</small>':'')+'</div>').join('')+'</div>'+(b.caption?'<p class="caption">'+inline(b.caption)+'</p>':'')
    case 'image':return '<p class="caption">[Image'+(b.caption?': '+inline(b.caption):'')+']</p>'
    case 'page_break':return '<hr class="pagebreak">'
    default:return ''
  }
}

// A supplied document's first step: the sponsor's file is uploaded, given to the assistant, or confirmed as held outside.
const supplyStep=()=>!!(ctx.data.document.supplied&&ctx.data.first_step)
function paper(){
  const {data}=ctx,v=data.version,doc=data.document
  if(!v&&supplyStep()){
    return '<article class="paper stepbrief"><div class="paperKicker"><span class="frag">'+E(docNo(doc.id))+' · '+E(doc.code||doc.id)+'</span><span>'+E(languageName(doc.language))+'</span></div><h2>'+E(doc.name)+'</h2>'
      +'<p>Provided by the sponsor. TrialAgents CTIS checks it and prepares its redacted version when needed; it does not draft it.</p>'
      +'<p>Give the final file to '+E(window.ctisHost?.name??'Claude or ChatGPT')+' in the chat, or add it under Sources and ask the assistant to use it. If the file stays outside TrialAgents CTIS, tell the assistant it is ready.</p></article>'
  }
  if(!v){
    const s=data.status
    return '<article class="paper stepbrief"><div class="paperKicker"><span class="frag">'+E(docNo(doc.id))+' · '+E(doc.code||doc.id)+'</span><span>'+E(languageName(doc.language))+'</span></div><h2>'+E(doc.name)+'</h2>'
      +'<p>This step has not run yet.</p>'+(s.blockedBy?'<p>It waits for <button type="button" class="link" data-goto="'+doc.id+'-'+s.blockedBy+'">'+doc.id+'-'+s.blockedBy+'</button>, which needs action.</p>':'<p>The assistant runs it when the plan reaches it, or when you ask in Claude or ChatGPT.</p>')+'</article>'
  }
  // VIEW-1: a version with a Word file shows that file, rendered here from the bytes the user downloads (renderDocx).
  if(v.file&&!ctx.preview)return '<article class="paper docxpaper" aria-label="Full document"><div class="paperKicker"><span class="frag">'+E(docNo(doc.id))+' · '+E(doc.code||doc.id)+'</span> <span>'+E(languageName(doc.language))+' · '+E(versionLabel())+(ctx.n&&ctx.n!==data.versions.at(-1)?.n?' (earlier version)':'')
    +' · <span class="pagecount tipcell" tabindex="0" data-pagecount data-tip="Page breaks are approximate: the browser does not lay out pages exactly as Word does. Download the file to see its pages.">Word file</span></span></div>'
    +'<div class="docxbody" data-docx aria-busy="true"><p class="muted">Opening the Word file…</p></div></article>'
  const open=data.threads.filter(t=>t.status==='open')
  const markers=id=>open.filter(t=>t.anchor?.section===id).map(t=>'<button type="button" class="marker" style="'+tone(t.category)+'" data-focus-thread="'+E(tkey(t))+'" aria-label="Open thread '+E(tlabel(t))+'">'+E(tlabel(t))+'</button>').join('')
  const sup=v.supplied
  // A Style step made with the default layout shows the Word file's look (shared values); other steps keep the workspace look.
  const docStyle=data.step.type==='style'&&(v.catalog??[]).some(x=>x.id==='default'),sub=docStyle&&typeof v.fill?.subtitle==='string'&&v.fill.subtitle
  return '<article class="paper'+(docStyle?' docStyle" style="'+documentStyleVars():'')+'" aria-label="Full document"><div class="paperKicker"><span class="frag">'+E(docNo(doc.id))+' · '+E(doc.code||doc.id)+'</span> <span>'+E(languageName(doc.language))+' · v'+v.n+(ctx.n&&ctx.n!==data.versions.at(-1)?.n?' (earlier version)':'')+'</span></div>'
    +(sup?'<div class="noteBox info">'+(sup.held_outside?'Held outside TrialAgents CTIS':'Supplied file: '+E(sup.name))+(sup.sponsor_version?' · version '+E(sup.sponsor_version):'')+(sup.held_outside?'':'. The text below is read from the file, for checking.')+'</div>':'')
    +'<h2>'+inline(v.content.title||doc.name)+'</h2>'+(sub?'<p class="docSubtitle">'+inline(sub)+'</p>':'')
    +v.content.sections.map(s=>'<section class="para'+(ctx.section===s.id?' activePara':'')+'" data-section="'+E(s.id)+'" tabindex="0">'+(s.heading?'<h3>'+inline(s.heading)+'</h3>':'')
      +'<div class="paraline"><div class="prose">'+s.blocks.map(block).join('')+'</div>'+(markers(s.id)?'<span class="inlinetools">'+markers(s.id)+'</span>':'')+'</div></section>').join('')
    +'</article>'
}

// ---------- the Review list ----------
// One list in every step: checklist results, Source QC facts that need a look, findings and comments. One item is one
// thread: a checklist item and the finding raised with it share the key check-<id>, and replying to a checklist item or
// a fact opens its thread (flagged, so a reply never stops the document). Labels: Passed, Flagged, Input required,
// Comment; Not applicable and Checked in Source QC are outcomes under a quiet Other, never shown as Passed.
const kindLabel={source:'From a source',standard:'Standard wording',user:'Supplied by you',site:'Completed by the site',blank:'Left blank'}
const resultLabel={finding:'Needs your input',not_checked:'Not checked',fixed:'Fixed',passed:'Passed',source_qc:'Checked in Source QC',not_applicable:'Not applicable'}
const reviewLabel={required:'Input required',comment:'Comment',flagged:'Flagged',passed:'Passed',other:'Other'}
// A comment card says only how much it matters: Critical (needs an answer), Minor (can wait) or Team (a person's comment).
const commentLabel={required:'Critical',flagged:'Minor',comment:'Team'}
const reviewOrder=['required','comment','flagged','passed','other']
// A Source QC checkpoint, or a custom step whose sidebar shows facts (December 2026: the assistant chooses it).
const isQcStep=data=>data.step.type==='qc'||data.version?.view==='qc'
const checkKey=t=>t.key?.startsWith('check-')?t.key.slice(6):null
// A person's own comment is a Comment; an AI finding, or a thread on a checklist item or fact, goes by its severity.
const threadLabel=t=>t.kind==='comment'&&!checkKey(t)?'comment':t.severity==='flagged'?'flagged':'required'
function reviewItems(){
  const {data}=ctx,v=data.version,threads=ctx.history?data.threads:data.threads.filter(t=>t.status==='open')
  const items=threads.map(t=>({label:threadLabel(t),thread:t,check:checkKey(t)}))
  const held=new Set(items.map(x=>x.check).filter(Boolean))
  for(const x of v?.checklist??[]){
    if(held.has(x.id))continue
    items.push({label:['passed','fixed'].includes(x.result)?'passed':x.result==='finding'?'required':x.result==='not_checked'?'flagged':'other',check:x.id,item:x})
  }
  if(isQcStep(data))(v?.claims??[]).forEach((c,i)=>{
    if(!held.has('F'+i)&&(c.located===false||c.source?.checked===false))items.push({label:'flagged',check:'F'+i,fact:c,index:i})
  })
  return items
}
// The facts on screen: a Source QC checkpoint's own, or on the final version the run's Source QC facts while its tab
// shows the text preview (VIEW-6; read on demand, PERF-1).
const factsShown=()=>isQcStep(ctx.data)?ctx.data.version?.claims:ctx.preview&&ctx.sideTab==='qc'?ctx.facts?.claims:null
// Verified facts are a count with a filter, not one item each.
const verifiedFacts=v=>(v?.claims??[]).filter(c=>c.located!==false&&c.source?.checked!==false).length
function reviewList(card){
  const {data}=ctx,v=data.version,items=reviewItems(),count=l=>items.filter(x=>x.label===l).length
  const facts=isQcStep(data)?verifiedFacts(v):0
  const filter=ctx.reviewFilter??'all'
  const chip=(f,label,n,quiet)=>'<button type="button" data-review-filter="'+f+'" class="'+(filter===f?'on':'')+(quiet?' quiet':'')+'" aria-pressed="'+(filter===f)+'">'+label+(n!=null?' <span>'+n+'</span>':'')+'</button>'
  const chips='<div class="reviewfilters" role="group" aria-label="Show">'+chip('all','All',items.length)
    +[['required','Input required'],['flagged','Flagged'],['passed','Passed'],['comment','Comments']].filter(([l])=>count(l)).map(([l,t])=>chip(l,t,count(l))).join('')
    +(facts?chip('facts','Facts verified',facts):'')+(count('other')?chip('other','Other',count('other'),true):'')+'</div>'
  if(filter==='facts')return chips+sourcesPanel()
  const shown=items.filter(x=>filter==='all'||x.label===filter).sort((a,b)=>reviewOrder.indexOf(a.label)-reviewOrder.indexOf(b.label)||(a.thread?.number??1e6)-(b.thread?.number??1e6))
  return chips+(shown.length?shown.map(x=>x.thread?card(x.thread,x.label):checkCard(x)).join('')
    :'<p class="nothreads">'+(v?filter==='all'?'Nothing to review yet. Select any words in the document to comment on them.':'Nothing here.':'Comments open once the step has run.')+'</p>')
}
// The reply box shows only after the Reply icon is pressed (or while a reply is being typed), so the list stays short.
// Keys: a thread's number, or c:<id> for a checklist item or fact without a thread yet.
const replyOpen=key=>ctx.replying?.has(String(key))||!!ctx.drafts[key]?.trim()
// A thread's key: its deliverable and number. A version's comments come from every step of the document (VIEW-5), and each
// step numbers its own threads, so actions go to the thread's own deliverable.
const tkey=t=>(t.deliverable??ctx.code)+'#'+t.number
const byKey=key=>ctx.data.threads.find(t=>tkey(t)===key)
const splitKey=key=>{const i=String(key).lastIndexOf('#');return {deliverable:key.slice(0,i),number:+key.slice(i+1)}}
const tlabel=t=>'#'+t.number+(t.deliverable&&t.deliverable!==ctx.code?' '+t.deliverable.split('-')[1]:'')
const replyIcon=(key,label)=>'<button type="button" class="btn sm replybtn" data-reply="'+E(key)+'" aria-label="Reply to '+E(label)+'">'+icon('reply')+' Reply</button>'
// A checklist item or a fact without a thread yet: its result, and a reply box that opens its thread.
function checkCard(x){
  const canComment=!!ctx.data.role&&ctx.data.version?.n===ctx.data.versions.at(-1)?.n
  const key='c:'+x.check
  const sub=x.item?(x.item.result==='fixed'?'Passed · corrected':x.label==='other'||x.item.result==='not_checked'?resultLabel[x.item.result]:reviewLabel[x.label])
    :x.fact.located===false?'Flagged · not found in the text':'Flagged · passage not found in the source'
  const section=x.item?.section??x.fact?.section
  return '<article class="threadcard reviewitem r-'+x.label+'" data-check-item="'+E(x.check)+'"><div class="threadHead"><span class="personTile auto">'+icon('spark')+'</span><div><b>TrialAgents AI</b><div class="threadKind">'+icon(x.label==='passed'?'check':'flag')+E(sub)+'</div></div><span class="threadnum">'+E(x.item?x.check:'Fact')+'</span></div>'
    +(x.item?'<p>'+inline(x.item.text||'')+'</p>'+(x.item.note?'<p class="muted">'+inline(x.item.note)+'</p>':'')
      :'<p><button type="button" class="link" data-claim="'+x.index+'">'+E(x.fact.text)+'</button></p>')
    +(replyOpen(key)&&canComment?'<form class="replyform" data-check-reply="'+E(x.check)+'"><textarea name="text" rows="1" maxlength="4000" placeholder="Reply…" aria-label="Reply to '+E(x.check)+'">'+E(ctx.drafts[key]??'')+'</textarea><button class="sendbtn" aria-label="Send reply" title="Send reply (Enter)">'+icon('send')+'</button></form>':'')
    +'<div class="threadFoot">'+(section?'<button type="button" class="textbtn goto" data-goto-section="'+E(section)+'">'+icon('arrow')+' '+E(section)+'</button>':'<span></span>')
    +(canComment&&!replyOpen(key)?'<div class="threadacts">'+replyIcon(key,x.check)+'</div>':'')+'</div>'
    +'</article>'
}
function sourcesPanel(claims=ctx.data.version.claims){
  const count=k=>claims.filter(c=>c.kind===k).length
  const sources=new Map();for(const c of claims.filter(c=>c.kind==='source'))sources.set(c.source?.name||'Source',(sources.get(c.source?.name||'Source')??0)+1)
  const lost=claims.map((c,i)=>[c,i]).filter(([c])=>c.located===false)
  const sel=ctx.claim!=null?claims[ctx.claim]:null
  return '<div class="stepsummary"><span class="sumchip">'+plural(claims.length,'fact')+'</span>'+[...sources].map(([n,k])=>'<span class="sumchip k-source">'+k+' from '+E(n)+'</span>').join('')
    +(count('standard')?'<span class="sumchip k-standard">'+count('standard')+' standard wording</span>':'')+(count('user')?'<span class="sumchip k-user">'+count('user')+' supplied by you</span>':'')+'</div>'
    +(sel?'':'<p class="panelhint">Facts are underlined in the text. Point at one to see its source; click it to read the passage it comes from.</p>')
    +(lost.length?'<div class="notice">'+plural(lost.length,'fact')+' could not be found in the text:<ul class="lostfacts">'+lost.map(([c,i])=>'<li><button type="button" class="link" data-claim="'+i+'">'+E(c.text)+'</button></li>').join('')+'</ul></div>':'')
}
function factCard(c){
  const s=c.source,ctxText=s?.resource&&s.passage!=null?ctx.passages?.[s.resource+':'+s.passage]:null
  return '<div class="factcard"><div class="railLabel">'+icon('book')+' '+E(kindLabel[c.kind]??c.kind)+'</div><p class="claimtext">'+inline(c.text)+'</p>'
    +(s?'<strong>'+E([s.name,s.version&&'v'+s.version,s.locator].filter(Boolean).join(' · '))+'</strong>':'')
    +(ctxText?'<div class="passage">'+ctxText+'</div>':s?.quote?'<blockquote>'+E(s.quote)+'</blockquote>':'')
    +(s&&s.checked===false?'<p class="muted">The passage was not found in the stored source.</p>':'')
    +(c.supplied_by?'<small>'+E(c.supplied_by)+'</small>':'')
    +'<div class="factback"><button type="button" class="textbtn" data-claim-close>Back to all facts</button></div></div>'
}
// The passage around a fact: the one before and after, the quoted sentence highlighted.
async function loadPassage(c){
  const s=c.source;if(!s?.resource||s.passage==null||!ctx.data.can_see_resources)return
  const key=s.resource+':'+s.passage;ctx.passages??={};if(ctx.passages[key])return
  const r=await call('source.read',{project:ctx.project,input:{resource:s.resource,from:Math.max(1,s.passage-1),count:3}})
  const parts=r.passages.map(p=>{
    let t=E(p.text)
    if(p.passage!==s.passage)t=p.passage<s.passage?'…'+E(p.text.slice(-220)):E(p.text.slice(0,220))+'…'
    else if(s.quote){const q=E(s.quote),at=t.indexOf(q);if(at>=0)t=t.slice(0,at)+'<mark>'+q+'</mark>'+t.slice(at+q.length)}
    return '<p class="'+(p.passage===s.passage?'here':'around')+'">'+t+'</p>'
  })
  ctx.passages[key]=parts.join('')
}
function packagePanel(){
  const {data}=ctx,v=data.version,name=data.document.filename+'_v'+v.n+'.docx',fill=Object.entries(v.fill??{})
  return '<div class="filecard">'+icon('file')+'<div><b>'+E(name).replace(/_/g,'_<wbr>')+'</b><small>The Word file for the submission</small></div>'
    +(v.file_id?'<a class="btn sm primary" href="'+downloadUrl(ctx.project,ctx.code,v.n)+'">'+icon('download')+' Download</a>':'')+'</div>'
    +(fill.length?'<h4 class="panelh">Word fields</h4><dl class="filllist">'+fill.map(([k,x])=>'<dt>'+E(k)+'</dt><dd>'+(x===''||x==null?'<span class="muted">Empty</span>':E(typeof x==='string'?x:JSON.stringify(x)))+'</dd>').join('')+'</dl>':'')
}
// Facts underlined in the text (Source QC only): each claim's words, coloured by where they come from.
function markFacts(){
  const claims=factsShown();if(!claims?.length)return
  claims.forEach((c,i)=>{
    if(c.located===false||['site','blank'].includes(c.kind))return
    const sec=document.querySelector('#overlay .para[data-section="'+CSS.escape(c.section)+'"] .prose');if(!sec)return
    const r=findText(sec,c.text);if(!r)return
    wrapRange(r,()=>{const span=document.createElement('span');span.className='fact k-'+c.kind+(ctx.claim===i?' on':'');span.dataset.claim=i;return span})
  })
}
function wrapRange(r,make){
  const root=r.commonAncestorContainer.nodeType===3?r.commonAncestorContainer.parentNode:r.commonAncestorContainer
  const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),parts=[]
  for(let n=walk.nextNode();n;n=walk.nextNode())if(r.intersectsNode(n)){
    const a=n===r.startContainer?r.startOffset:0,b=n===r.endContainer?r.endOffset:n.data.length
    if(b>a&&!n.parentElement.closest('.fact'))parts.push([n,a,b])
  }
  for(const [n,a,b] of parts){
    let mid=a>0?n.splitText(a):n
    if(b-a<mid.data.length)mid.splitText(b-a)
    const span=make();mid.parentNode.insertBefore(span,mid);span.append(mid)
  }
}
function showFactTip(el){
  const c=factsShown()?.[+el.dataset.claim],tip=$('#facttip');if(!c||!tip)return
  const s=c.source
  tip.innerHTML='<b>'+E(kindLabel[c.kind]??c.kind)+'</b>'+(s?'<span>'+E([s.name,s.locator].filter(Boolean).join(' · '))+'</span>':'')+(s?.quote?'<q>'+E(s.quote)+'</q>':'')
  const r=el.getBoundingClientRect(),box=$('#dialog-content').getBoundingClientRect()
  tip.style.left=Math.max(8,Math.min(r.left-box.left,box.width-340))+'px';tip.style.top=(r.bottom-box.top+6)+'px';tip.hidden=false
}

function sidebar(){
  const {data}=ctx,canComment=!!data.role,v=data.version,open=data.threads.filter(t=>t.status==='open')
  const canEdit=data.role==='owner'||data.role==='editor',latest=v&&v.n===data.versions.at(-1)?.n
  const who=window.ctisHost?.name??'Claude or ChatGPT'
  // Edit, Save and Cancel: the same small buttons, right-aligned, wherever a comment or reply is edited.
  const editor=(kind,id,text)=>'<form class="editform" data-edit-form="'+kind+'" data-id="'+E(id)+'"><textarea name="text" required maxlength="4000" rows="3">'+E(text)+'</textarea><div class="editbtns"><button type="button" class="btn sm" data-cancel-edit>Cancel</button><button class="btn primary sm">'+icon('check')+' Save</button></div></form>'
  const editing=(kind,id)=>ctx.editing?.kind===kind&&String(ctx.editing.id)===String(id)
  const editBtn=(kind,id)=>'<div class="editbtns"><button type="button" class="btn sm editlink" data-edit="'+kind+'" data-id="'+E(id)+'" aria-label="Edit">'+icon('pencil')+' Edit</button></div>'
  const card=(t,label=threadLabel(t))=>{
    const cat=t.category,ai=t.kind==='finding',who=ai?'TrialAgents AI'+(t.source&&t.source!=='web'?' · '+t.source:''):t.actor_name
    const isOpen=t.status==='open',check=checkKey(t)
    const tip=label==='flagged'?'Can be completed later: it does not stop the document':label==='required'?'Needs an answer before the document moves on':'A person\'s comment: it needs an answer before the document moves on'
    return '<article class="threadcard r-'+label+' '+(ai?'finding':'usercomment')+(ctx.focus===tkey(t)?' selected':'')+(t.pending?' pending':'')+'" style="'+tone(cat)+'" data-thread="'+E(tkey(t))+'"><div class="threadHead"><span class="personTile'+(ai?' auto':'')+'">'+(ai?icon('spark'):E(initials(t.actor_name)))+'</span><div><b>'+E(who)+'</b><div class="threadKind">'
      +(t.status==='resolved'?'Resolved · ':'')+'<span class="sev '+label+'" title="'+tip+'">'+commentLabel[label]+'</span>'+(check?' · '+E(check.startsWith('F')?'Fact':check):'')+'</div></div><button type="button" class="threadnum" data-focus-thread="'+E(tkey(t))+'" title="Go to the text">'+E(tlabel(t))+'</button></div>'
      +(t.anchor_state==='detached'?'<p class="anchortag detached">'+icon('info')+' Detached: its section is no longer in this version</p>':t.anchor_state==='earlier_wording'?'<p class="anchortag">'+icon('info')+' Earlier wording: the text it quotes has changed</p>':'')
      +(t.anchor?.quote?'<button class="anchorQuote" data-focus-thread="'+E(tkey(t))+'">'+E(t.anchor.quote)+'</button>':'')
      +(editing('comment',tkey(t))?editor('comment',tkey(t),t.text):'<p>'+inline(t.text)+(t.edited_at?' <small class="edited">(edited)</small>':'')+'</p>'+(t.mine&&isOpen&&!t.pending?editBtn('comment',tkey(t)):''))
      +(t.assumed?'<p class="assumed"><b>Assumed:</b> '+inline(t.assumed)+'</p>':'')
      +(t.addressed_in&&isOpen?'<p class="addressed"><span class="tag good">'+icon('check')+' Addressed in v'+t.addressed_in+'</span> Resolve it if the new version answers it.</p>':'')
      +t.replies.map(r=>'<div class="reply'+(r.pending?' pending':'')+'"><b>'+E(r.by)+(r.source&&r.source!=='web'&&!/workspace$/.test(r.source)?' · '+E(r.source):'')+'</b>'
        +(editing('reply',tkey(t)+':'+r.id)?editor('reply',tkey(t)+':'+r.id,r.text):'<p>'+inline(r.text)+(r.edited_at?' <small class="edited">(edited)</small>':'')+'</p>'+(r.mine&&isOpen&&!r.pending?editBtn('reply',tkey(t)+':'+r.id):''))+'</div>').join('')
      +(canComment&&isOpen&&!t.pending&&replyOpen(tkey(t))?'<form class="replyform" data-reply-form="'+E(tkey(t))+'"><textarea name="text" rows="1" maxlength="4000" placeholder="Write a reply…" aria-label="Reply to '+E(tlabel(t))+'">'+E(ctx.drafts[tkey(t)]??'')+'</textarea><button class="sendbtn" aria-label="Send reply" title="Send reply (Enter)">'+icon('send')+'</button></form>':'')
      +'<div class="threadFoot"><span>v'+t.version_n+(t.pending?' · saving…':'')+'</span>'+(canComment&&!t.pending?'<div class="threadacts">'+(isOpen
        ?(replyOpen(tkey(t))?'':replyIcon(tkey(t),tlabel(t)))+'<button type="button" class="btn sm resolvebtn" data-resolve="'+E(tkey(t))+'" title="Ignore it: the assistant does not ask again, keeps the default wording and leaves any missing detail blank">'+icon('check')+' Resolve</button>'
        :'<button type="button" class="btn sm" data-reopen="'+E(tkey(t))+'">'+icon('redo')+' Reopen</button>')+'</div>':'')+'</div></article>'
  }
  // What to do with the comments, in one line, above them.
  const replied=open.filter(t=>t.kind==='comment'||t.replies.length).length
  const guide=!v||!open.length||!latest?'':'<div class="reviewGuide"><strong>'+plural(open.length,'open comment')+(replied?' · '+replied+' answered':'')+'</strong><span>'
    +(canEdit?(host==='browser'?'Reply to each comment or resolve it, then click <b>Revise</b> and ask Claude or ChatGPT to continue the plan.':'Reply to each comment or resolve it, then click <b>Revise</b>: '+E(who)+' writes version '+((v.run??v.n)+1)+' and continues the plan.')
      :'Reply to each comment. An editor asks for the next version.')+'</span></div>'
  // One Review list in every step; Style adds its Word package above it, Source QC the fact being looked at.
  const head='<div class="railTop"><h3>Review</h3>'+(canComment&&v?'<button type="button" class="btn sm" data-new-thread title="Comment on the whole document">'+icon('message')+' Comment</button>':'')+'</div>'
  const shownFacts=factsShown(),sel=shownFacts&&ctx.claim!=null?shownFacts[ctx.claim]:null
  if(docMode())return docSidebar(card,guide,sel)
  return head
    +(v&&data.step.type==='style'?packagePanel():'')
    +(sel?factCard(sel):'')
    +guide
    +(ctx.compose?composer():'')
    +reviewList(card)
    +(data.threads.some(t=>t.status==='resolved')?'<button type="button" class="textbtn mt" data-history>'+(ctx.history?'Show open items':'Show resolved items')+'</button>':'')
}
const composer=()=>'<form class="railform" id="threadform"><label class="field" for="thread-text">'+(ctx.compose?.quote?'Comment on the selected text':'Comment on the whole document')+'</label>'+(ctx.compose?.quote?'<q class="selectedquote">'+E(ctx.compose.quote)+'</q>':'')
  +'<textarea id="thread-text" name="text" required maxlength="4000" rows="3" placeholder="What should change?"></textarea><div class="editbtns"><button type="button" class="btn sm" data-cancel-compose>Cancel</button><button class="btn primary sm">'+icon('send')+' Comment</button></div><output></output></form>'

// ---------- the final version: Comments, Checklist and Source QC (VIEW-5) ----------
// The final version lists the comments of every step of its run; the Checklist and Source QC tabs show that run's
// checklist and facts. Only the Comments tab asks for action (COM-4): an unmet checklist item links to its comment.
const docMode=()=>ctx.data.threads_scope==='document'
const stepOrder=t=>Math.max(0,(ctx.data.run_steps??[]).findIndex(x=>x.deliverable===t.deliverable))
// The filters follow the labels on the cards: Critical, Minor and Team.
const commentFilters=[['open','Open',t=>t.status==='open'],['critical','Critical',t=>t.status==='open'&&threadLabel(t)==='required'],
  ['minor','Minor',t=>t.status==='open'&&threadLabel(t)==='flagged'],['team','Team',t=>t.status==='open'&&threadLabel(t)==='comment'],
  ['resolved','Resolved',t=>t.status==='resolved']]
function docSidebar(card,guide,sel){
  const d=ctx.data,tab=ctx.sideTab??'comments',cl=d.checklists?.[0],qc=(d.run_steps??[]).find(x=>(x.type==='qc'||x.view==='qc')&&x.n)
  const open=d.threads.filter(t=>t.status==='open').length
  const tabs=[['comments','Comments',open],...(cl?[['checklist','Checklist',null]]:[]),...(qc?[['qc','Source QC',null]]:[])]
  const head='<div class="sidetabs" role="tablist" aria-label="Review">'+tabs.map(([id,label,n])=>'<button type="button" role="tab" data-side-tab="'+id+'" aria-selected="'+(tab===id)+'" class="'+(tab===id?'on':'')+'">'+label+(n?' <span>'+n+'</span>':'')+'</button>').join('')+'</div>'
  // December 2026: the tabs and the filters stay in place (.sidehead, sticky); only the items below them scroll.
  const fixed=(...parts)=>'<div class="sidehead">'+parts.join('')+'</div>'
  if(tab==='checklist'&&cl){
    const one=d.checklists.length===1
    return fixed(head,one?checklistSummary(cl):'')+d.checklists.map(x=>(one?'':checklistSummary(x))+checklistTab(x)).join('')
  }
  if(tab==='qc'&&qc){const [chips,body]=qcTab(sel);return fixed(head,chips)+body}
  const canComment=!!d.role&&!!d.version
  const filter=ctx.commentFilter??'open',test=commentFilters.find(f=>f[0]===filter)?.[2]??commentFilters[0][2]
  const chips='<div class="reviewfilters commentfilters" role="group" aria-label="Show">'+commentFilters.map(([f,label,fn])=>{const n=d.threads.filter(fn).length
    return (n||f===filter||f==='open')?'<button type="button" data-comment-filter="'+f+'" class="'+(filter===f?'on':'')+(f==='resolved'?' quiet':'')+'" aria-pressed="'+(filter===f)+'">'+label+' <span>'+n+'</span></button>':''}).join('')+'</div>'
  // Detached comments first (their section is gone), then by step and number.
  const shown=d.threads.filter(test).sort((a,b)=>(b.anchor_state==='detached')-(a.anchor_state==='detached')||stepOrder(a)-stepOrder(b)||a.number-b.number)
  return fixed(head,'<div class="railTop"><h3>Comments</h3>'+(canComment?'<button type="button" class="btn sm" data-new-thread title="Comment on the whole document">'+icon('message')+' Comment</button>':'')+'</div>',chips)
    +guide+(ctx.compose?composer():'')
    +(shown.length?shown.map(t=>card(t)).join(''):'<p class="nothreads">'+(filter==='open'?'No open comments. Select any words in the document to comment on them.':'Nothing here.')+'</p>')
}
// A checklist's counts (Input required 1, Passed 3, …): fixed above the list with the tabs.
function checklistSummary(cl){
  const label=x=>['passed','fixed'].includes(x.result)?'passed':x.result==='finding'?'required':x.result==='not_checked'?'flagged':'other'
  const count=l=>cl.items.filter(x=>label(x)===l).length
  return '<div class="stepsummary">'+['required','flagged','passed','other'].filter(count).map(l=>'<span class="sumchip r-'+l+'">'+(l==='other'?'Other':reviewLabel[l])+' '+count(l)+'</span>').join('')+'</div>'
}
function checklistTab(cl){
  const label=x=>['passed','fixed'].includes(x.result)?'passed':x.result==='finding'?'required':x.result==='not_checked'?'flagged':'other'
  const thread=id=>ctx.data.threads.find(t=>t.deliverable===cl.deliverable&&checkKey(t)===id)
  const count=l=>cl.items.filter(x=>label(x)===l).length
  const order=['required','flagged','passed','other']
  const items=[...cl.items].sort((a,b)=>order.indexOf(label(a))-order.indexOf(label(b)))
  return '<p class="panelhint">'+E(cl.name??'Checklist')+' of this version. Answer an item in the Comments tab.</p><ul class="checklisttab">'
    +items.map(x=>{const l=label(x),t=thread(x.id)
      return '<li class="checkrow r-'+l+'" data-check-row="'+E(x.id)+'"><div><span class="sev '+l+'">'+E(x.result==='fixed'?'Passed · corrected':l==='other'||x.result==='not_checked'?resultLabel[x.result]??x.result:reviewLabel[l])+'</span> <b>'+E(x.id)+'</b></div>'
        +'<p>'+inline(x.text||'')+'</p>'+(x.note?'<p class="muted">'+inline(x.note)+'</p>':'')
        +'<div class="threadFoot">'+(x.section?'<button type="button" class="textbtn goto" data-goto-section="'+E(x.section)+'">'+icon('arrow')+' '+E(x.section)+'</button>':'<span></span>')
        +(t?'<button type="button" class="link" data-focus-thread="'+E(tkey(t))+'">Comment '+E(tlabel(t))+(t.status==='resolved'?' (resolved)':'')+'</button>':'')+'</div></li>'}).join('')+'</ul>'
}
const factStatus=c=>c.located===false?'Not found in the text':c.source?.checked===false?'Passage not found in the source':c.kind==='source'?'Verified in the source':kindLabel[c.kind]??c.kind
function qcTab(sel){
  if(!ctx.facts)return ['','<p class="nothreads">Loading the facts…</p>']
  const claims=ctx.facts.claims,filter=ctx.factFilter??'all'
  const kinds=[['all','All',()=>true],['source','From a source',c=>c.kind==='source'],['standard','Standard wording',c=>c.kind==='standard'],['user','Supplied by you',c=>c.kind==='user'],['check','Needs a look',c=>c.located===false||c.source?.checked===false]]
  const chips='<div class="reviewfilters" role="group" aria-label="Show">'+kinds.map(([f,label,fn])=>{const n=claims.filter(fn).length;return n||f==='all'?'<button type="button" data-fact-filter="'+f+'" class="'+(filter===f?'on':'')+'" aria-pressed="'+(filter===f)+'">'+label+' <span>'+n+'</span></button>':''}).join('')+'</div>'
  const fn=kinds.find(k=>k[0]===filter)?.[2]??(()=>true)
  // December 2026: no source counts and no preview note above the facts; the Comments tab goes back to the Word file.
  return [chips,(sel?factCard(sel):'')
    +'<ul class="factlist">'+claims.map((c,i)=>[c,i]).filter(([c])=>fn(c)).map(([c,i])=>{const s=c.source
      return '<li class="factrow k-'+E(c.kind)+(ctx.claim===i?' on':'')+'"><button type="button" class="link" data-claim="'+i+'">'+E(c.text)+'</button>'
        +'<small>'+E([kindLabel[c.kind]??c.kind,s&&[s.name,s.locator].filter(Boolean).join(' · ')].filter(Boolean).join(' · '))+'</small>'
        +(s?.quote?'<q>'+E(s.quote)+'</q>':'')+(c.kind==='source'||c.located===false?'<span class="factstatus'+(c.located===false||s?.checked===false?' warn':'')+'">'+E(factStatus(c))+'</span>':'')+'</li>'}).join('')+'</ul>']
}
async function openFacts(){
  const c=ctx,qc=(c.data.run_steps??[]).find(x=>(x.type==='qc'||x.view==='qc')&&x.n);if(!qc)return
  const of=c.code+'#'+c.data.version?.n
  if(c.facts?.of!==of){c.facts=null;redrawSidebar()
    const r=await call('version.facts',{project:c.project,input:{deliverable:qc.deliverable,n:qc.n}})
    if(ctx!==c)return
    c.facts={...r,of}}
  // VIEW-6: the main area shows the text preview of the same version, where the facts are underlined.
  c.preview=true;c.claim=null;draw()
}

// VER-1: the user sees v1, v2, …, the run; a checkpoint of a step before the last is v1·draft, v1·checklist.
const checkpointNames={draft:'draft',checklist:'checklist',qc:'source-qc',style:'style',team:'team-review',guide:'guidelines',custom:'step'}
function versionLabel(){
  const {data}=ctx,v=data.version,run=v?.run??v?.n
  return data.final.step===data.step.id||supplyStep()?'v'+run:'v'+run+'·'+(checkpointNames[data.step.type]??data.step.id.toLowerCase())
}
// The top bar holds the reading tools (version picker, Changes since vN, Download, History, Invite). Continue, Cancel
// revision, Revise and Approve stay in the bottom bar, after the comments, next to what the version is.
// The approved version shown: Download is then the main action, in the bottom bar.
function approvedShown(){const {data}=ctx,f=data.final,v=data.version;return !!v&&f.step===data.step.id&&f.status==='approved'&&(f.version===v.n||f.run===(v.run??v.n))}
const downloadLink=cls=>'<a class="'+cls+'" href="'+downloadUrl(ctx.project,ctx.code,ctx.data.version.n)+'" title="Download this version'+(ctx.data.approve?.placeholders||!(ctx.data.final.approved||ctx.data.final.status==='approved')?' (its file name says DRAFT until it is approved and has no placeholders)':'')+'">'+icon('download')+' Download</a>'
// December 2026: once approved, the final document downloads at once (the approved file, without DRAFT in its name). The
// link goes the way every download link goes: the browser fetches it; inside Claude and ChatGPT the host saves it.
function downloadApproved(n){
  if(!ctx?.data?.version?.file_id)return
  const a=document.createElement('a');a.href=downloadUrl(ctx.project,ctx.code,n);a.download='';a.hidden=true;a.dataset.autoDownload=''
  document.body.appendChild(a);a.click();a.remove()
}
function reviewActions(){
  const {data}=ctx,role=data.role,canEdit=role==='owner'||role==='editor',v=data.version,f=data.final
  const latest=v&&v.n===data.versions.at(-1)?.n,isLast=f.step===data.step.id,run=v?.run??v?.n
  const busy=['running','revision_running','paused','failed'].includes(f.status)
  const btns=[]
  // REV-11: a requested or running revision can be cancelled; the previous version stays current.
  if(canEdit&&isLast&&(data.revision||(busy&&f.version)))btns.push('<button type="button" class="btn" data-cancel-revision title="Cancel the revision: v'+(f.run??run)+' stays the current version and anything the revision made stays in History">'+icon('close')+' Cancel revision</button>')
  // Approval is the owner's click on the final version; open comments do not prevent it (RUN-2, REV-1).
  const approvable=role==='owner'&&latest&&isLast&&!busy&&!(f.status==='approved'&&f.version===v.n)
  // Revise ("Revise and continue" before December 2026) asks for a new run of the whole document from the final version (VER-1): its comments and
  // replies go with it. The request is kept on the server, so "Revision requested" holds in any view. REV-2: it is
  // enabled when something is new since the last request, and says how many assistant comments are unanswered.
  if(canEdit&&v&&latest&&isLast&&!supplyStep()&&!busy){
    const who=host==='browser'?'Claude or ChatGPT':window.ctisHost?.name??'the assistant',rv=data.revise,off=!!rv&&!rv.enabled
    btns.push(data.revision?.n===v.n
      ?'<span class="tag good" title="'+E(who)+' revises this first when it next runs the plan">'+icon('check')+' Revision requested</span>'
      :'<button type="button" class="btn'+(approvable||approvedShown()?'':' primary')+'" data-revise'+(off||ctx.revising?' disabled':'')+' title="'+(off?'Nothing new since the last request: answer a comment, add one, or record a newer source first.':'Ask '+E(who)+' for version '+(run+1)+' from your comments, replies and any changed sources, then continue the plan')+'">'+icon('send')+' Revise'
        +(rv?.unanswered?' <small class="btncount" title="Assistant comments without an answer">'+rv.unanswered+' unanswered</small>':'')+'</button>')
  }
  if(approvable)btns.push('<button type="button" class="btn primary" data-approve="'+v.n+'" title="Approve v'+run+' as the final document'+(f.blocking?' ('+plural(f.blocking,'blocking comment')+' still open)':'')+'">'+icon('check')+' Approve v'+run+'</button>')
  if(isLast&&(f.status==='approved'||f.approved))btns.unshift('<span class="tag good">Approved v'+(f.run??f.version)+'</span>')
  if(approvedShown()&&v.file_id)btns.push(downloadLink('btn primary'))
  // An earlier version, opened from the version list: it can be restored as a new version (VER-2).
  if(canEdit&&v&&!latest&&isLast&&!busy&&!supplyStep()&&!data.document.supplied)btns.push('<button type="button" class="btn primary" data-restore="'+v.n+'" title="Make a new version from v'+run+'">'+icon('clock')+' Restore v'+run+'</button>')
  // Paused and Failed say where the run stopped; the user asks the assistant to resume (there is no Continue button).
  const asker=host==='browser'?'Claude or ChatGPT':window.ctisHost?.name??'the assistant'
  const stopTip=['paused','failed'].includes(f.status)?'Stopped at '+(f.running?(nav.state?.plan?.steps?.find(s=>s.id===f.running.step)?.name??f.running.step)+' of v'+f.running.run:'its last step')+(f.status==='failed'?(f.reason?': '+f.reason:'')+' (refused three times)':', with nothing new for 10 minutes')+'. Ask '+asker+' to resume: it picks the run up there.':''
  // December 2026: steps done by a person on the final version. Marked done here; the plan shows them To do until then.
  if(isLast&&latest&&!busy)for(const ps of data.person_steps??[]){
    const tip=ps.done?'Done by '+(ps.done.by||'a person')+' on '+fmtDate(ps.done.at)+(ps.done.note?': '+ps.done.note:'')+(ps.can_mark?'. Click to mark it not done.':''):(ps.instruction||ps.name+' is done by a person on this version.')
    if(ps.done)btns.unshift(ps.can_mark?'<button type="button" class="btn sm persondone" data-signoff="'+E(ps.step)+'" data-signoff-done="0" title="'+E(tip)+'">'+icon('check')+' '+E(ps.name)+' done</button>':'<span class="tag good" title="'+E(tip)+'">'+icon('check')+' '+E(ps.name)+' done</span>')
    else if(ps.can_mark)btns.unshift('<button type="button" class="btn" data-signoff="'+E(ps.step)+'" data-signoff-done="1" title="'+E(tip)+'">'+icon('check')+' Mark '+E(ps.name)+' done</button>')
    else btns.unshift('<span class="tag" title="'+E(tip)+'">'+E(ps.name)+': to do</span>')
  }
  if(busy&&isLast)btns.unshift('<span class="tag'+(f.status==='paused'?' pausedtag':'')+(stopTip?' tipcell':'')+'"'+(stopTip?' tabindex="0" data-tip="'+E(stopTip)+'" aria-label="'+E(stopTip)+'"':'')+'>'+E({running:'Running',revision_running:'Revision running',paused:'Paused',failed:'Failed'}[f.status])+(f.running?': v'+f.running.run:'')+'</span>')
  return btns.join('')
}
function bottom(){
  const {data}=ctx,f=data.final,isLast=f.step===data.step.id
  // Flagged items never block approval; they are named so nobody approves without knowing they are there.
  const carried=isLast&&data.flagged?.document?'<span class="flagnote">'+icon('flag')+plural(data.flagged.document,'flagged item')+' carried into the final document</span>':''
  return '<div class="readerBottom"><span>'+E(supplyStep()?'Supplied file':isLast?stepOutput[data.step.type]??'':'Checkpoint '+versionLabel()+' · read-only')+'</span>'+carried+'<div class="actions" id="reader-actions">'+reviewActions()+'</div></div>'
}
// The versions of this deliverable, newest first: v2, v1 on the final version; v2·draft, … on a checkpoint.
// December 2026: Versions opens a panel that slides in over the document (as History did): every version, newest first,
// with when it was made and by whom, whether it was approved (by whom and when), Open, and Restore for an earlier one.
// A checkpoint of a step before the last keeps the version list (its own versions) in a select.
function versionPicker(){
  const {data}=ctx,vs=data.versions;if(!data.version)return ''
  if(data.final.step===data.step.id||supplyStep())return '<button type="button" class="btn sm" data-versions title="Every version of this document, approved or not, with dates; open or restore one">'+icon('clock')+' Versions</button>'
  if(vs.length<2)return ''
  const label=x=>'v'+(x.run??x.n)+'·'+(checkpointNames[data.step.type]??data.step.id.toLowerCase())+(x.n===vs.at(-1).n?' (latest)':'')
  return '<select class="versionpick" data-version-pick aria-label="Version" title="Open another version">'+[...vs].reverse().map(x=>'<option value="'+x.n+'"'+(x.n===data.version.n?' selected':'')+'>'+E(label(x))+'</option>').join('')+'</select>'
}
async function versionsDrawer(){
  const {data}=ctx,role=data.role,doc=data.document.id
  const head='<div class="line"><h2>Versions</h2><button type="button" data-close-drawer aria-label="Close">✕</button></div><p class="drawersub">'+E(data.document.name)+' <span class="titlecode">'+E(docNo(doc))+'</span></p>'
  drawer('<div class="drawerbody">'+head+'<p class="muted">Loading…</p></div>')
  const h=await call('document.history',{project:ctx.project,input:{document:doc}})
  if(!ctx||ctx.data.document.id!==doc)return
  const canRestore=role==='owner'||role==='editor',shown=ctx.data.version?.run
  const runs=h.runs.filter(r=>r.final)
  const who=x=>E(x.by||'')+(x.source&&x.source!=='web'?' · '+E(x.source):'')
  drawer('<div class="drawerbody">'+head
    +'<p class="note">Every version of this document, newest first. Open one to read it; restore an earlier one to make it the new current version.</p>'
    +(runs.length?'<ul class="versionlist versionsdrawer">'+runs.map(r=>{const f=r.final,cur=r.version===h.current
      const tags=[cur?'<span class="vbadge current">Current</span>':'',r.approved?'<span class="vbadge approved">Approved</span>':'<span class="vbadge notapproved">Not approved</span>',
        r.supplied?'<span class="vbadge">Supplied file</span>':'',r.replaced_by_supplied?'<span class="vbadge">Replaced by the sponsor\'s file</span>':'',r.cancelled?'<span class="vbadge">Cancelled</span>':''].join('')
      const restore=canRestore&&!cur&&!h.running&&!r.replaced_by_supplied&&!r.cancelled&&!data.document.supplied
      return '<li class="versionrow'+(r.run===shown?' on':'')+'"><div class="vhead"><strong>'+E(r.version)+'</strong>'+tags+'</div>'
        +'<dl class="vmeta"><dt>Made</dt><dd>'+fmtTime(f.at)+(f.by?' · '+who(f):'')+(f.restored_from?' · restored from an earlier version':'')+'</dd>'
        +(r.approved?'<dt>Approved</dt><dd>'+fmtTime(r.approved.at)+(r.approved.by?' · '+E(r.approved.by):'')+'</dd>':'')+'</dl>'
        +'<div class="rowbtns"><button type="button" class="btn sm" data-goto="'+E(f.deliverable)+'" data-goto-n="'+f.n+'"'+(r.run===shown?' disabled':'')+'>'+(r.run===shown?'Shown':'Open')+'</button>'
        +(restore?'<button type="button" class="btn sm" data-restore="'+f.n+'" data-restore-deliverable="'+E(f.deliverable)+'" title="Make a new version from '+E(r.version)+'">'+icon('clock')+' Restore</button>':'')+'</div></li>'}).join('')+'</ul>'
      :'<p class="muted">No finished version yet.</p>')
    +(h.running?'<p class="note">'+E(h.running)+' is being made now. Restore is available once it is ready.</p>':'')+'</div>')
}
const resourcesLabel=res=>res?plural(res.filter(r=>r.category==='source').length,'source')+' · '+plural(res.filter(r=>r.category==='template').length,'template'):'Sources and templates'
function draw(){
  const {data}=ctx,v=data.version,doc=data.document,s=data.status
  const label=resourcesLabel(data.resources)
  modal('<div class="modalhead"><div><h2 id="overlaytitle">'+E(doc.name)+' <span class="titlecode" title="Deliverable code. Quote it to the assistant.">'+E(ctx.code)+'</span></h2></div><button type="button" class="iconbtn" data-close-reader aria-label="Close window">'+icon('close')+'</button></div>'
    +'<div class="modalbody"><div class="readerToolbar"><div class="readertitle"><span class="state '+statusClass[s.status]+'">'+statusLabel[s.status]+'</span> <span>'+E(data.step.name)+' · '+E(languageName(doc.language))+(v?' · '+versionLabel():'')+'</span>'
    +(data.can_see_resources?'<span class="sepdot">·</span><button type="button" class="reflink" data-doc-sources title="Sources and templates for this document">'+label+'</button>':'')+'</div>'
    +'<div class="actions">'+versionPicker()
    +(v?.file_id&&!approvedShown()?downloadLink('btn sm'):'')
    +(data.role==='owner'?'<button type="button" class="btn sm" data-invite title="Share this deliverable, its document or the project">'+icon('team')+' Invite</button>':'')+'</div></div>'
    +'<div class="reviewLayout"><div class="readingSurface">'+paper()+'</div><aside id="review-sidebar" class="reviewSidebar" aria-label="Review">'+sidebar()+'</aside></div>'
    +'<button type="button" class="selectionAction" id="selection-toolbar" hidden aria-label="Comment on the selected text">'+icon('message')+' Comment</button><div class="facttip" id="facttip" hidden role="tooltip"></div>'
    +'<div id="reader-bottom">'+bottom()+'</div></div>',{drawer:true,onClose:()=>{const done=ctx?.onClose;ctx=null;done?.()}})
  mark('document_ms')
  markFacts()
  highlightQuotes()
  mark('sidebar_ms')
  if(ctx.compose)$('#thread-text')?.focus()
  ctx.rendering=renderDocx()
}
// VIEW-1..3: the Word file in the browser. Content, order and styles come from the file; pages are approximate (VIEW-2).
// Each section starts at its bookmark (_ctis_S01, written by word.mjs: VER-4), so comments find their section here as in
// the text preview. [[...]] placeholders are highlighted. A rendered file is kept per version: drawing again reuses it.
const rendered=new Map()
async function renderDocx(){
  const c=ctx,v=c?.data?.version,box=$('#overlay [data-docx]');if(!box||!v?.file)return
  const key=bodyKey(c,v.n)
  let node=rendered.get(key)
  if(!node){
    node=document.createElement('div');node.className='docxrender'
    try{
      const bytes=Uint8Array.from(atob(v.file.content_base64),ch=>ch.charCodeAt(0))
      await renderAsync(bytes,node,node,{className:'docx',inWrapper:true,breakPages:true,ignoreFonts:true,useBase64URL:true,renderHeaders:true,renderFooters:true,renderComments:false,renderChanges:false,experimental:true})
      markPlaceholders(node)
      rendered.set(key,node);if(rendered.size>6)rendered.delete(rendered.keys().next().value)
    }catch(e){
      if(ctx===c&&box.isConnected){box.removeAttribute('aria-busy');box.innerHTML='<div class="noteBox warning">'+icon('info')+' The Word file could not be shown here ('+E(e.message||'unreadable')+'). Download it to read it.</div>'}
      return
    }
  }
  if(ctx!==c||!box.isConnected)return
  box.replaceChildren(node);box.removeAttribute('aria-busy')
  const pages=node.querySelectorAll('section.docx').length,count=$('#overlay [data-pagecount]')
  if(count&&pages)count.textContent='about '+plural(pages,'page')
  refreshMarkers()
  mark('docx_ms')
}
// The section a bookmark starts: every _ctis_ bookmark of the rendered file, in document order.
const bookmarks=root=>[...root.querySelectorAll('span[id^="_ctis_"]')]
const sectionOfBookmark=el=>el.id.slice(6)
// The rendered section of an id, as a Range from its bookmark to the next one (or the end of the file).
function sectionRange(id){
  const root=$('#overlay [data-docx] .docxrender');if(!root)return null
  const marks=bookmarks(root),at=marks.findIndex(b=>sectionOfBookmark(b)===id);if(at<0)return null
  const r=document.createRange();r.setStartBefore(marks[at])
  if(marks[at+1])r.setEndBefore(marks[at+1]);else r.setEndAfter(root.lastChild??root)
  return r
}
// The section a node of the rendered file belongs to: the last bookmark before it.
function sectionAt(node){
  const root=node?.parentElement?.closest?.('.docxrender')??(node?.closest?.('.docxrender'));if(!root)return null
  let id=null
  for(const b of bookmarks(root)){if(b===node||b.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING)id=sectionOfBookmark(b);else break}
  return id
}
// VIEW-3: placeholders in the rendered file, highlighted as in the text preview. word.mjs writes [[...]] as "[...]" with a
// highlight; a literal [[...]] left in the text is marked too (across runs of text).
function markPlaceholders(root){
  for(const span of root.querySelectorAll('span[style*="background-color"]'))
    if(/^\[[^\]]+\]$/.test(span.textContent.trim()))span.classList.add('missingInfo')
  const chars=[],walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('style')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT})
  for(let n=walk.nextNode();n;n=walk.nextNode())for(let k=0;k<n.data.length;k++)chars.push({n,k,ch:n.data[k]})
  const hay=chars.map(x=>x.ch).join(''),ranges=[]
  for(const m of hay.matchAll(/\[\[[^\]]{0,400}\]\]/g)){
    const a=chars[m.index],b=chars[m.index+m[0].length-1],r=document.createRange()
    r.setStart(a.n,a.k);r.setEnd(b.n,b.k+1);ranges.push(r)
  }
  for(const r of ranges.reverse())wrapRange(r,()=>{const el=document.createElement('mark');el.className='missingInfo';return el})
}
// Only the review panel and the buttons below change (a comment, a reply, a resolve): the document is not redrawn,
// so its scroll position and any selection stay as they are.
function redrawSidebar(){
  const side=$('#review-sidebar');if(!side)return draw()
  const scroll=side.scrollTop,focused=document.activeElement?.closest?.('[data-reply-form]')?.dataset.replyForm
  side.innerHTML=sidebar();side.scrollTop=scroll
  const bar=$('#reader-bottom');if(bar)bar.innerHTML=bottom()
  if(ctx.compose)$('#thread-text')?.focus()
  else if(focused)side.querySelector('[data-reply-form="'+focused+'"] textarea')?.focus()
  refreshMarkers()
}
// Comment numbers next to each section and the commented words, after threads change.
function refreshMarkers(){
  const open=ctx.data.threads.filter(t=>t.status==='open')
  const html=id=>open.filter(t=>t.anchor?.section===id).map(t=>'<button type="button" class="marker" style="'+tone(t.category)+'" data-focus-thread="'+E(tkey(t))+'" aria-label="Open comment '+E(tlabel(t))+'">'+E(tlabel(t))+'</button>').join('')
  // In the rendered Word file the numbers stand at the start of each section, after its bookmark.
  const docx=$('#overlay [data-docx] .docxrender')
  if(docx)for(const b of bookmarks(docx)){
    let box=b.nextElementSibling?.classList.contains('inlinetools')?b.nextElementSibling:null
    const h=html(sectionOfBookmark(b))
    if(!h){box?.remove();continue}
    if(!box){box=document.createElement('span');box.className='inlinetools docxmarkers';b.after(box)}
    box.innerHTML=h
  }
  for(const sec of document.querySelectorAll('#overlay .para')){
    const tools=sec.querySelector('.paraline'),mine=open.filter(t=>t.anchor?.section===sec.dataset.section)
    let box=tools.querySelector('.inlinetools')
    const html=mine.map(t=>'<button type="button" class="marker" style="'+tone(t.category)+'" data-focus-thread="'+E(tkey(t))+'" aria-label="Open comment '+E(tlabel(t))+'">'+E(tlabel(t))+'</button>').join('')
    if(!html){box?.remove();continue}
    if(!box){box=document.createElement('span');box.className='inlinetools';tools.append(box)}
    box.innerHTML=html
  }
  highlightQuotes()
}
// The words each open comment is about are highlighted in the document (CSS Custom Highlight API; no DOM change).
function highlightQuotes(){
  if(typeof Highlight==='undefined'||!CSS.highlights)return
  const ranges=[]
  for(const t of ctx.data.threads.filter(x=>x.status==='open'&&x.anchor?.quote)){
    const docx=$('#overlay [data-docx] .docxrender')
    if(docx){const limit=t.anchor.section?sectionRange(t.anchor.section):null,r=findText(docx,t.anchor.quote,limit);if(r)ranges.push(r);continue}
    const sec=t.anchor.section?document.querySelector('#overlay .para[data-section="'+CSS.escape(t.anchor.section)+'"]'):document.querySelector('#overlay .paper')
    const r=sec&&findText(sec,t.anchor.quote);if(r)ranges.push(r)
  }
  CSS.highlights.set('ctis-comment',new Highlight(...ranges))
}
// A Range over the first occurrence of text in root, matching across elements and ignoring differences in white space.
// limit: a Range the text must lie in (a section of the rendered Word file).
function findText(root,text,limit=null){
  const chars=[],walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('.inlinetools,style')||(limit&&!limit.intersectsNode(n))?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT})
  let last=' '
  for(let n=walk.nextNode();n;n=walk.nextNode())for(let k=0;k<n.data.length;k++){
    const ch=/\s/.test(n.data[k])?' ':n.data[k]
    if(ch===' '&&last===' ')continue
    chars.push({n,k,ch});last=ch
  }
  const hay=chars.map(c=>c.ch).join(''),needle=String(text).replace(/\s+/g,' ').trim()
  const at=needle?hay.indexOf(needle):-1;if(at<0)return null
  const a=chars[at],b=chars[at+needle.length-1],r=document.createRange()
  r.setStart(a.n,a.k);r.setEnd(b.n,b.k+1);return r
}
// A section in the text preview, or its bookmark in the rendered Word file.
const sectionEl=id=>$('#overlay .para[data-section="'+CSS.escape(id)+'"]')??document.getElementById('_ctis_'+id)
const changed=async(msg)=>{if(msg)toast(msg);ctx.n=undefined;await load();ctx.onChange?.()}
// After Continue, Revise or Approve: close the document and show the plan, refreshed.
function backToPlan(msg){const refresh=ctx?.onChange;if(msg)toast(msg);closeModal();refresh?.()}
// A thread change answers with the deliverable's threads and status: no second request, and the plan refreshes behind.
// The plan behind shows only each step's status: it is refreshed only when this change moved it (a new comment, the
// last thread resolved), never for a reply or an edit.
function reviewed(r,msg){
  if(!ctx)return
  // A version's list holds every step's comments: only those of the deliverable that changed are replaced (open ones, and
  // those of the version shown), keeping where each stands in the text (anchor_state).
  if(r?.threads){
    const merged=ctx.data.threads_scope==='document',code=r.deliverable??ctx.code
    if(!merged)ctx.data.threads=r.threads
    else{
      const run=ctx.data.version?.run,old=new Map(ctx.data.threads.map(t=>[tkey(t),t]))
      const fresh=r.threads.map(t=>({...t,deliverable:code,step:code.split('-')[1]})).filter(t=>t.status==='open'||t.run==null||t.run===run)
        .map(t=>{const a=old.get(tkey(t))?.anchor_state;return a&&t.status==='open'?{...t,anchor_state:a}:t})
      ctx.data.threads=[...ctx.data.threads.filter(t=>t.deliverable!==code),...fresh]
    }
  }
  const own=!r?.deliverable||r.deliverable===ctx.code
  const moved=own&&r?.status&&JSON.stringify(r.status)!==JSON.stringify(ctx.data.status)
  if(own&&r?.status)ctx.data.status=r.status
  if(msg)toast(msg)
  redrawSidebar();if(moved)ctx.onChange?.()
}
// Shown at once, saved behind: the change appears immediately and is replaced by the server's answer.
// Every such save is tracked until it ends: Revise waits for them (see settled), so the assistant reads
// what the person sees on screen. A reply sent with Enter leaves the drafts at once, before its save finishes.
const saving=new Set()
function optimistic(apply,request,msg,adds=false){
  const before=structuredClone(ctx.data.threads),code=ctx.code
  if(adds&&ctx.data.revise)ctx.data.revise.enabled=true
  apply(ctx.data.threads);redrawSidebar()
  const job=(async()=>{
    try{const r=await request();if(ctx?.code===code)reviewed(r,msg)}
    catch(err){if(ctx?.code===code){ctx.data.threads=before;redrawSidebar()};throw err}
  })()
  saving.add(job);job.finally(()=>saving.delete(job)).catch(()=>{})
  return job
}
// Waits until no reply, comment or edit is still being saved. A failed one puts its text back in the drafts first.
async function settled(){while(saving.size)await Promise.allSettled([...saving])}

// ---------- dialogs ----------
// Sources and templates of this document: a side panel over the document (as History), not a page in its place.
// It opens at once; the three lists load together.
async function sourcesDialog(){
  const c=ctx,{data}=c,v=data.version,owner=data.role==='owner'
  const head='<div class="line"><h2>Sources and templates</h2><button type="button" data-close-drawer aria-label="Close">✕</button></div><p class="drawersub">'+E(data.document.name)+' <span class="titlecode">'+E(c.code)+'</span></p>'
  const used=v?'<h3 class="drawerh">Used in this version (v'+v.n+')</h3><p class="note">A fixed record of what was used when this version was made.</p><ul class="reslist">'+(v.resources.map(r=>resRow(r,false,owner)).join('')||'<li class="muted">None recorded</li>')+'</ul>':''
  if(!data.resources)drawer('<div class="drawerbody">'+head+used+'<h3 class="drawerh">For the next run</h3><p class="muted">Loading…</p></div>')
  const [docRes,lists]=await Promise.all([data.resources?{resources:data.resources}:call('document.resources',{project:c.project,input:{document:data.document.id}}),
    owner?Promise.all(['source','template'].map(category=>call('resource.list',{input:{category}}))):null])
  if(ctx!==c)return
  data.resources=docRes.resources
  const label=$('[data-doc-sources]');if(label)label.textContent=resourcesLabel(data.resources)
  let add=''
  if(lists){
    const have=new Set(data.resources.map(r=>r.id)),candidates=lists.flatMap(l=>l.resources).filter(r=>!have.has(r.id))
    if(candidates.length)add='<div class="resadd"><select id="docresadd" aria-label="Add a source or template">'+options(candidates.map(r=>[r.id,r.name+(r.version?' v'+r.version:'')]))+'</select><button type="button" class="btn" data-doc-res-add>Add for this document</button></div>'
  }
  drawer('<div class="drawerbody">'+head+used+'<h3 class="drawerh">For the next run</h3><p class="note">Starts from the project’s sources and templates. Changes here apply to this document only.</p><ul class="reslist">'+(data.resources.map(r=>resRow(r,true,owner)).join('')||'<li class="muted">None</li>')+'</ul>'+add+'</div>')
}
const resRow=(r,remove,owner)=>'<li><span>'+E(r.name)+' <small class="muted">'+E([r.type,r.version&&'v'+r.version].filter(Boolean).join(' · '))+'</small></span>'+(remove&&owner?'<button type="button" class="textbtn" data-doc-res-remove="'+r.id+'">Remove for this document</button>':'')+'</li>'
function approveDialog(){
  const a=ctx.data.approve,doc=ctx.data.document
  const line=(n,one,many,none)=>'<li class="'+(n?'warn':'ok')+'">'+icon(n?'info':'check')+' '+(n?(n===1?one:n+' '+many):none)+'</li>'
  modal('<div class="modalhead"><div><h2 id="overlaytitle">Approve '+E(a.version)+' of '+E(doc.name)+'?</h2></div><button type="button" class="iconbtn" data-back-reader aria-label="Back">'+icon('close')+'</button></div>'
    +'<div class="modalbody pad approvebox" data-approve-dialog><p>Approving makes '+E(a.version)+' the final document. Open comments stay open; you can still revise it later.</p><ul class="approvecounts">'
    +line(a.blocking,'1 blocking comment is still open.','blocking comments are still open.','No blocking comment is open.')
    +line(a.placeholders,'1 placeholder ([[…]]) is still in the file.','placeholders ([[…]]) are still in the file.','No placeholder is left in the file.')
    +'</ul>'+(a.placeholders?'<p class="note">While a placeholder is left, the downloaded file says DRAFT in its name.</p>':'')
    +'<div class="rowbtns"><button type="button" class="btn primary" data-approve-confirm="'+a.n+'">'+icon('check')+' Approve '+E(a.version)+'</button><button type="button" class="btn" data-back-reader>Cancel</button></div></div>',{drawer:true})
}
const teamPage='https://ctis.trialagents.com/?tab=settings&section=Team'
function inviteDialog(){
  const {data}=ctx,doc=data.document
  modal('<div class="modalhead"><div><h2 id="overlaytitle">Invite</h2></div><button type="button" class="iconbtn" data-back-reader aria-label="Back">'+icon('close')+'</button></div>'
    +'<form class="modalbody pad gearform" id="inviteform">'+field('Email','<input type="email" name="email" required placeholder="name@company.com">')
    +field('Share','<select name="scope">'+options([['deliverable','This deliverable ('+ctx.code+')'],['document','This document: '+doc.name],['project','The whole project']])+'</select>')
    +field('Access','<select name="role">'+options([['commenter','Can comment'],['editor','Can edit (also asks their own assistant for revisions)']])+'</select>')
    +'<p class="note">Access starts immediately; there is nothing to accept. '+(host==='chatgpt'?'':'Sharing is part of the Team plan.')+'</p><div class="rowbtns"><button class="btn primary">Invite</button><button type="button" class="btn" data-back-reader>Cancel</button></div><output></output></form>',{drawer:true})
}

// ---------- events ----------
const me=()=>nav.state?.account?.name??'You'
function reviseMessage(){
  const {data}=ctx,doc=data.document,v=data.version,plan=nav.state?.plan?.project,wc=window.ctisHost?.workspaceContext
  return 'Revise '+docNo(doc.id)+' '+doc.name+' ('+data.step.name+', '+ctx.code+') in TrialAgents CTIS'+(plan?' project '+plan.name:'')+' from my comments and replies, then continue the plan. '
    +'Call get_ctis_step with project '+ctx.project+', deliverable '+ctx.code+' and revise: true'+(wc?', workspace_context '+wc:'')
    +'. Start the new version (v'+((v.run??v.n)+1)+') at the first step with only the changed sections and a one-line answer to each open comment, then follow the returned next.'
    +' Comments I resolved are ignored: do not raise them again; keep the default wording and leave details only I can give blank.'
    +reopenLine({deliverable:ctx.code})
}
// The workspace_context above is the one this view was opened with. If the conversation's is another, the call does not
// run; the assistant reopens the workspace and repeats it, rather than asking the person to click again.
const reopenLine=({deliverable}={})=>' If a call says to open the workspace first, call open_ctis with project '+ctx.project+(deliverable?' and deliverable '+deliverable:'')+' and repeat the call yourself.'
  // A connector or session error means the call did not arrive: the request is kept on the server, so retrying is safe.
  +' If a call fails with a connector, network or session error or times out, call it again yourself, up to three times, then reopen as above and try once more; this request is kept, so never ask me to click again.'
// A fact: its card in the Sources panel, with the passage around it once loaded.
async function openClaim(i){
  const c=factsShown()?.[i];if(!c)return
  ctx.claim=i
  document.querySelectorAll('#overlay .fact.on').forEach(x=>x.classList.remove('on'))
  document.querySelectorAll('#overlay .fact[data-claim="'+i+'"]').forEach(x=>x.classList.add('on'))
  document.querySelector('#overlay .fact[data-claim="'+i+'"]')?.scrollIntoView({block:'nearest'})
  $('#facttip')?.setAttribute('hidden','')
  redrawSidebar()
  const code=ctx.code
  try{await loadPassage(c)}catch{/* the quote is shown instead */}
  if(ctx?.code===code&&ctx.claim===i)redrawSidebar()
}
document.addEventListener('click',async e=>{
  if(!ctx)return
  // While the reader is still loading, only closing it does anything.
  if(!ctx.data){
    if(e.target.closest?.('[data-close-reader]'))closeModal()
    else if(e.target.closest?.('[data-retry-read]')){drawLoading();await load()}
    return
  }
  const fact=e.target.closest?.('.fact'),item=e.target.closest?.('.checkitem[data-goto-section]')
  const b=fact??item??e.target.closest('button,a,.para');if(!b||!b.closest('#overlay,#drawer'))return
  const d=b.dataset
  try{
    if(fact||d.claim!==undefined){
      const sel=getSelection();if(fact&&sel&&!sel.isCollapsed)return
      return await openClaim(+d.claim)
    }
    if(d.claimClose!==undefined){ctx.claim=null;document.querySelectorAll('#overlay .fact.on').forEach(x=>x.classList.remove('on'));return redrawSidebar()}
    if(d.reviewFilter){ctx.reviewFilter=d.reviewFilter;return redrawSidebar()}
    if(d.commentFilter){ctx.commentFilter=d.commentFilter;return redrawSidebar()}
    if(d.factFilter){ctx.factFilter=d.factFilter;return redrawSidebar()}
    if(d.sideTab){const was=ctx.preview;ctx.sideTab=d.sideTab;ctx.claim=null
      if(d.sideTab==='qc')return await openFacts()
      // VIEW-6: comments show beside the rendered document.
      ctx.preview=false;return was?draw():redrawSidebar()}
    if(d.gotoSection){const sec=sectionEl(d.gotoSection)
      document.querySelectorAll('#overlay .para.activePara').forEach(x=>x.classList.remove('activePara'));sec?.classList.add('activePara');sec?.scrollIntoView({block:'center',behavior:'smooth'});return}
    if(b.classList.contains('para')){
      // Releasing a text selection is not a click on the section: keep the selection for the Comment button.
      const sel=getSelection();if(sel&&!sel.isCollapsed)return
      if(ctx.section===d.section)return
      ctx.section=d.section;ctx.focus=null
      document.querySelectorAll('#overlay .para.activePara').forEach(x=>x.classList.remove('activePara'));b.classList.add('activePara')
      return
    }
    if(d.closeReader!==undefined)return closeModal()
    if(d.backReader!==undefined)return draw()
    if(d.goto){closeDrawer();ctx.code=d.goto;ctx.n=d.gotoN?+d.gotoN:undefined;ctx.sideTab=null;ctx.preview=false;history.replaceState(null,'','/?project='+ctx.project+'&deliverable='+d.goto);return load()}
    if(d.focusThread){const t=byKey(d.focusThread);if(!t)return;ctx.focus=tkey(t);if(!['all',threadLabel(t)].includes(ctx.reviewFilter??'all'))ctx.reviewFilter='all';ctx.section=t.anchor?.section??ctx.section
      // From the Checklist tab, or a filter that hides it: the Comments tab, showing it.
      if(docMode()){const f=commentFilters.find(x=>x[0]===(ctx.commentFilter??'open'));if(!f[2](t))ctx.commentFilter=t.status==='resolved'?'resolved':'open'
        if((ctx.sideTab??'comments')!=='comments'){ctx.sideTab='comments';if(ctx.preview){ctx.preview=false;draw()}}}
      redrawSidebar()
      document.querySelectorAll('#overlay .para.activePara').forEach(x=>x.classList.remove('activePara'))
      const sec=sectionEl(ctx.section??'');sec?.classList.add('activePara');sec?.scrollIntoView({block:'nearest'})
      $('[data-thread="'+CSS.escape(tkey(t))+'"]')?.scrollIntoView({block:'nearest'});return}
    if(d.reply!==undefined){const key=d.reply;ctx.replying.add(key);redrawSidebar()
      $(key.startsWith('c:')?'[data-check-reply="'+CSS.escape(key.slice(2))+'"] textarea':'[data-reply-form="'+CSS.escape(key)+'"] textarea')?.focus();return}
    if(d.newThread!==undefined){ctx.compose={};return redrawSidebar()}
    if(d.cancelCompose!==undefined){ctx.compose=null;return redrawSidebar()}
    if(d.history!==undefined){ctx.history=!ctx.history;return redrawSidebar()}
    if(d.edit){ctx.editing={kind:d.edit,id:d.id};redrawSidebar();$('[data-edit-form] textarea')?.focus();return}
    if(d.cancelEdit!==undefined){ctx.editing=null;return redrawSidebar()}
    if(d.resolve){const key=d.resolve,{deliverable,number}=splitKey(key)
      return await optimistic(ts=>{const t=ts.find(x=>tkey(x)===key);t.status='resolved'},()=>write('thread.resolve',{project:ctx.project,input:{deliverable,number}}),'Resolved #'+number)}
    if(d.reopen){const key=d.reopen,{deliverable,number}=splitKey(key)
      return await optimistic(ts=>{const t=ts.find(x=>tkey(x)===key);t.status='open'},()=>write('thread.reopen',{project:ctx.project,input:{deliverable,number}}),'Reopened #'+number)}
    // REV-1: the confirmation names the open blocking comments and the placeholders left in the file.
    if(d.signoff){b.disabled=true;await write('step.signoff',{project:ctx.project,input:{document:ctx.data.document.id,step:d.signoff,done:d.signoffDone==='1'}});return changed(d.signoffDone==='1'?'Marked done':'Marked not done')}
    if(d.approve){if(ctx.data.approve?.n===+d.approve)return approveDialog();await write('approval.create',{project:ctx.project,input:{deliverable:ctx.code,n:+d.approve}});downloadApproved(+d.approve);return backToPlan('Final document approved')}
    if(d.approveConfirm){b.disabled=true;await write('approval.create',{project:ctx.project,input:{deliverable:ctx.code,n:+d.approveConfirm}});downloadApproved(+d.approveConfirm);return backToPlan('v'+(ctx.data.approve?.version??'').replace(/^v/,'')+' approved')}
    if(d.cancelRevision!==undefined){b.disabled=true;await write('revision.cancel',{project:ctx.project,input:{deliverable:ctx.code}});ctx.data.revision=null;return changed('Revision cancelled')}
    if(d.versions!==undefined)return versionsDrawer()
    if(d.restore){closeDrawer();const code=d.restoreDeliverable??ctx.code
      return write('version.restore',{project:ctx.project,input:{deliverable:code,n:+d.restore}}).then(r=>{ctx.code=code;ctx.n=undefined;changed('Restored as '+('v'+r.run))})}
    if(d.docSources!==undefined)return sourcesDialog()
    if(d.docResRemove||d.docResAdd!==undefined){
      const change=d.docResRemove?{remove:[d.docResRemove]}:{add:[$('#docresadd').value]}
      await write('document.resources.set',{project:ctx.project,input:{document:ctx.data.document.id,...change}})
      ctx.data.resources=null;return sourcesDialog()
    }
    if(d.invite!==undefined){
      // In ChatGPT, Invite opens Settings → Team in the TrialAgents app, in a new tab, with no message in the view.
      if(host==='chatgpt')return await window.ctisHost.openLink(teamPage)
      return inviteDialog()
    }
    if(d.revise!==undefined){
      if(ctx.revising)return
      const c=ctx,n=c.data.version.n
      c.revising=true;b.disabled=true
      try{
        // Replies already sent must be saved before the assistant reads them; replies still being typed are saved now.
        if(saving.size){toast('Saving your replies…');await settled()}
        if(ctx!==c)return
        // One at a time: the server takes the project's lock for each, and the last answer then holds every reply.
        for(const [k,text] of Object.entries(c.drafts).filter(([,t])=>t.trim())){
          const r=await write('thread.reply',{project:c.project,input:{...(k.startsWith('c:')?{deliverable:c.code,check:k.slice(2)}:splitKey(k)),text:text.trim()}})
          delete c.drafts[k];if(ctx===c)reviewed(r)
        }
        if(ctx!==c)return
        const msg=host==='browser'?null:reviseMessage()
        await write('revision.request',{project:c.project,input:{deliverable:c.code,n}})
        c.data.revision={n,by:me()}
        // The document closes: the plan shows the request, and the assistant's new version appears there.
        if(ctx===c)backToPlan(msg?null:'Revision requested. Ask Claude or ChatGPT to continue the plan: it revises this first.')
        if(msg)await askAssistant(msg)
      }finally{c.revising=false;b.disabled=false}
      return
    }
    if(b.id==='selection-toolbar'){
      const picked=ctx.picked;ctx.picked=null;b.hidden=true
      if(!picked?.quote)return
      ctx.compose={quote:picked.quote,section:picked.section};getSelection()?.removeAllRanges();return redrawSidebar()
    }
  }catch(err){toast(err.message)}
})
// The selection is read when it is made: by the time the Comment button is clicked it may be gone.
document.addEventListener('mouseup',e=>{
  if(!ctx||e.target.closest?.('#selection-toolbar'))return
  setTimeout(()=>{
    if(!ctx?.data)return
    const sel=getSelection(),bar=$('#selection-toolbar');if(!bar)return
    const node=sel.rangeCount&&!sel.isCollapsed?sel.getRangeAt(0).commonAncestorContainer:null
    const el=node&&(node.nodeType===1?node:node.parentElement),paper=el?.closest('.paper')
    const quote=sel.toString().replace(/\s+/g,' ').trim()
    if(!paper||!quote||!ctx.data.role||!ctx.data.version){bar.hidden=true;ctx.picked=null;return}
    const start=sel.anchorNode&&(sel.anchorNode.nodeType===1?sel.anchorNode:sel.anchorNode.parentElement)
    ctx.picked={quote:quote.slice(0,2000),section:(el.closest('.para')??start?.closest('.para'))?.dataset.section??sectionAt(start??el)??undefined}
    const r=sel.getRangeAt(0).getBoundingClientRect(),box=$('#dialog-content').getBoundingClientRect()
    bar.style.position='absolute';bar.style.left=Math.max(8,r.left-box.left)+'px';bar.style.top=(r.bottom-box.top+6)+'px';bar.hidden=false
  })
})
// Pointing at a fact shows where it comes from.
document.addEventListener('mouseover',e=>{const f=ctx&&e.target.closest?.('#overlay .fact');if(f)showFactTip(f)})
document.addEventListener('mouseout',e=>{const f=ctx&&e.target.closest?.('#overlay .fact');if(f&&!f.contains(e.relatedTarget))$('#facttip')?.setAttribute('hidden','')})
// The Comment button must not take the selection away when pressed.
document.addEventListener('mousedown',e=>{if(ctx&&e.target.closest?.('#selection-toolbar'))e.preventDefault()},true)
document.addEventListener('input',e=>{
  const f=e.target.closest?.('[data-reply-form],[data-check-reply]');if(!ctx||!f)return
  ctx.drafts[f.dataset.replyForm??'c:'+f.dataset.checkReply]=e.target.value
  e.target.style.height='auto';e.target.style.height=Math.min(e.target.scrollHeight,160)+'px'
})
// The version picker opens another version of the same deliverable (the latest without n, so it stays current).
document.addEventListener('change',e=>{
  const pick=e.target.closest?.('[data-version-pick]');if(!ctx?.data||!pick)return
  const n=+pick.value;ctx.n=n===ctx.data.versions.at(-1)?.n?undefined:n;ctx.claim=null;void load()
})
// Enter sends a reply; Shift+Enter starts a new line; Escape in an empty reply box closes it.
document.addEventListener('keydown',e=>{
  const f=e.target.closest?.('[data-reply-form],[data-check-reply]');if(!ctx||!f)return
  if(e.key==='Escape'&&!e.target.value.trim()){e.preventDefault();e.stopPropagation();ctx.replying.delete(f.dataset.replyForm??'c:'+f.dataset.checkReply);delete ctx.drafts[f.dataset.replyForm??'c:'+f.dataset.checkReply];return redrawSidebar()}
  if(e.key!=='Enter'||e.shiftKey||e.isComposing)return
  e.preventDefault();f.requestSubmit()
})
document.addEventListener('submit',async e=>{
  if(!ctx)return
  const form=e.target
  if(form.dataset.replyForm){
    e.preventDefault()
    const key=form.dataset.replyForm,{deliverable,number}=splitKey(key),text=form.text.value.trim();if(!text)return
    delete ctx.drafts[key];ctx.replying.delete(key)
    try{await optimistic(ts=>ts.find(x=>tkey(x)===key).replies.push({text,by:me(),pending:true}),
      ()=>write('thread.reply',{project:ctx.project,input:{deliverable,number,text}}),'Reply added',true)}
    catch(err){ctx.drafts[key]=text;redrawSidebar();toast(err.message)}
    return
  }
  // A reply to a checklist item or a fact: the server opens its thread (flagged) and answers with the threads.
  if(form.dataset.checkReply){
    e.preventDefault()
    const check=form.dataset.checkReply,key='c:'+check,text=form.text.value.trim(),c=ctx;if(!text)return
    delete c.drafts[key];c.replying.delete(key);form.querySelector('textarea').disabled=true
    const job=write('thread.reply',{project:c.project,input:{deliverable:c.code,check,text}})
    saving.add(job);job.finally(()=>saving.delete(job)).catch(()=>{})
    try{const r=await job;if(ctx===c)reviewed(r,'Reply added')}
    catch(err){if(ctx===c){c.drafts[key]=text;redrawSidebar()};toast(err.message)}
    return
  }
  if(form.dataset.editForm){
    e.preventDefault()
    const id=String(form.dataset.id),cut=id.lastIndexOf(':'),hasReply=form.dataset.editForm==='reply'
    const key=hasReply?id.slice(0,cut):id,reply=hasReply?+id.slice(cut+1):null,{deliverable,number}=splitKey(key),text=form.text.value.trim();if(!text)return
    ctx.editing=null
    try{
      if(form.dataset.editForm==='comment')await optimistic(ts=>{const t=ts.find(x=>tkey(x)===key);t.text=text;t.edited_at=new Date().toISOString()},
        ()=>write('comment.edit',{project:ctx.project,input:{deliverable,number,text}}),'Comment updated')
      else await optimistic(ts=>{const r=ts.find(x=>tkey(x)===key).replies.find(x=>x.id===reply);r.text=text;r.edited_at=new Date().toISOString()},
        ()=>write('reply.edit',{project:ctx.project,input:{deliverable,number,reply,text}}),'Reply updated')
    }catch(err){toast(err.message)}
    return
  }
  if(form.id==='threadform'){
    e.preventDefault()
    const text=form.text.value.trim(),c=ctx.compose??{},v=ctx.data.version
    const anchor={...(c.section?{section:c.section}:{}),...(c.quote?{quote:c.quote}:{})}
    const next=Math.max(0,...ctx.data.threads.filter(t=>(t.deliverable??ctx.code)===ctx.code).map(t=>t.number))+1
    ctx.compose=null
    try{await optimistic(ts=>ts.push({number:next,...(ctx.data.threads_scope==='document'?{deliverable:ctx.code}:{}),kind:'comment',category:'comment',version_n:v.n,anchor,text,status:'open',actor_name:me(),source:'web',replies:[],mine:true,pending:true}),
      ()=>write('comment.create',{project:ctx.project,input:{deliverable:ctx.code,version:v.n,text,anchor}}),'Comment added',true)}
    catch(err){ctx.compose=c;redrawSidebar();const out=$('#threadform output');if(out)out.textContent=err.message;const t=$('#thread-text');if(t)t.value=text}
  }
  if(form.id==='inviteform'){
    e.preventDefault()
    const f=formData(form),doc=ctx.data.document
    const input={email:f.email,scope:f.scope,role:f.role,...(f.scope!=='project'?{document:doc.id}:{}),...(f.scope==='deliverable'?{step:ctx.data.step.id}:{})}
    try{await write('share.create',{project:ctx.project,input});toast('Shared with '+f.email);draw()}
    catch(err){form.querySelector('output').innerHTML=err.status===402&&host==='chatgpt'?'Sharing is unavailable for this account.':err.status===402?'Sharing is part of the Team plan. <a href="/?tab=settings&section=Billing">See the Team plan</a>':E(err.message)}
  }
},true)
