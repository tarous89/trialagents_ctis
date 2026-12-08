// RED-1..RED-6: the redacted version for publication, in the document view. The board's "Redacted vN" cell opens it
// (RED-1). The main area renders the redacted Word file; the sidebar has the Redactions list (term, category and place;
// RED-2), which only people who can read the unredacted final version receive (RED-4), and the team's comments on the
// redaction, which Revise sends to the assistant with the redaction request (RED-3). Out of date: the terms of this
// version are offered again for the new final version (RED-6).
import {call,write,redactedUrl} from './api.js'
import {E,$,icon,host,toast,modal,closeModal,askAssistant,docNo,plural,fmtTime} from './ui.js'
import {renderAsync} from 'docx-preview'
import {nav} from './nav.js'

// {project, document, n, data, tab, picked, onChange}
let rv=null
const categoryLabel={name:'Name',signature:'Signature',email:'Email',phone:'Phone',address:'Address',date_of_birth:'Date of birth',identifier:'Identifier',company:'Company',other:'Other'}

export async function openRedaction(project,document,n,{onChange}={}){
  rv={project,document,n,onChange,tab:'redactions'}
  frame('<p class="muted">Loading the redacted version…</p>')
  await load()
}
async function load(){
  const c=rv
  try{c.data=await call('redaction.read',{project:c.project,input:{document:c.document,...(c.n?{n:c.n}:{}),file:true}})}
  catch(e){if(rv===c)frame('<div class="noteBox warning" role="alert" data-read-failed>'+icon('info')+' The redacted version could not be loaded: '+E(e.message)+' <button type="button" class="btn" data-red-retry>'+icon('redo')+' Retry</button></div>');return}
  if(rv!==c)return
  if(!c.data.terms&&c.tab==='redactions'&&c.data.terms_refused)c.tab='redactions'
  draw()
}
function frame(body){
  const plan=nav.state?.plan,doc=plan?.documents?.find(d=>d.id===rv.document)
  modal('<div class="modalhead"><div><h2 id="overlaytitle">'+E(doc?.name??rv.document)+' <span class="titlecode">'+E(docNo(rv.document))+' · redacted</span></h2></div><button type="button" class="iconbtn" data-red-close aria-label="Close window">'+icon('close')+'</button></div>'
    +'<div class="modalbody"><div class="reviewLayout"><div class="readingSurface"><article class="paper">'+body+'</article></div><aside class="reviewSidebar"></aside></div></div>',{drawer:true,onClose:()=>{rv=null}})
}

function draw(){
  const d=rv.data,doc=d.document,st=d.status,out=st.status==='outdated'
  const picker=d.redactions.length>1?'<select class="versionpick" data-red-pick aria-label="Redacted version">'+[...d.redactions].reverse().map(x=>'<option value="'+x.n+'"'+(x.n===d.n?' selected':'')+'>Redacted '+E(x.version)+(x.n===d.redactions.at(-1).n?' (latest)':'')+'</option>').join('')+'</select>':''
  const open=d.comments.filter(x=>x.status==='open').length
  const acts=[
    d.can_redact?'<button type="button" class="btn'+(open?' primary':'')+'" data-red-revise title="Ask '+E(window.ctisHost?.name??'the assistant')+' to redo the redaction from the comments">'+icon('send')+' Revise'+(open?' <small class="btncount">'+plural(open,'comment')+'</small>':'')+'</button>':'',
    // December 2026: Download sits at the bottom, right of Revise; the main action unless comments are open or the
    // final document changed.
    d.file?'<a class="btn'+(open||d.offer?'':' primary')+'" href="'+redactedUrl(rv.project,doc.id,d.n)+'" title="Download the redacted file">'+icon('download')+' Download</a>':'',
    d.offer?'<button type="button" class="btn primary" data-red-again title="Redact the new final version with the '+plural(d.offer.terms,'term')+' of this one">'+icon('redo')+' Redact '+E(d.offer.final)+' with the same terms</button>':''].join('')
  modal('<div class="modalhead"><div><h2 id="overlaytitle">'+E(doc.name)+' <span class="titlecode">'+E(docNo(doc.id))+' · redacted</span></h2></div><button type="button" class="iconbtn" data-red-close aria-label="Close window">'+icon('close')+'</button></div>'
    +'<div class="modalbody" data-redaction-view><div class="readerToolbar"><div class="readertitle"><span class="state '+(out?'action':'isready')+'">'+(out?'Out of date':'Redacted')+'</span> <span>For publication · made from '+E(d.from.version)+(d.method==='supplied'?' · supplied by the sponsor':'')+'</span></div>'
    +'<div class="actions">'+picker+'</div></div>'
    +'<div class="reviewLayout"><div class="readingSurface">'+paper()+'</div><aside class="reviewSidebar" id="red-sidebar" aria-label="Redaction">'+sidebar()+'</aside></div>'
    +'<button type="button" class="selectionAction" id="red-selection" hidden aria-label="Comment on the selected text">'+icon('message')+' Comment</button>'
    +'<div class="readerBottom"><span>'+(out?'The final document changed after this redaction: redact the new final version before publishing.':'Redacted '+E(d.redactions.find(x=>x.n===d.n)?.version??'')+' by '+E(d.by)+' · '+fmtTime(d.at))+'</span><div class="actions">'+acts+'</div></div></div>',{drawer:true,onClose:()=>{rv=null}})
  void renderFile()
}
function paper(){
  const d=rv.data,doc=d.document
  const kicker='<div class="paperKicker"><span class="frag">'+E(docNo(doc.id))+' · '+E(doc.code||doc.id)+'</span><span>'+E(d.file?.name??'')+'</span></div>'
  if(d.file?.content_base64)return '<article class="paper docxpaper" aria-label="Redacted document">'+kicker+'<div class="docxbody" data-redacted aria-busy="true"><p class="muted">Opening the Word file…</p></div></article>'
  if(d.text!=null)return '<article class="paper" aria-label="Redacted document">'+kicker+'<div class="prose" data-redacted><pre class="redactedtext">'+E(d.text)+'</pre></div></article>'
  return '<article class="paper">'+kicker+'<div class="noteBox info">'+icon('info')+' '+(d.file?.mime==='application/pdf'?'A PDF: download it to read it.':'This redacted version has no file to show.')+'</div></article>'
}
async function renderFile(){
  const c=rv,box=$('[data-redacted][aria-busy]');if(!box||!c.data.file?.content_base64)return
  const node=document.createElement('div');node.className='docxrender'
  try{
    const bytes=Uint8Array.from(atob(c.data.file.content_base64),ch=>ch.charCodeAt(0))
    await renderAsync(bytes,node,node,{className:'docx',inWrapper:true,breakPages:true,ignoreFonts:true,useBase64URL:true,renderComments:false,renderChanges:false,experimental:true})
  }catch(e){if(rv===c)box.innerHTML='<div class="noteBox warning">'+icon('info')+' The Word file could not be shown here. Download it to read it.</div>';return}
  if(rv!==c||!box.isConnected)return
  box.replaceChildren(node);box.removeAttribute('aria-busy')
}

function sidebar(){
  const d=rv.data,tab=rv.tab,open=d.comments.filter(x=>x.status==='open').length
  const tabs='<div class="sidetabs" role="tablist">'+[['redactions','Redactions',d.terms?.length],['comments','Comments',open]].map(([id,label,n])=>'<button type="button" role="tab" data-red-tab="'+id+'" aria-selected="'+(tab===id)+'" class="'+(tab===id?'on':'')+'">'+label+(n?' <span>'+n+'</span>':'')+'</button>').join('')+'</div>'
  if(tab==='comments')return tabs+commentsTab()
  // RED-4: the list holds the redacted text; it is not sent to people who can read only the redacted file.
  if(d.terms_refused)return tabs+'<p class="nothreads" data-terms-refused>Only people who can read the final version see what was redacted.</p>'
  if(!d.terms.length)return tabs+'<p class="nothreads">'+(d.method==='supplied'?'The sponsor supplied this redacted version: its redactions are not listed.':'Nothing was redacted.')+'</p>'
  return tabs+'<p class="panelhint">Each text removed from '+E(d.from.version)+', with where it stood. Click one to go there.</p><ul class="redactionlist">'
    +d.terms.map((t,i)=>'<li><button type="button" class="redterm" data-red-term="'+i+'"><b>'+E(t.text)+'</b><span class="sumchip">'+E(categoryLabel[t.category]??t.category)+'</span>'
      +(t.count!=null?'<small>'+plural(t.count,'place')+'</small>':'')+'</button>'
      +(t.places.length?'<div class="redplaces">'+t.places.map(p=>'<button type="button" class="link" data-red-place="'+E(p.section)+'">'+E(p.heading||p.section)+'</button>').join(' · ')+'</div>':'')+(t.reason?'<p class="muted">'+E(t.reason)+'</p>':'')+'</li>').join('')+'</ul>'
}
function commentsTab(){
  const d=rv.data,mine=d.comments.filter(x=>x.n===d.n||x.status==='open')
  return '<form class="railform" id="red-commentform"><label class="field" for="red-comment">'+(rv.picked?'Comment on the selected text':'Comment on the redaction')+'</label>'+(rv.picked?'<q class="selectedquote">'+E(rv.picked)+'</q>':'')
    +'<textarea id="red-comment" name="text" required maxlength="4000" rows="3" placeholder="What should be redacted, or kept?"></textarea><div class="editbtns"><button class="btn primary sm">'+icon('send')+' Comment</button></div></form>'
    +'<p class="panelhint">'+(d.can_redact?'Revise sends these comments to the assistant with the redaction request.':'An editor asks the assistant to redo the redaction from these comments.')+'</p>'
    +(mine.length?[...mine].reverse().map(x=>'<article class="threadcard usercomment"><div class="threadHead"><div><b>'+E(x.actor_name)+'</b><div class="threadKind">'+(x.status==='answered'?'Answered in the next redacted version':'Open')+'</div></div></div>'
      +(x.quote?'<q class="selectedquote">'+E(x.quote)+'</q>':'')+'<p>'+E(x.text)+'</p><div class="threadFoot"><span>'+fmtTime(x.created_at)+'</span></div></article>').join('')
      :'<p class="nothreads">No comments on this redaction.</p>')
}
function scrollToSection(id){
  const el=document.getElementById('_ctis_'+id)
  const p=el?.closest('p,h1,h2,h3,h4,li,td')??el
  if(!p)return toast('That section is not in the redacted file.')
  p.scrollIntoView({block:'center',behavior:'smooth'})
  document.querySelectorAll('[data-redacted] .redfocus').forEach(x=>x.classList.remove('redfocus'));p.classList.add('redfocus')
}
function reviseMessage(){
  const d=rv.data,doc=d.document,plan=nav.state?.plan?.project,wc=window.ctisHost?.workspaceContext
  const open=d.comments.filter(x=>x.status==='open')
  return 'Redo the redacted version of '+docNo(doc.id)+' '+doc.name+' in TrialAgents CTIS'+(plan?' project '+plan.name:'')+' (project '+rv.project+'): call get_ctis_step with redaction '+doc.id+(wc?' and workspace_context '+wc:'')
    +', apply the team\'s comments it lists ('+plural(open.length,'comment')+'), then save_ctis action save_redaction.'
    +' If a call says to open the workspace first, call open_ctis with project '+rv.project+' and repeat the call yourself.'
}

document.addEventListener('click',async e=>{
  if(!rv)return
  const b=e.target.closest?.('button,a');if(!b||!b.closest('#overlay'))return
  const d=b.dataset
  try{
    if(d.redClose!==undefined){closeModal();return}
    if(d.redRetry!==undefined){frame('<p class="muted">Loading the redacted version…</p>');return load()}
    if(d.redTab){rv.tab=d.redTab;$('#red-sidebar').innerHTML=sidebar();return}
    if(d.redPlace)return scrollToSection(d.redPlace)
    if(d.redTerm!==undefined){const t=rv.data.terms[+d.redTerm];if(t?.places[0])scrollToSection(t.places[0].section);return}
    if(b.id==='red-selection'){b.hidden=true;rv.tab='comments';$('#red-sidebar').innerHTML=sidebar();$('#red-comment')?.focus();return}
    if(d.redRevise!==undefined){
      if(host==='browser')return toast('Ask Claude or ChatGPT to redo the redaction: it reads these comments with the redaction request.')
      return await askAssistant(reviseMessage())
    }
    if(d.redAgain!==undefined){
      const x=rv.data;b.disabled=true
      const r=await write('redaction.save',{project:rv.project,input:{document:x.document.id,terms:x.terms.map(t=>({text:t.text,category:t.category,reason:t.reason??''})),...(x.method==='pdf_pages_as_images'?{pdf_method:'pages_as_images'}:{})}})
      toast('Redacted '+x.offer.final+(r.not_found?.length?' · not found in the new version: '+r.not_found.join(', '):''))
      rv.n=r.n;rv.onChange?.();return load()
    }
  }catch(err){toast(err.message)}
})
document.addEventListener('change',e=>{
  const pick=rv&&e.target.closest?.('[data-red-pick]');if(!pick)return
  rv.n=+pick.value;void load()
})
// A selection in the redacted file starts a comment quoting it.
document.addEventListener('mouseup',e=>{
  if(!rv?.data||e.target.closest?.('#red-selection'))return
  setTimeout(()=>{
    const sel=getSelection(),bar=$('#red-selection');if(!bar||!rv)return
    const node=sel.rangeCount&&!sel.isCollapsed?sel.getRangeAt(0).commonAncestorContainer:null
    const el=node&&(node.nodeType===1?node:node.parentElement),quote=sel.toString().replace(/\s+/g,' ').trim()
    if(!el?.closest('[data-redacted]')||!quote){bar.hidden=true;return}
    rv.picked=quote.slice(0,2000)
    const r=sel.getRangeAt(0).getBoundingClientRect(),box=$('#dialog-content').getBoundingClientRect()
    bar.style.position='absolute';bar.style.left=Math.max(8,r.left-box.left)+'px';bar.style.top=(r.bottom-box.top+6)+'px';bar.hidden=false
  })
})
document.addEventListener('mousedown',e=>{if(rv&&e.target.closest?.('#red-selection'))e.preventDefault()},true)
document.addEventListener('submit',async e=>{
  if(!rv||e.target.id!=='red-commentform')return
  e.preventDefault()
  const form=e.target,text=form.text.value.trim(),c=rv;if(!text)return
  form.querySelector('button').disabled=true
  try{
    const r=await write('redaction.comment',{project:c.project,input:{document:c.data.document.id,n:c.data.n,text,...(c.picked?{quote:c.picked}:{})}})
    if(rv!==c)return
    c.data.comments=r.comments;c.picked=null;$('#red-sidebar').innerHTML=sidebar();toast('Comment added')
  }catch(err){toast(err.message);form.querySelector('button').disabled=false}
},true)
