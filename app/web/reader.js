// The deliverable dialog: the document, its review threads, versions, sources, and the workflow actions.
import {call,write,downloadUrl} from './api.js'
import {E,$,icon,host,statusLabel,statusClass,categories,tone,languageName,fmtTime,initials,inline,plural,toast,modal,closeModal,drawer,closeDrawer,field,options,assistantOnly,formData,askAssistant,docNo,deliverableLabel} from './ui.js'
import {nav} from './nav.js'

// {project, code, data, n, history, compose, section, focus, picked, drafts, editing, sent, onChange}
// picked: the text selected in the document (quote and section), kept when the Comment button takes the click.
// drafts: reply text being typed per thread, kept while the panel redraws.
let ctx=null

const stepOutput={draft:'Draft text',qc:'Annotated text',style:'Styled Word document',checklist:'Checklist report',team:'Review summary',guide:'Guideline review',custom:'Step result'}

export async function openDeliverable(project,code,{n,onChange,onClose}={}){
  ctx={project,code,n,history:false,compose:null,drafts:{},onChange,onClose}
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
async function load(){
  const c=ctx,data=await call('deliverable.read',{project:c.project,input:{deliverable:c.code,...(c.n?{n:c.n}:{})}})
  if(ctx!==c)return // another document was opened meanwhile
  c.data=data;draw()
}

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
  const open=data.threads.filter(t=>t.status==='open')
  const markers=id=>open.filter(t=>t.anchor?.section===id).map(t=>'<button type="button" class="marker" style="'+tone(t.category)+'" data-focus-thread="'+t.number+'" aria-label="Open thread '+t.number+'">#'+t.number+'</button>').join('')
  const claims=id=>v.claims.filter(c=>c.section===id).length
  const sup=v.supplied
  return '<article class="paper" aria-label="Full document"><div class="paperKicker"><span class="frag">'+E(docNo(doc.id))+' · '+E(doc.code||doc.id)+'</span> <span>'+E(languageName(doc.language))+' · v'+v.n+(ctx.n&&ctx.n!==data.versions.at(-1)?.n?' (earlier version)':'')+'</span></div>'
    +(sup?'<div class="noteBox info">'+(sup.held_outside?'Held outside TrialAgents CTIS':'Supplied file: '+E(sup.name))+(sup.sponsor_version?' · version '+E(sup.sponsor_version):'')+(sup.held_outside?'':'. The text below is read from the file, for checking.')+'</div>':'')
    +'<h2>'+inline(v.content.title||doc.name)+'</h2>'
    +v.content.sections.map(s=>'<section class="para'+(ctx.section===s.id?' activePara':'')+'" data-section="'+E(s.id)+'" tabindex="0">'+(s.heading?'<h3>'+inline(s.heading)+'</h3>':'')
      +'<div class="paraline"><div class="prose">'+s.blocks.map(block).join('')+'</div>'+(markers(s.id)||claims(s.id)?'<span class="inlinetools">'+markers(s.id)+(claims(s.id)?'<span class="claimtag" title="Facts with a source passage">'+icon('book')+claims(s.id)+'</span>':'')+'</span>':'')+'</div></section>').join('')
    +'</article>'
}

function evidence(){
  const v=ctx.data.version;if(!v||!ctx.section)return ''
  const list=v.claims.filter(c=>c.section===ctx.section)
  if(!list.length)return '<div class="evidenceCard"><div class="railLabel">'+icon('book')+' Source passage</div><p class="muted">No evidence recorded for this section.</p></div>'
  const kind={source:'Source',standard:'Standard wording',user:'Supplied by the user',site:'Completed by the site',blank:'Left blank'}
  return list.map(c=>'<div class="evidenceCard"><div class="railLabel">'+icon('book')+' '+kind[c.kind]+'</div><p class="claimtext">'+inline(c.text)+'</p>'
    +(c.source?'<strong>'+E([c.source.name,c.source.version&&'v'+c.source.version,c.source.locator].filter(Boolean).join(' · '))+'</strong>'+(c.source.quote?'<blockquote>'+E(c.source.quote)+'</blockquote>':''):'')
    +(c.supplied_by?'<small>'+E(c.supplied_by)+'</small>':'')+'</div>').join('')
}

function sidebar(){
  const {data}=ctx,canComment=!!data.role,v=data.version,open=data.threads.filter(t=>t.status==='open'),threads=ctx.history?data.threads:open
  const canEdit=data.role==='owner'||data.role==='editor',latest=v&&v.n===data.versions.at(-1)?.n
  const who=window.ctisHost?.name??'Claude or ChatGPT'
  const editor=(kind,id,text)=>'<form class="editform" data-edit-form="'+kind+'" data-id="'+E(id)+'"><textarea name="text" required maxlength="4000" rows="3">'+E(text)+'</textarea><div class="rowbtns"><button class="btn primary sm">Save</button><button type="button" class="btn sm" data-cancel-edit>Cancel</button></div></form>'
  const editing=(kind,id)=>ctx.editing?.kind===kind&&String(ctx.editing.id)===String(id)
  const editBtn=(kind,id)=>'<button type="button" class="textbtn editlink" data-edit="'+kind+'" data-id="'+E(id)+'" aria-label="Edit">'+icon('pencil')+'Edit</button>'
  const card=t=>{
    const cat=t.category,meta=categories[cat],ai=t.kind==='finding',who=ai?'TrialAgents AI'+(t.source&&t.source!=='web'?' · '+t.source:''):t.actor_name
    const isOpen=t.status==='open'
    return '<article class="threadcard '+(ai?'finding':'usercomment')+(ctx.focus===t.number?' selected':'')+(t.pending?' pending':'')+'" style="'+tone(cat)+'" data-thread="'+t.number+'"><div class="threadHead"><span class="personTile'+(ai?' auto':'')+'">'+(ai?icon('spark'):E(initials(t.actor_name)))+'</span><div><b>'+E(who)+'</b><div class="threadKind">'+icon(meta.icon)+(t.status==='resolved'?'Resolved':meta.label)+'</div></div><button type="button" class="threadnum" data-focus-thread="'+t.number+'" title="Go to the text">#'+t.number+'</button></div>'
      +(t.anchor?.quote?'<button class="anchorQuote" data-focus-thread="'+t.number+'">'+E(t.anchor.quote)+'</button>':'')
      +(editing('comment',t.number)?editor('comment',t.number,t.text):'<p>'+inline(t.text)+(t.edited_at?' <small class="edited">(edited)</small>':'')+'</p>'+(t.mine&&isOpen&&!t.pending?editBtn('comment',t.number):''))
      +t.replies.map(r=>'<div class="reply'+(r.pending?' pending':'')+'"><b>'+E(r.by)+(r.source&&r.source!=='web'&&!/workspace$/.test(r.source)?' · '+E(r.source):'')+'</b>'
        +(editing('reply',t.number+':'+r.id)?editor('reply',t.number+':'+r.id,r.text):'<p>'+inline(r.text)+(r.edited_at?' <small class="edited">(edited)</small>':'')+'</p>'+(r.mine&&isOpen&&!r.pending?editBtn('reply',t.number+':'+r.id):''))+'</div>').join('')
      +(canComment&&isOpen&&!t.pending?'<form class="replyform" data-reply-form="'+t.number+'"><textarea name="text" rows="1" maxlength="4000" placeholder="Write a reply…" aria-label="Reply to #'+t.number+'">'+E(ctx.drafts[t.number]??'')+'</textarea><button class="sendbtn" aria-label="Send reply" title="Send reply (Enter)">'+icon('send')+'</button></form>':'')
      +'<div class="threadFoot"><span>v'+t.version_n+(t.pending?' · saving…':'')+'</span>'+(canComment&&!t.pending?(isOpen
        ?'<button type="button" class="btn sm resolvebtn" data-resolve="'+t.number+'" title="Mark as settled; the assistant leaves it out of the next version">'+icon('check')+' Resolve</button>'
        :'<button type="button" class="btn sm" data-reopen="'+t.number+'">'+icon('redo')+' Reopen</button>'):'')+'</div></article>'
  }
  const past=v?.past_issues??[]
  // What to do with the comments, in one line, above them.
  const replied=open.filter(t=>t.kind==='comment'||t.replies.length).length
  const guide=!v||!open.length||!latest?'':'<div class="reviewGuide"><strong>'+plural(open.length,'open comment')+(replied?' · '+replied+' answered':'')+'</strong><span>'
    +(canEdit?(host==='browser'?'Reply to each comment or resolve it, then ask Claude or ChatGPT for a new version.':'Reply to each comment or resolve it, then click <b>Send for revision</b>: '+E(who)+' writes version '+(v.n+1)+'.')
      :'Reply to each comment. An editor asks for the next version.')+'</span></div>'
  return '<div class="railTop"><h3>Review</h3>'+(canComment&&v?'<button type="button" class="btn sm" data-new-thread title="Comment on the whole document">'+icon('message')+' Comment</button>':'')+'</div>'
    +'<div id="source-slot">'+evidence()+'</div>'
    +(data.status.sourceChanged?'<div class="notice">'+icon('redo')+' The input of this step changed after it ran. Ask '+E(window.ctisHost?.name??'the assistant')+' to run it again.</div>':'')
    +past.map(p=>'<div class="notice">Moved on past '+E(deliverableLabel(p.deliverable))+(p.open.length?': '+p.open.map(o=>'#'+o.number+' '+E(categories[o.category].label.toLowerCase())).join(', '):'')+' (asked in the chat).</div>').join('')
    +guide
    +(ctx.compose?composer():'')
    +(threads.map(card).join('')||'<p class="nothreads">'+(v?'Select any words in the document to comment on them.':'Comments open once the step has run.')+'</p>')
    +(data.threads.some(t=>t.status==='resolved')?'<button type="button" class="textbtn mt" data-history>'+(ctx.history?'Show open comments':'Show resolved comments')+'</button>':'')
}
const composer=()=>'<form class="railform" id="threadform"><label class="field" for="thread-text">'+(ctx.compose?.quote?'Comment on the selected text':'Comment on the whole document')+'</label>'+(ctx.compose?.quote?'<q class="selectedquote">'+E(ctx.compose.quote)+'</q>':'')
  +'<textarea id="thread-text" name="text" required maxlength="4000" rows="3" placeholder="What should change?"></textarea><div class="rowbtns"><button class="btn primary sm">'+icon('send')+' Comment</button><button type="button" class="btn sm" data-cancel-compose>Cancel</button></div><output></output></form>'

function bottom(){
  const {data}=ctx,s=data.status,role=data.role,canEdit=role==='owner'||role==='editor',v=data.version
  const latest=v&&v.n===data.versions.at(-1)?.n
  const btns=[]
  if(latest&&canEdit&&s.status==='action_required')btns.push(s.continued
    ?'<button type="button" class="btn" data-undo-continue title="Stop the next step from running past the open issues">'+icon('rewind')+' Undo continue</button>'
    :'<button type="button" class="btn" data-continue title="'+(host==='browser'?'Let the next step run. The issues here stay open and still need action.':'Leave the open comments for now and ask '+E(window.ctisHost?.name??'the assistant')+' to generate the next document. They stay open and still need action.')+'">'+icon('skip')+' Ignore and continue</button>')
  const isLast=data.final.step===data.step.id,approvable=role==='owner'&&latest&&isLast&&(s.status==='done'||(s.status==='action_required'&&s.continued))&&!(data.final.status==='approved'&&data.final.version===v.n)
  // Revise: the assistant writes the next version from the comments and replies. Named for what it does.
  if(canEdit&&v&&latest&&!supplyStep()){
    const who=window.ctisHost?.name??'the assistant'
    btns.push(ctx.sent===v.n
      ?'<span class="tag good" title="Sent to '+E(who)+' in the chat">'+icon('check')+' Sent for revision</span>'
      :'<button type="button" class="btn'+(approvable?'':' primary')+'" data-revise'+assistantOnly()+(assistantOnly()?'':' title="Ask '+E(who)+' for version '+(v.n+1)+', using your comments, replies and any changed sources"')+'>'+icon('send')+' Send for revision</button>')
  }
  if(approvable)btns.push('<button type="button" class="btn primary" data-approve="'+v.n+'" title="Approve v'+v.n+' as the final document">'+icon('check')+' Approve final document</button>')
  if(isLast&&data.final.status==='approved')btns.unshift('<span class="tag good">Approved v'+data.final.version+'</span>')
  return '<div class="readerBottom"><span>'+E(supplyStep()?'Supplied file':stepOutput[data.step.type]??'')+'</span><div class="actions">'+btns.join('')+'</div></div>'
}

function draw(){
  const {data}=ctx,v=data.version,doc=data.document,s=data.status
  const res=data.resources,label=res?plural(res.filter(r=>r.category==='source').length,'source')+' · '+plural(res.filter(r=>r.category==='template').length,'template'):''
  modal('<div class="modalhead"><div><h2 id="overlaytitle">'+E(doc.name)+' <span class="titlecode" title="Deliverable code. Quote it to the assistant.">'+E(ctx.code)+'</span></h2></div><button type="button" class="iconbtn" data-close-reader aria-label="Close window">'+icon('close')+'</button></div>'
    +'<div class="modalbody"><div class="readerToolbar"><div class="readertitle"><span class="state '+(s.continued&&s.status==='action_required'?'ignored':statusClass[s.status])+'">'+(s.continued&&s.status==='action_required'?'Continued':statusLabel[s.status])+'</span> <span>'+E(data.step.name)+' · '+E(languageName(doc.language))+(v?' · v'+v.n:'')+'</span>'
    +(res?'<span class="sepdot">·</span><button type="button" class="reflink" data-doc-sources title="Sources and templates for this document">'+label+'</button>':'')+'</div>'
    +'<div class="actions">'+(v?.file_id?'<a class="btn sm" href="'+downloadUrl(ctx.project,ctx.code,v.n)+'" title="Download this version">'+icon('download')+' Download</a>':'')
    +(data.versions.length?'<button type="button" class="btn sm" data-versions title="All versions of this deliverable">'+icon('clock')+' Versions</button>':'')
    +(data.role==='owner'?'<button type="button" class="btn sm" data-invite title="Share this deliverable, its document or the project">'+icon('team')+' Invite</button>':'')+'</div></div>'
    +'<div class="reviewLayout"><div class="readingSurface">'+paper()+'</div><aside id="review-sidebar" class="reviewSidebar" aria-label="Comments and sources">'+sidebar()+'</aside></div>'
    +'<button type="button" class="selectionAction" id="selection-toolbar" hidden aria-label="Comment on the selected text">'+icon('message')+' Comment</button>'
    +'<div id="reader-bottom">'+bottom()+'</div></div>',{drawer:true,onClose:()=>{const done=ctx?.onClose;ctx=null;done?.()}})
  highlightQuotes()
  if(ctx.compose)$('#thread-text')?.focus()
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
  for(const sec of document.querySelectorAll('#overlay .para')){
    const tools=sec.querySelector('.paraline'),mine=open.filter(t=>t.anchor?.section===sec.dataset.section)
    let box=tools.querySelector('.inlinetools')
    const claims=ctx.data.version?.claims.filter(c=>c.section===sec.dataset.section).length??0
    const html=mine.map(t=>'<button type="button" class="marker" style="'+tone(t.category)+'" data-focus-thread="'+t.number+'" aria-label="Open comment '+t.number+'">#'+t.number+'</button>').join('')
      +(claims?'<span class="claimtag" title="Facts with a source passage">'+icon('book')+claims+'</span>':'')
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
    const sec=t.anchor.section?document.querySelector('#overlay .para[data-section="'+CSS.escape(t.anchor.section)+'"]'):document.querySelector('#overlay .paper')
    const r=sec&&findText(sec,t.anchor.quote);if(r)ranges.push(r)
  }
  CSS.highlights.set('ctis-comment',new Highlight(...ranges))
}
// A Range over the first occurrence of text in root, matching across elements and ignoring differences in white space.
function findText(root,text){
  const chars=[],walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('.inlinetools')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT})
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
const changed=async(msg)=>{if(msg)toast(msg);ctx.n=undefined;await load();ctx.onChange?.()}
// A thread change answers with the deliverable's threads and status: no second request, and the plan refreshes behind.
function reviewed(r,msg){
  if(!ctx)return
  if(r?.threads)ctx.data.threads=r.threads
  if(r?.status)ctx.data.status=r.status
  if(msg)toast(msg)
  redrawSidebar();ctx.onChange?.()
}
// Shown at once, saved behind: the change appears immediately and is replaced by the server's answer.
async function optimistic(apply,request,msg){
  const before=structuredClone(ctx.data.threads),code=ctx.code
  apply(ctx.data.threads);redrawSidebar()
  try{const r=await request();if(ctx?.code===code)reviewed(r,msg)}
  catch(err){if(ctx?.code===code){ctx.data.threads=before;redrawSidebar()};throw err}
}

// ---------- dialogs ----------
function versionsDrawer(){
  const {data}=ctx,role=data.role,current=data.versions.at(-1)?.n
  drawer('<div class="line"><h2>Versions of '+E(ctx.code)+'</h2><button type="button" data-close-drawer aria-label="Close">✕</button></div><ul class="versionlist">'
    +[...data.versions].reverse().map(x=>'<li><div><strong>v'+x.n+(x.n===current?' · current':'')+'</strong><small>'+E(x.actor_name)+' · '+E(x.source)+' · '+fmtTime(x.created_at)+'</small>'+(x.note?'<p>'+E(x.note)+'</p>':'')+'</div><div class="rowbtns">'
      +'<button type="button" class="sm" data-view-version="'+x.n+'">View</button>'+(x.n!==current&&(role==='owner'||role==='editor')?'<button type="button" class="sm" data-restore="'+x.n+'" title="Make a new version from this one">Restore</button>':'')+'</div></li>').join('')+'</ul>')
}
async function sourcesDialog(){
  const {data}=ctx,v=data.version,owner=data.role==='owner'
  const row=(r,remove)=>'<li><span>'+E(r.name)+' <small class="muted">'+E([r.type,r.version&&'v'+r.version].filter(Boolean).join(' · '))+'</small></span>'+(remove&&owner?'<button type="button" class="textbtn" data-doc-res-remove="'+r.id+'">Remove for this document</button>':'')+'</li>'
  let add=''
  if(owner){
    const [s,t]=await Promise.all(['source','template'].map(category=>call('resource.list',{input:{category}})))
    const have=new Set(data.resources.map(r=>r.id)),candidates=[...s.resources,...t.resources].filter(r=>!have.has(r.id))
    if(candidates.length)add='<div class="rowbtns"><select id="docresadd" aria-label="Add a source or template">'+options(candidates.map(r=>[r.id,r.name+(r.version?' v'+r.version:'')]))+'</select><button type="button" class="btn" data-doc-res-add>Add for this document</button></div>'
  }
  modal('<div class="modalhead"><div><h2 id="overlaytitle">Sources and templates · '+E(data.document.name)+'</h2></div><button type="button" class="iconbtn" data-back-reader aria-label="Back">'+icon('close')+'</button></div>'
    +'<div class="modalbody pad">'+(v?'<h3>Used in this version (v'+v.n+')</h3><p class="note">A fixed record of what was used when this version was made.</p><ul class="reslist">'+(v.resources.map(r=>row(r,false)).join('')||'<li class="muted">None recorded</li>')+'</ul>':'')
    +'<h3>For the next run</h3><p class="note">Starts from the project’s sources and templates. Changes here apply to this document only.</p><ul class="reslist">'+(data.resources.map(r=>row(r,true)).join('')||'<li class="muted">None</li>')+'</ul>'+add
    +'<div class="rowbtns"><button type="button" class="btn" data-back-reader>Back to the document</button></div></div>',{drawer:true})
}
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
  return 'Revise '+docNo(doc.id)+' '+doc.name+' ('+data.step.name+', '+ctx.code+') in TrialAgents CTIS'+(plan?' project '+plan.name:'')+' from my comments and replies. '
    +'Call get_ctis_step with project '+ctx.project+', deliverable '+ctx.code+' and revise: true'+(wc?', workspace_context '+wc:'')
    +'. It returns version '+v.n+', the open comments with my replies and any changed sources. Then save version '+(v.n+1)+' with only the changed sections and a one-line answer to each comment.'
}
function continueMessage(){
  const {data}=ctx,doc=data.document,plan=nav.state?.plan?.project,wc=window.ctisHost?.workspaceContext
  return 'I moved on past the open comments on '+docNo(doc.id)+' '+doc.name+' ('+data.step.name+', '+ctx.code+') in TrialAgents CTIS'+(plan?' project '+plan.name:'')+'; they stay open. '
    +'Continue the plan: call get_ctis_step with project '+ctx.project+(wc?' and workspace_context '+wc:'')+', without a deliverable, and generate the next document it returns.'
}
document.addEventListener('click',async e=>{
  if(!ctx)return
  const b=e.target.closest('button,a,.para');if(!b||!b.closest('#overlay,#drawer'))return
  const d=b.dataset
  try{
    if(b.classList.contains('para')){
      // Releasing a text selection is not a click on the section: keep the selection for the Comment button.
      const sel=getSelection();if(sel&&!sel.isCollapsed)return
      if(ctx.section===d.section)return
      ctx.section=d.section;ctx.focus=null
      document.querySelectorAll('#overlay .para.activePara').forEach(x=>x.classList.remove('activePara'));b.classList.add('activePara')
      const slot=$('#source-slot');if(slot)slot.innerHTML=evidence()
      return
    }
    if(d.closeReader!==undefined)return closeModal()
    if(d.backReader!==undefined)return draw()
    if(d.goto){ctx.code=d.goto;ctx.n=undefined;history.replaceState(null,'','/?project='+ctx.project+'&deliverable='+d.goto);return load()}
    if(d.focusThread){const t=ctx.data.threads.find(x=>x.number===+d.focusThread);ctx.focus=t.number;ctx.section=t.anchor?.section??ctx.section;redrawSidebar()
      document.querySelectorAll('#overlay .para.activePara').forEach(x=>x.classList.remove('activePara'))
      const sec=$('.para[data-section="'+CSS.escape(ctx.section??'')+'"]');sec?.classList.add('activePara');sec?.scrollIntoView({block:'nearest'})
      $('[data-thread="'+t.number+'"]')?.scrollIntoView({block:'nearest'});return}
    if(d.newThread!==undefined){ctx.compose={};return redrawSidebar()}
    if(d.cancelCompose!==undefined){ctx.compose=null;return redrawSidebar()}
    if(d.history!==undefined){ctx.history=!ctx.history;return redrawSidebar()}
    if(d.edit){ctx.editing={kind:d.edit,id:d.id};redrawSidebar();$('[data-edit-form] textarea')?.focus();return}
    if(d.cancelEdit!==undefined){ctx.editing=null;return redrawSidebar()}
    if(d.resolve){const number=+d.resolve
      return await optimistic(ts=>{const t=ts.find(x=>x.number===number);t.status='resolved'},()=>write('thread.resolve',{project:ctx.project,input:{deliverable:ctx.code,number}}),'Resolved #'+number)}
    if(d.reopen){const number=+d.reopen
      return await optimistic(ts=>{const t=ts.find(x=>x.number===number);t.status='open'},()=>write('thread.reopen',{project:ctx.project,input:{deliverable:ctx.code,number}}),'Reopened #'+number)}
    if(d.continue!==undefined){
      await write('continue.set',{project:ctx.project,input:{deliverable:ctx.code,n:ctx.data.version.n}})
      // Inside an assistant, moving on also asks it for the next document of the plan.
      if(host!=='browser'){const msg=continueMessage();await changed();return askAssistant(msg)}
      return changed('The next step can run. The issues here stay open.')
    }
    if(d.undoContinue!==undefined)return write('continue.undo',{project:ctx.project,input:{deliverable:ctx.code}}).then(()=>changed('Continue undone'))
    if(d.approve)return write('approval.create',{project:ctx.project,input:{deliverable:ctx.code,n:+d.approve}}).then(()=>changed('Final document approved'))
    if(d.versions!==undefined)return versionsDrawer()
    if(d.viewVersion){closeDrawer();ctx.n=+d.viewVersion;return load()}
    if(d.restore){closeDrawer();return write('version.restore',{project:ctx.project,input:{deliverable:ctx.code,n:+d.restore,base:ctx.data.versions.at(-1).n}}).then(()=>changed('Restored as a new version'))}
    if(d.docSources!==undefined)return sourcesDialog()
    if(d.docResRemove)return write('document.resources.set',{project:ctx.project,input:{document:ctx.data.document.id,remove:[d.docResRemove]}}).then(async()=>{await load();sourcesDialog()})
    if(d.docResAdd!==undefined)return write('document.resources.set',{project:ctx.project,input:{document:ctx.data.document.id,add:[$('#docresadd').value]}}).then(async()=>{await load();sourcesDialog()})
    if(d.invite!==undefined){
      if(host==='chatgpt'){
        const query=new URLSearchParams({project:ctx.project,deliverable:ctx.code,action:'invite'})
        return await window.ctisHost.openLink('https://ctis.trialagents.com/?'+query)
      }
      return inviteDialog()
    }
    if(d.revise!==undefined&&host!=='browser'){
      // Replies still being typed are saved first, so the assistant reads them.
      const n=ctx.data.version.n
      for(const [number,text] of Object.entries(ctx.drafts).filter(([,t])=>t.trim())){
        reviewed(await write('thread.reply',{project:ctx.project,input:{deliverable:ctx.code,number:+number,text:text.trim()}}));delete ctx.drafts[number]}
      await askAssistant(reviseMessage());ctx.sent=n
      const bar=$('#reader-bottom');if(bar)bar.innerHTML=bottom()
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
    if(!ctx)return
    const sel=getSelection(),bar=$('#selection-toolbar');if(!bar)return
    const node=sel.rangeCount&&!sel.isCollapsed?sel.getRangeAt(0).commonAncestorContainer:null
    const el=node&&(node.nodeType===1?node:node.parentElement),paper=el?.closest('.paper')
    const quote=sel.toString().replace(/\s+/g,' ').trim()
    if(!paper||!quote||!ctx.data.role||!ctx.data.version){bar.hidden=true;ctx.picked=null;return}
    const start=sel.anchorNode&&(sel.anchorNode.nodeType===1?sel.anchorNode:sel.anchorNode.parentElement)
    ctx.picked={quote:quote.slice(0,2000),section:(el.closest('.para')??start?.closest('.para'))?.dataset.section}
    const r=sel.getRangeAt(0).getBoundingClientRect(),box=$('#dialog-content').getBoundingClientRect()
    bar.style.position='absolute';bar.style.left=Math.max(8,r.left-box.left)+'px';bar.style.top=(r.bottom-box.top+6)+'px';bar.hidden=false
  })
})
// The Comment button must not take the selection away when pressed.
document.addEventListener('mousedown',e=>{if(ctx&&e.target.closest?.('#selection-toolbar'))e.preventDefault()},true)
document.addEventListener('input',e=>{
  const f=e.target.closest?.('[data-reply-form]');if(!ctx||!f)return
  ctx.drafts[f.dataset.replyForm]=e.target.value
  e.target.style.height='auto';e.target.style.height=Math.min(e.target.scrollHeight,160)+'px'
})
// Enter sends a reply; Shift+Enter starts a new line.
document.addEventListener('keydown',e=>{
  const f=e.target.closest?.('[data-reply-form]');if(!ctx||!f||e.key!=='Enter'||e.shiftKey||e.isComposing)return
  e.preventDefault();f.requestSubmit()
})
document.addEventListener('submit',async e=>{
  if(!ctx)return
  const form=e.target
  if(form.dataset.replyForm){
    e.preventDefault()
    const number=+form.dataset.replyForm,text=form.text.value.trim();if(!text)return
    delete ctx.drafts[number]
    try{await optimistic(ts=>ts.find(x=>x.number===number).replies.push({text,by:me(),pending:true}),
      ()=>write('thread.reply',{project:ctx.project,input:{deliverable:ctx.code,number,text}}),'Reply added')}
    catch(err){ctx.drafts[number]=text;redrawSidebar();toast(err.message)}
    return
  }
  if(form.dataset.editForm){
    e.preventDefault()
    const text=form.text.value.trim(),[number,reply]=String(form.dataset.id).split(':').map(Number);if(!text)return
    ctx.editing=null
    try{
      if(form.dataset.editForm==='comment')await optimistic(ts=>{const t=ts.find(x=>x.number===number);t.text=text;t.edited_at=new Date().toISOString()},
        ()=>write('comment.edit',{project:ctx.project,input:{deliverable:ctx.code,number,text}}),'Comment updated')
      else await optimistic(ts=>{const r=ts.find(x=>x.number===number).replies.find(x=>x.id===reply);r.text=text;r.edited_at=new Date().toISOString()},
        ()=>write('reply.edit',{project:ctx.project,input:{deliverable:ctx.code,number,reply,text}}),'Reply updated')
    }catch(err){toast(err.message)}
    return
  }
  if(form.id==='threadform'){
    e.preventDefault()
    const text=form.text.value.trim(),c=ctx.compose??{},v=ctx.data.version
    const anchor={...(c.section?{section:c.section}:{}),...(c.quote?{quote:c.quote}:{})}
    const next=Math.max(0,...ctx.data.threads.map(t=>t.number))+1
    ctx.compose=null
    try{await optimistic(ts=>ts.push({number:next,kind:'comment',category:'comment',version_n:v.n,anchor,text,status:'open',actor_name:me(),source:'web',replies:[],mine:true,pending:true}),
      ()=>write('comment.create',{project:ctx.project,input:{deliverable:ctx.code,version:v.n,text,anchor}}),'Comment added')}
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
