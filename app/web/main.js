// TrialAgents CTIS browser app: navigation, Projects and the document plan.
import {call,write,exportUrl,deviationUrl} from './api.js'
import {E,$,all,icon,railIcon,host,ctry,countryName,languageName,fmtDate,plural,statusLabel,statusClass,finalLabel,finalClass,categories,tone,
  toast,modal,closeModal,drawer,closeDrawer,field,options,formData,memberStates,assistantOnly,initials,askAssistant,docNo} from './ui.js'
import {marks,pencil,dupIcon} from './icons.js'
import {openDeliverable,prefetchDeliverable,readerOpen,refreshReader} from './reader.js'
import {openRedaction} from './redaction-view.js'
import {registryPage,registryEvents,registrySubmit} from './registry.js'
import {settingsPage,settingsEvents,settingsSubmit,mountAccountFrame} from './settings.js'
import {nav} from './nav.js'

export const state={view:'projects',project:null,deliverable:null,section:'Personal',filters:{},account:null,plan:null}
const assistantUrl={Claude:'https://ctis.trialagents.com/connectors#claude',ChatGPT:'https://chatgpt.com/plugins/plugin_asdk_app_6b1882e00ca48191a6ce0adde48d9b89'}
const stepCodes={draft:'Draft',checklist:'Checklist',qc:'Source QC',style:'Style',team:'Team review',guide:'Internal guidelines',custom:'Custom step'}

// ---------- navigation ----------
function readUrl(){
  const q=new URLSearchParams(location.search)
  state.project=q.get('project');state.deliverable=q.get('deliverable')
  state.view=state.project?'plan':['sources','templates','settings'].includes(q.get('tab'))?q.get('tab'):'projects'
  if(q.get('section'))state.section=q.get('section')
}
// fresh: redraw the plan even when it is already on screen (an assistant's save says where to go and what changed).
export function go(view,{project=null,deliverable=null,section,replace=false,fresh=false}={}){
  // Opening or closing a document of the plan on screen does not reload the plan behind it: one request, not two
  // (inside an assistant every request travels through the host, so each one counts).
  const samePlan=!fresh&&view==='plan'&&state.view==='plan'&&project&&state.project===project&&state.plan?.project?.id===project&&!!$('#planpage')
  state.view=view;state.project=project;state.deliverable=deliverable;if(section)state.section=section
  const q=new URLSearchParams()
  if(project)q.set('project',project);if(deliverable)q.set('deliverable',deliverable)
  if(!project&&view!=='projects')q.set('tab',view);if(view==='settings')q.set('section',state.section)
  if(host==='browser')history[replace?'replaceState':'pushState'](null,'','/'+(q.size?'?'+q:''))
  if(samePlan){if(deliverable&&!readerOpen(project,deliverable))openReader();return Promise.resolve()}
  return render()
}
window.addEventListener('popstate',()=>{readUrl();render()})

function shell(){
  $('#assistant-actions').innerHTML=host==='browser'
    ?['Claude','ChatGPT'].map(n=>'<a class="assistant-link" href="'+assistantUrl[n]+'" target="_blank" rel="noopener" title="Get TrialAgents CTIS in '+n+'">'+marks[n]+'<span>Open in '+n+'</span></a>').join('')
    :'<button type="button" class="assistant-link" data-open-app title="Open this workspace in TrialAgents CTIS">Open TrialAgents app ↗</button>'
  const a=state.account,tab=k=>'<button type="button" data-tab="'+k.toLowerCase()+'" class="'+((state.view===k.toLowerCase()||(k==='Projects'&&state.view==='plan'))?'active':'')+'" aria-label="'+k+'" title="'+k+'">'+railIcon(k)+'<span>'+k+'</span></button>'
  $('#rail').innerHTML='<nav class="rail-nav" aria-label="Workspace">'+['Projects','Sources','Templates'].map(tab).join('')+'</nav>'+tab('Settings')
    +(a?'<button type="button" class="rail-account" data-tab="settings" title="Your profile and sign-in"><span class="avatar-rail">'+E(initials(a.name))+'</span><span><strong>'+E(a.name)+'</strong><small>'+E(a.email)+'</small></span></button>':'')
}

// Only the latest render writes the page: a slower earlier one (for example the project list while a save's result
// opens the plan) must not replace it when it finishes.
let renderSeq=0
export async function render(){
  const seq=++renderSeq,current=()=>seq===renderSeq
  shell()
  const page=$('#page')
  try{
    // The plan lives in its own .ctis container, outside the .pl page styles (as in the prototype).
    const view=state.view
    // The document opens while the plan behind it loads (two requests at once, not one after the other).
    if(view==='plan'&&state.deliverable)openReader()
    const html=view==='plan'?'<div id="planpage" class="ctis">'+await planPage()+'</div>'
      :view==='sources'||view==='templates'?await registryPage(view==='sources'?'source':'template',state)
      :view==='settings'?await settingsPage(state):await projectsPage()
    if(!current())return
    page.innerHTML=html
    if(view==='settings')mountAccountFrame()
    page.className=state.view==='plan'?'':'pl'
  }catch(e){
    if(!current())return
    page.innerHTML='<section class="panel empty-panel"><h2>'+(e.status===404?'Not found':e.status===401?'Sign in':'Something went wrong')+'</h2><p>'+E(e.message)+'</p><p><button type="button" class="link" data-tab="projects">Back to projects</button></p></section>'
  }
}

function openReader(){
  const project=state.project
  openDeliverable(project,state.deliverable,{onChange:()=>refreshPlan(project),onClose:()=>go('plan',{project,replace:true})}).catch(e=>toast(e.message))
}
// After a change in an open document: only the plan behind it is redrawn; the document stays as it is.
// One refresh at a time; a change during a refresh runs one more afterwards, so the plan ends up current.
let refreshing=null,again=false
export function refreshPlan(project=state.project){
  if(refreshing){again=true;return refreshing}
  refreshing=(async()=>{
    do{
      again=false
      try{
        const html=await planPage()
        const page=$('#planpage')
        if(state.view==='plan'&&state.project===project&&page)page.innerHTML=html
      }catch{/* the next render shows it */}
    }while(again)
    refreshing=null
  })()
  return refreshing
}

// ---------- Projects ----------
async function projectsPage(){
  const {projects,shared,archived=[],stamp}=await call('project.list')
  noteStamp('',stamp);watch.known??=new Set(projects.map(p=>p.id))
  const docs=projects.reduce((n,p)=>n+p.documents,0),approved=projects.reduce((n,p)=>n+p.approved,0),action=projects.reduce((n,p)=>n+p.need_action,0)
  const track=p=>'<span class="mini-track" aria-hidden="true">'+Array.from({length:10},(_,i)=>'<i class="'+(p.documents&&i<Math.round(10*p.approved/p.documents)?'past':'')+'"></i>').join('')+'</span>'
  const row=p=>'<tr><td><button type="button" class="link" data-project="'+p.id+'">'+E(p.name)+'</button><small class="sub">'+E([p.code,p.sponsor].filter(Boolean).join(' · '))+'</small></td>'
    +'<td>'+(p.countries.map(ctry).join(' ')||'<span class="muted">—</span>')+'</td>'
    +'<td>'+(p.documents?p.approved+' of '+p.documents+track(p):'<span class="muted">No plan yet</span>')+'</td>'
    +'<td>'+(p.need_action?'<span class="tag warn">'+plural(p.need_action,'document')+'</span>':'<span class="muted">—</span>')+'</td>'
    +'<td>'+p.resources+'</td><td>'+fmtDate(p.updated_at)+'</td>'
    +'<td><span class="rowactions"><button type="button" class="edit-action" data-edit-project="'+p.id+'" aria-label="Edit '+E(p.name)+'" title="Edit details">'+pencil+'</button><button type="button" class="edit-action" data-duplicate-project="'+p.id+'" aria-label="Duplicate '+E(p.name)+'" title="Duplicate: copies the details, sources, templates and plan, without deliverables">'+dupIcon+'</button>'
    +('<button type="button" class="edit-action" data-archive-project="'+p.id+'" aria-label="Archive '+E(p.name)+'" title="Archive: hides the project; restore it any time from Show archived projects">'+icon('archive')+'</button>')+'</span></td></tr>'
  const access=a=>a.map(g=>(g.role==='editor'?'Can edit':'Can comment')+'<small class="sub">'+E(g.scope==='project'?'Whole project':g.scope==='document'?g.document_name??g.document:(g.document_name??g.document)+' · '+g.step)+'</small>').join('')
  const sharedRow=p=>'<tr><td><button type="button" class="link" data-project="'+p.id+'" title="Open what was shared with you">'+E(p.name)+'</button><small class="sub">'+E(p.code)+'</small></td><td>'+E(p.owner_name)+'</td><td>'+access(p.access)+'</td><td>'+fmtDate(p.access[0]?.since)+'</td></tr>'
  return '<div class="title"><h1>Projects</h1><div><button type="button" class="primary" data-new-project title="Projects start in Claude or ChatGPT">＋ New project</button></div></div>'
    +'<div class="strip"><div class="card" style="--c:#3354ac"><small>Active projects</small><strong>'+projects.length+'</strong></div><div class="card" style="--c:#077862"><small>Final documents approved</small><strong>'+approved+' / '+docs+'</strong></div><div class="card" style="--c:#cd6835"><small>Documents needing action</small><strong>'+action+'</strong></div></div>'
    +'<section class="panel"><h2>Projects</h2>'+(projects.length?'<div class="scroll"><table><thead><tr><th>Project</th><th>Countries</th><th>Final documents</th><th>Needs action</th><th>Sources</th><th>Updated</th><th></th></tr></thead><tbody>'+projects.map(row).join('')+'</tbody></table></div>'
      :'<div class="pad"><p>No projects yet. Ask Claude or ChatGPT to prepare a CTIS submission: the assistant plans the documents with the TrialAgents planning checklists and saves the project here.</p><p class="prompt">“Prepare a CTIS initial application for our study in Germany and Spain.”</p></div>')+'</section>'
    +archivedBlock(archived)
    +(shared.length?'<section class="panel"><h2>Shared with you</h2><div class="scroll"><table><thead><tr><th>Project</th><th>Shared by</th><th>Access</th><th>Since</th></tr></thead><tbody>'+shared.map(sharedRow).join('')+'</tbody></table></div></section>':'')
}

// Action needed: open findings or comments, a final document to approve, a redacted version to make, or input from others.
// BOARD-1: what needs a person is on the final column: a version to review, a run that stopped, a file to supply.
const actionNeeded=d=>['ready_for_review','paused','failed','needs_source','to_be_supplied'].includes(d.final.status)||!!d.final.outdated?.length
  ||['ready','outdated'].includes(d.redaction?.status)||['ready','outdated'].includes(d.deviation?.status)||!!d.submission_note

// Archived projects: hidden by default, shown on request, each with Restore.
function archivedBlock(archived){
  if(!archived.length)return ''
  const open=!!state.showArchived
  return '<div class="archivedline"><button type="button" class="link" data-toggle-archived>'+(open?'Hide':'Show')+' archived projects ('+archived.length+')</button></div>'
    +(open?'<section class="panel archived"><h2>Archived projects</h2><div class="scroll"><table><thead><tr><th>Project</th><th>Countries</th><th>Archived</th><th></th></tr></thead><tbody>'
      +archived.map(p=>'<tr><td><strong>'+E(p.name)+'</strong><small class="sub">'+E([p.code,p.sponsor].filter(Boolean).join(' · '))+'</small></td><td>'+(p.countries.map(ctry).join(' ')||'<span class="muted">—</span>')+'</td><td>'+fmtDate(p.archived_at)+'</td>'
        +'<td><button type="button" class="btn sm" data-restore-project="'+p.id+'">Restore</button></td></tr>').join('')+'</tbody></table></div></section>':'')
}

function newProjectDialog(){
  modal('<div class="modalhead"><div><h2 id="overlaytitle">Start a project in your assistant</h2></div><button type="button" class="iconbtn" data-close aria-label="Close">'+icon('close')+'</button></div>'
    +'<div class="modalbody pad"><p>New projects are created in Claude or ChatGPT. The assistant reads your protocol, uses the TrialAgents planning checklists for each country, and saves the plan. It then appears here in Projects for you and your team to review.</p>'
    +'<p class="prompt">“Start a new TrialAgents CTIS project for our study EX-102 in France and Italy.”</p>'
    +'<div class="rowbtns">'+['Claude','ChatGPT'].map(n=>'<a class="btn primary" href="'+assistantUrl[n]+'" target="_blank" rel="noopener">'+marks[n]+' Continue in '+n+'</a>').join(' ')+'</div></div>')
}

async function projectDrawer(id){
  const plan=await call('project.read',{project:id}),p=plan.project
  const [sources,templates]=await Promise.all(['source','template'].map(category=>call('resource.list',{input:{category}})))
  const used=new Set((plan.resources??[]).map(r=>r.id))
  const res=[...sources.resources,...templates.resources]
  drawer('<form id="projectform" data-id="'+p.id+'" data-revision="'+p.revision+'"><div class="line"><h2>Project details</h2><button type="button" data-close-drawer aria-label="Close">✕</button></div>'
    +field('Project name *','<input name="name" required maxlength="200" value="'+E(p.name)+'">')
    +'<div class="grid">'+field('Study code *','<input name="code" required maxlength="40" value="'+E(p.code)+'">')+field('Sponsor','<input name="sponsor" maxlength="200" value="'+E(p.sponsor)+'">')+'</div>'
    +'<div class="grid">'+field('Phase','<input name="phase" maxlength="40" value="'+E(p.phase)+'">')+field('Submission type','<input name="submission_type" maxlength="200" value="'+E(p.submission_type)+'" placeholder="Initial application">')+'</div>'
    +field('EU CT number','<input name="eu_ct_number" maxlength="40" value="'+E(p.eu_ct_number)+'" placeholder="e.g. 2026-512345-12-00">','Assigned by CTIS when the application is submitted.')
    +'<fieldset class="field"><legend>Member states</legend><div class="checkgrid">'+Object.entries(memberStates).map(([c,n])=>'<label class="chk"><input type="checkbox" name="countries" value="'+c+'"'+(p.countries.includes(c)?' checked':'')+'> '+E(n)+'</label>').join('')+'</div></fieldset>'
    +'<fieldset class="field"><legend>Sources and templates for the whole project</legend><p class="fieldnote">Used for every document. Choose sources for a single document in that document.</p>'
    +(res.length?'<div class="checklist">'+res.map(r=>'<label class="chk"><input type="checkbox" name="resources" value="'+r.id+'"'+(used.has(r.id)?' checked':'')+'> '+E(r.name)+' <small class="muted">'+E(r.type+(r.version?' · v'+r.version:''))+'</small></label>').join('')+'</div>':'<p class="muted">No sources or templates recorded yet.</p>')+'</fieldset>'
    +'<div class="rowbtns"><button class="primary">Save details</button><button type="button" data-close-drawer>Cancel</button></div></form>')
}
async function saveProject(form){
  const fd=new FormData(form),id=form.dataset.id,f=formData(form)
  const input={name:f.name,code:f.code,sponsor:f.sponsor,phase:f.phase,submission_type:f.submission_type,eu_ct_number:f.eu_ct_number,countries:fd.getAll('countries')}
  await write('project.update',{project:id,revision:Number(form.dataset.revision),input})
  await write('resources.set',{project:id,input:{resources:fd.getAll('resources')}})
  closeDrawer();toast('Project details saved');render()
}

function duplicateDialog(p){
  modal('<div class="modalhead"><div><h2 id="overlaytitle">Duplicate project</h2></div><button type="button" class="iconbtn" data-close aria-label="Close">'+icon('close')+'</button></div>'
    +'<form class="modalbody pad gearform" id="duplicateform" data-id="'+p.id+'"><p class="note">The copy keeps the details, sources and templates and the document plan. It starts without deliverables: no drafts, comments, approvals or sharing are copied.</p>'
    +field('Name of the copy','<input name="name" required maxlength="200" value="'+E(p.name+' – substantial modification')+'">')+field('Study code','<input name="code" required maxlength="40" value="'+E(p.code)+'">')
    +'<div class="rowbtns"><button class="btn primary">Duplicate</button><button type="button" class="btn" data-close>Cancel</button></div></form>')
}

// ---------- document plan ----------
async function planPage(){
  const plan=state.plan=await call('project.read',{project:state.project}),p=plan.project,owner=plan.role==='owner'
  noteStamp(p.id,plan.stamp)
  const f=state.filters[p.id]??={part:'',country:'',language:'',action:''}
  const head='<div class="pl planhead"><div class="title"><div class="titleblock"><span class="eyebrow">'+E(p.code)+'</span><h1>'+E(p.name)+'</h1><div class="facts">'
    +[p.sponsor&&'<span>'+E(p.sponsor)+'</span>',p.countries.length&&'<span class="ccodes">'+p.countries.map(ctry).join('')+'</span>',
      plan.resources&&'<span class="resfacts"><button type="button" class="link" data-tab="sources" data-filter-project="'+p.id+'">'+plural(plan.resources.filter(r=>r.category==='source').length,'source')+'</button><b aria-hidden="true">·</b><button type="button" class="link" data-tab="templates" data-filter-project="'+p.id+'">'+plural(plan.resources.filter(r=>r.category==='template').length,'template')+'</button></span>'].filter(Boolean).join('<b>·</b>')
    +'</div></div><div class="planbuttons">'+(owner?'<button type="button" data-edit-project="'+p.id+'">Project details</button>':'<span class="tag">'+(plan.role==='editor'?'Can edit':'Shared with you')+'</span>')+'</div></div></div>'
  const docs=plan.documents.filter(d=>(!f.part||d.part===f.part)&&(!f.country||d.country===f.country)&&(!f.language||d.language===f.language)&&(!f.action||actionNeeded(d)))
  // No plan yet: the same table with the default steps and no rows; it fills in as the plan is agreed in the chat.
  const empty=!plan.documents.length
  const steps=plan.steps.length?plan.steps:[{id:'DR',name:'Draft'},{id:'CL',name:'Checklist'},{id:'QC',name:'Source QC'},{id:'ST',name:'Style'}]
  const canUse=plan.role==='owner'||plan.role==='editor'
  const who=host==='browser'?'Claude or ChatGPT':window.ctisHost?.name??'the assistant',asker=host==='browser'?'Claude or ChatGPT':who
  // Round 10 (December 2026): Must be supplied replaces Not applicable, which read as "not needed".
  const sponsorTip='This document can\u2019t be generated and must be supplied by the sponsor or a third party. Upload it under Sources or give it to '+asker+'.'
  const stepName=id=>steps.find(s=>s.id===id)?.name??id
  // BOARD-1, BOARD-3: a step cell only shows where the document's run stands (Not started, Running, Done vN). The row
  // opens the document's latest version; the checkpoints of every run open from History in the document.
  const cell=(d,c)=>{
    if(c.status==='not_applicable')return '<td class="workcell"><span class="state na" title="Not part of the plan for this document">Not applicable</span></td>'
    const label=statusLabel[c.status]??c.status,v=c.status==='done'&&c.run?' <span class="vtag">v'+c.run+'</span>':''
    // December 2026: a step done by a person, on the final version; it is marked done in the document.
    const tip=c.person?(c.status==='done'?'Done by '+(c.by||'a person')+' on '+fmtDate(c.at)+(c.note?': '+c.note:'')+' (v'+c.run+').':c.status==='to_do'?'Done by a person on v'+c.run+'. Open the document and click Mark '+stepName(c.step)+' done.':'Done by a person once the final version is ready.')
      :c.status==='not_started'?notStartedTip(d,c):c.status==='running'?who+' is working on this step now.':stepName(c.step)+' of v'+c.run+'. Its checkpoint opens from History in the document.'
    return '<td class="workcell"><span class="stepcell tipcell" tabindex="0" data-step-cell="'+c.deliverable+'" aria-label="'+E(stepName(c.step)+': '+label+(c.run&&c.status==='done'?' v'+c.run:'')+'. '+tip)+'" data-tip="'+E(tip)+'"><span class="state '+statusClass[c.status]+'">'+label+v+'</span></span></td>'
  }
  const notStartedTip=(d,c)=>{
    const cells=d.cells.filter(x=>x.status!=='not_applicable'&&!x.person),i=cells.indexOf(c),prev=cells[i-1]
    if(d.final.status==='needs_source')return 'Needs '+docNo(d.final.source)+', which the sponsor has not supplied yet.'
    if(prev&&prev.status!=='done')return 'Runs after '+stepName(prev.step)+'.'
    if(i===0&&d.reference&&!d.reference.approved)return 'Adapted from '+docNo(d.reference.document)+', which is not approved yet: '+who+' goes ahead with its current version and says so in a comment.'
    return i===0?'Ask '+who+' to generate this document.':'Runs after '+stepName(prev.step)+'.'
  }
  // BOARD-5, BOARD-6: a supplied document and a document decided as not required have one merged cell over the steps.
  const merged=d=>{
    const span=' colspan="'+steps.length+'"'
    if(d.not_required)return '<td class="workcell merged"'+span+'><span class="mergedline"><span class="state na">Not required</span><span class="reason">'+E(d.not_required)+'</span>'
      +(canUse?'<button type="button" class="iconbtn sm" data-requirement="'+d.id+'" title="Change whether '+E(docNo(d.id))+' is required" aria-label="Change whether '+E(docNo(d.id))+' is required">'+pencil+'</button>':'')+'</span></td>'
    // A sponsor document: the steps do not apply. The final column says whether the sponsor's file is there.
    const tip=sponsorTip
    return '<td class="workcell merged"'+span+'><span class="mergedline tipcell" tabindex="0" data-tip="'+E(tip)+'" aria-label="Must be supplied. '+E(tip)+'" data-sponsor-cell="'+d.id+'"><span class="state na">Must be supplied</span></span></td>'
  }
  // The document's latest version: the final version (during a revision, still the previous one: BOARD-4), else the
  // furthest checkpoint of its first run. Nothing to open before the first step has saved.
  const latest=d=>{
    if(d.final.version&&d.final.step)return d.id+'-'+d.final.step
    const c=[...d.cells].reverse().find(x=>x.version&&x.status==='done')
    return c?c.deliverable:null
  }
  const final=d=>{
    const s=d.final,inSources=s.status==='supplied'&&d.supplied&&d.cells[0]?.supplied?.in_sources,label=inSources?'In sources':finalLabel[s.status]??s.status,run=s.run??s.version,given=d.supplied?d.cells[0]?.supplied:null
    const name=given?.name&&!given.held_outside?given.name:d.filename+(run?'_v'+run:'')+(s.ext??(steps.find(x=>x.id===s.step)?.type==='style'?'.docx':''))
    const notes=[]
    if(s.status==='ready_for_review'&&s.open)notes.push(plural(s.open,'open comment')+(s.blocking?' · '+s.blocking+' blocking':''))
    if(['running','revision_running','paused','failed'].includes(s.status)&&s.running)notes.push((s.status==='revision_running'||run?'v'+s.running.run+' · ':'')+E(stepName(s.running.step)))
    if(s.status==='failed'&&s.reason)notes.push(E(s.reason))
    if(s.status==='revision_requested')notes.push('Revision of v'+run+' requested'+(s.approved?' · v'+run+' stays approved':''))
    if(s.status==='needs_source')notes.push('Waiting for '+E(docNo(s.source)))
    if(s.outdated?.length)notes.push('<span class="outdated" title="'+E(s.outdated.map(o=>docNo(o.document)+' '+o.name+(o.supplied?' is now the sponsor\'s file, v'+o.now+' (this version used v'+o.compared+')':' has v'+o.now+' (compared with v'+o.compared+')')).join('; '))+'">Outdated: '+E(s.outdated.map(o=>docNo(o.document)).join(', '))+' changed</span>')
    if(s.reference_changed)notes.push('<span class="outdated" title="Drafted from a reference version that has since been approved">Reference changed</span>')
    // Paused and Failed say where the run stopped; the user asks the assistant to resume (no Continue button).
    const stopTip=['paused','failed'].includes(s.status)?'Stopped at '+(s.running?stepName(s.running.step)+(s.running.run?' of v'+s.running.run:''):'its last step')+(s.status==='failed'?(s.reason?': '+s.reason:'')+' (refused three times)':', with nothing new for 10 minutes')+'. Ask '+asker+' to resume: it picks the run up there.':''
    const supplyTip=s.status==='to_be_supplied'?'The sponsor has not supplied this document yet. '+sponsorTip:''
    const tip=stopTip||supplyTip||(inSources?'Taken from the project\'s sources: the sponsor\'s file, used as it is.':'')
    const state='<span class="finalstate '+(finalClass[s.status]??'')+(s.status==='approved'?' isready':'')+(tip?' tipcell':'')+'"'+(tip?' data-tip="'+E(tip)+'"':'')+'>'+label+(s.status==='approved'&&run?' v'+run:'')+'</span>'
    const sub=notes.map(n=>'<small class="finalnote">'+n+'</small>').join('')
    // Not drafted yet: a plain "Draft" with the file name it will have; nothing to open.
    if(s.status==='not_started')return '<td class="lastcol finalcol"><span class="fn" title="Not drafted yet"><span class="finalstate draftstate">Draft</span><span class="fnametxt">'+E(name).replace(/_/g,'_<wbr>')+'</span>'+sub+'</span></td>'
    const open=latest(d)
    if(!open||['to_be_supplied','not_required'].includes(s.status))
      return '<td class="lastcol finalcol"><span class="fn"'+(tip?' tabindex="0" aria-label="'+E(label+'. '+tip)+'"':'')+'>'+state+(s.step&&s.status!=='not_required'&&s.status!=='to_be_supplied'?'<span class="fnametxt">'+E(name).replace(/_/g,'_<wbr>')+'</span>':'')+sub+'</span></td>'
    // The status is a label; the file name (or "Kept by the sponsor") opens the document.
    const opener=given?.held_outside||s.status==='held_outside'?'Kept by the sponsor':run||given?.name?name:'Open'
    return '<td class="lastcol finalcol"><span class="fn"'+(tip?' tabindex="0"':'')+'>'+state+'<button type="button" class="fnopen" data-cell="'+open+'" aria-label="Open '+E(d.id+' · '+d.name)+' · '+label+(run?' · v'+run:'')+'">'+(opener===name?'<span class="fnametxt">'+E(name).replace(/_/g,'_<wbr>')+'</span>':'<small class="finalnote">'+E(opener)+'</small>')+'</button>'+sub+'</span></td>'
  }
  // Redacted documents for publication: made from the approved final version only (docs/TECHNICAL.md §12).
  const redacted=d=>{
    const r=d.redaction??{status:'not_published'},ext=r.mime==='application/pdf'?'.pdf':r.mime?.includes('word')?'.docx':'.txt'
    const name=r.supplied&&r.file?r.file:d.filename+'_redacted_v'+r.version+ext
    const redact='<button type="button" class="btn sm redactbtn" data-redact="'+d.id+'"'+assistantOnly()+(assistantOnly()?'':' title="Ask '+E(window.ctisHost?.name??'the assistant')+' to prepare the redacted version for publication"')+'>Redact</button>'
    // RED-1: the redacted version opens in the document view (Download is there, in its top bar).
    const file=(state,label)=>'<button type="button" class="fn redfile" data-open-redaction="'+d.id+'" data-n="'+r.n+'" title="Open the redacted version"><span class="'+state+'">'+label+'</span><span class="fnametxt">'+E(name).replace(/_/g,'_<wbr>')+'</span></button>'
    const note=d.submission_note?'<span class="subnote '+E(d.submission_note.who)+'" title="What the submission needs from others, from the country checklist">'+E(d.submission_note.text)+'</span>':''
    // Published documents need a redacted version for publication, made from the approved final document.
    const need=t=>'<span class="subnote redact" title="CTIS publishes this document: upload a redacted version for publication with the full one">'+t+'</span>'
    const inner={not_published:note?'':'<span class="muted">—</span>',
      after_approval:need('Redaction of the final document needed'),
      ready:need('Redaction of the final document needed')+redact,
      done:file('finalstate isready',r.supplied?'Redacted version supplied':'Redacted v'+r.version),
      outdated:need('Redaction out of date: the final document changed')+file('state action','Redacted <span class="vtag">v'+r.version+'</span>')+redact}[r.status]
    // Deviation statement: only where the document uses a required national template; made from the final document.
    const dv=d.deviation,dvName=dv?d.filename+'_deviations_v'+dv.version:''
    const create='<button type="button" class="btn sm redactbtn" data-deviation="'+d.id+'"'+assistantOnly()+(assistantOnly()?'':' title="Ask '+E(window.ctisHost?.name??'the assistant')+' to write the deviation statement"')+'>Create statement</button>'
    const devNote=t=>'<span class="subnote deviation" title="The national template is required: deviations from it are documented in a statement">'+t+'</span>'
    const dev=!dv?'':{after_final:devNote('Deviation statement of the final document needed'),ready:devNote('Deviation statement of the final document needed')+create,
      done:'<a class="fn redfile" href="'+deviationUrl(plan.project.id,d.id,dv.n)+'" title="Download the deviation statement"><span class="finalstate isready">Deviation statement v'+dv.version+'</span></a>',
      outdated:devNote('Deviation statement out of date: the final document changed')+create}[dv.status]
    return '<td class="lastcol redcol">'+note+inner.replace('<span class="muted">—</span>',dev?'':'<span class="muted">—</span>')+dev+'</td>'
  }
  const groups=[];for(const d of docs){const k=d.part==='I'?'I':'II|'+d.country;let g=groups.find(x=>x.k===k);if(!g)groups.push(g={k,part:d.part,country:d.country,docs:[]});g.docs.push(d)}
  const total=plan.documents.length,cols=steps.length+5
  // Planning choices and populations (saved with the plan by the assistant).
  const pl=plan.project.planning??{},pops=pl.populations??[],popLabel=id=>pops.find(p=>p.id===id)?.label??id
  const part1={in_plan:'in this plan',completed_outside:'completed outside TrialAgents',later:'left for later'}[pl.part1_scope]
  const planInfo=[pops.length?'Populations: '+pops.map(p=>E(p.label)).join(', '):'',part1?'Part I: '+part1:'',
    pl.reference_package?'Reference package: '+E(countryName(pl.reference_package.country))+' · '+E(languageName(pl.reference_package.language)):'',
    pl.format_choice?(pl.format_choice==='sponsor_format'?'Sponsor format kept':'Country format'):''].filter(Boolean)
  // A stored source that looks like this document's file (or its sponsor-redacted version): one click uses it.
  const useSource=d=>{
    if(!canUse)return ''
    const s=d.suggested_source,r=d.suggested_redacted,label=x=>E(x.file||x.name)
    // P1-3: on a document drafted only while the sponsor gives none, the sponsor's file replaces the drafts (History).
    if(s?.replaces)return '<button type="button" class="docnote suggest" data-use-source="'+d.id+'" data-resource="'+s.resource+'" data-replaces title="Use the stored source '+label(s)+' as the sponsor\'s file for this document. Its drafted versions move to History and documents that depend on it show Outdated.">Use '+label(s)+' instead of the draft</button>'
    if(s&&!s.redacted)return '<button type="button" class="docnote suggest" data-use-source="'+d.id+'" data-resource="'+s.resource+'"'+(r?' data-redacted-resource="'+r.resource+'"':'')+' title="Use the stored source '+label(s)+' as this document'+(r?', and '+label(r)+' as its redacted version':'')+'">Use '+label(s)+'</button>'
    if(s?.redacted)return '<button type="button" class="docnote suggest" data-use-source="'+d.id+'" data-redacted-resource="'+s.resource+'" title="Use '+label(s)+' as this document\'s redacted version; the full version is kept by the sponsor">Use '+label(s)+' (redacted)</button>'
    if(r)return '<button type="button" class="docnote suggest" data-use-source="'+d.id+'" data-redacted-resource="'+r.resource+'" title="Use '+label(r)+' as this document\'s redacted version">Use '+label(r)+' as redacted version</button>'
    return ''
  }
  const docNotes=d=>[
    d.source_rule==='generate_if_missing'&&d.source==='generated'?'<small class="docnote" title="Drafted from the protocol because the sponsor gave none. A file from the sponsor replaces the draft: give it in the chat or add it under Sources.">Drafted unless supplied</small>':'',useSource(d),d.population?'<small class="docnote" title="Population">'+E(popLabel(d.population))+'</small>':'',
    d.reference?'<small class="docnote'+(d.reference.approved?'':' warn')+'" title="'+(d.reference.approved?'Drafted from the approved version of '+E(docNo(d.reference.document)):E(docNo(d.reference.document))+' is not approved yet')+'">Adapted from '+E(docNo(d.reference.document))+(d.reference.approved?'':' · not approved yet')+'</small>':''].join('')
  const body=groups.map(g=>'<tbody><tr class="subrow"><th scope="rowgroup" class="grouptitle" colspan="'+(cols-2)+'"><span class="groupline"><span class="flag '+(g.part==='I'?'EU':g.country)+'">'+(g.part==='I'?'EU':'')+'</span>'+(g.part==='I'?'Part I':'Part II · '+E(countryName(g.country)))+(g.docs.some(d=>d.reference_package)?' · <span class="refpkg" title="Completed and approved first; the other packages are adapted from it">Reference package</span>':'')+'<span class="groupcount">/ '+g.docs.length+'</span></span></th><td class="lastcol finalcol"></td><td class="lastcol redcol"></td></tr>'
    +g.docs.map(d=>{const open=latest(d)
      return '<tr class="docline'+(open?' openrow':'')+'"'+(open?' data-row="'+open+'"':'')+'><td class="numcell">'+E(docNo(d.id))+'</td><td class="doccell">'+(open?'<button type="button" class="docname" data-cell="'+open+'" title="Open the latest version of '+E(d.code+(d.variant?' · '+d.variant:''))+'">'+E(d.name)+'</button>':'<span class="docname plain" title="'+E(d.code+(d.variant?' · '+d.variant:''))+'">'+E(d.name)+'</span>')+docNotes(d)+'</td><td><span class="outlang">'+E(languageName(d.language))+'</span><span class="variant">'+E(d.variant)+'</span></td>'
        +(d.supplied||d.not_required?merged(d):d.cells.map(c=>cell(d,c)).join(''))+final(d)+redacted(d)+'</tr>'}).join('')+'</tbody>').join('')
  const countries=[...new Set(plan.documents.map(d=>d.country))],langs=[...new Set(plan.documents.map(d=>d.language))]
  return head+progressLine(plan)+'<section class="sheet"><div class="sheethead"><div><h2>Document plan</h2><p id="tally">'+(empty?'No documents yet':plural(total,'document')+' · '+plural(steps.length,'step'))+(plan.summary.need_action?' · '+plan.summary.need_action+' need action':'')+'</p>'+(planInfo.length?'<p class="planinfo">'+planInfo.join(' · ')+'</p>':'')+'</div><div class="tools">'
    +(owner&&!empty?'<button class="btn" data-edit-steps title="Choose which steps run for every document">'+icon('sliders')+'Edit steps</button>':'')
    +(empty?'':'<a class="btn primary" href="'+exportUrl(p.id)+'" title="Download every approved final document as one ZIP file">'+icon('download')+'Download all</a>')+'</div></div>'
    +(empty?'':'<div class="filterbar"><div class="filters"><span class="ficon">'+icon('filter')+'</span><select data-filter="part" aria-label="Filter by submission part">'+options([['','All parts'],['I','Part I'],['II','Part II']],f.part)+'</select>'
    +'<select data-filter="country" aria-label="Filter by country">'+options([['','All countries'],...countries.map(c=>[c,countryName(c)])],f.country)+'</select>'
    +'<select data-filter="language" aria-label="Filter by language">'+options([['','All languages'],...langs.map(l=>[l,languageName(l)])],f.language)+'</select>'
    +'<select data-filter="action" aria-label="Filter by action needed">'+options([['','All documents'],['yes','Action needed']],f.action)+'</select>'
    +(f.part||f.country||f.language||f.action?'<button class="textbtn" data-clear-filters>Clear</button>':'')+'</div></div>')
    +'<div class="scroll" tabindex="0" aria-label="Submission plan table"><table id="matrix" style="min-width:'+(52+240+119+steps.length*160+440)+'px"><colgroup><col style="width:52px"><col style="width:240px"><col style="width:119px">'+steps.map(()=>'<col style="width:160px">').join('')+'<col style="width:220px"><col style="width:220px"></colgroup>'
    +'<thead><tr class="tablehead"><th scope="col" class="numcell" title="Document number">#</th><th scope="col">Document</th><th scope="col">Language</th>'+steps.map(s=>'<th scope="col"><span class="thlabel">'+E(s.name)+(s.paused?' <small>(paused)</small>':'')+'</span></th>').join('')+'<th scope="col" class="lastcol finalcol"><span class="lasttitle">'+icon('pin')+' Final document</span></th><th scope="col" class="lastcol redcol"><span class="lasttitle" title="What others must fill in or sign, and the redacted version for publication">Submission notes</span></th></tr></thead>'
    +(body||(empty?emptyPlanRow(p,cols):'<tbody><tr><td colspan="'+cols+'" class="empty">No documents match these filters. <button class="textbtn" data-clear-filters>Clear filters</button></td></tr></tbody>'))+'</table></div>'
    +(empty?'':'<footer class="sheetfoot"><span>'+docs.length+' of '+total+' documents</span><span>'+icon('pin')+' Final document pinned</span></footer>')+'</section>'
}

// BOARD-2: the live run above the board: "Running: #14 Recruitment and consent — Source QC (step 3 of 4)". A Paused or
// Failed run has no banner: its final cell says where it stopped, and the user asks the assistant to resume.
function progressLine(plan){
  const p=plan.progress;if(!p||p.status==='paused'||p.status==='failed')return ''
  const word={running:'Running',revision_running:'Revision running'}[p.status]??'Running'
  const what=E(docNo(p.document))+' '+E(p.name)+' — '+E(p.step_name)+' (step '+p.step_index+' of '+p.steps+')'+(p.revision?' · '+E(p.version):'')
  return '<div class="progressline live" role="status" data-progress="'+E(p.status)+'"><span class="pulse" aria-hidden="true"></span><span><b>'+word+':</b> '+what+'</span></div>'
}
function requirementDialog(d){
  modal('<div class="modalhead"><div><h2 id="overlaytitle">Is '+E(docNo(d.id))+' required?</h2></div><button type="button" class="iconbtn" data-close aria-label="Close">'+icon('close')+'</button></div>'
    +'<form class="modalbody pad gearform" id="requirementform" data-document="'+E(d.id)+'"><p class="note">'+E(d.name)+'</p>'
    +'<label class="chk"><input type="radio" name="required" value="no"'+(d.not_required?' checked':'')+'> Not required</label>'
    +field('Reason','<textarea name="reason" maxlength="500" rows="3">'+E(d.not_required??'')+'</textarea>','Shown on the plan. For example: not needed for a Phase I study in this country.')
    +'<label class="chk"><input type="radio" name="required" value="yes"'+(d.not_required?'':' checked')+'> Required: '+E(window.ctisHost?.name??'the assistant')+' generates it with the plan</label>'
    +'<output></output><div class="rowbtns"><button class="btn primary">Save</button><button type="button" class="btn" data-close>Cancel</button></div></form>')
}

// The empty plan's only row: where the documents come from, and one click to ask for them.
function emptyPlanRow(p,cols){
  const prompt='Draft the CTIS submission plan for '+p.code+'.',inAssistant=host!=='browser',who=inAssistant?E(window.ctisHost?.name??'the assistant'):'Claude or ChatGPT'
  return '<tbody><tr><td colspan="'+cols+'" class="emptyplanrow"><div><strong>No documents yet</strong><p>The submission plan appears here once '+who+' has drafted it. Share the protocol in the chat or add it under <button type="button" class="link" data-tab="sources" data-filter-project="'+p.id+'">Sources</button> first.</p></div>'
    +(inAssistant?'<button type="button" class="btn primary" data-ask-plan="'+E(prompt)+'">'+icon('play')+' Ask '+who+' to draft the plan</button>':'<button type="button" class="btn" data-copy-prompt="'+E(prompt)+'" title="'+E(prompt)+'">Copy the prompt: Draft the plan</button>')+'</td></tr></tbody>'
}

// December 2026: every step says who does it. The assistant runs its steps; a step done by a person is done on the final
// version and marked done in the document. Adding a step asks for it (no default), and a person's step goes at the end.
const personTypes=['custom','team','guide']
function stepsDialog(){
  const plan=state.plan,list=plan.steps.map(s=>({...s,performer:s.performer??'assistant'}))
  const addable=()=>Object.entries(stepCodes).filter(([k])=>k==='custom'||!list.some(s=>s.type===k))
  const who=window.ctisHost?.name??(host==='browser'?'Claude or ChatGPT':'the assistant')
  const badge=s=>'<span class="performer '+(s.performer==='person'?'byperson':'byassistant')+'" title="'+(s.performer==='person'?'Done by a person on the final version, then marked done in the document':'Run by '+E(who))+'">'+(s.performer==='person'?'Person':'Assistant')+'</span>'
  const draw=()=>{$('#addstep').innerHTML=options(addable());syncWho();$('#steplist').innerHTML=list.map((s,i)=>'<div class="stepline"><span class="number">'+String(i+1).padStart(2,'0')+'</span><div class="lead"><div class="name">'+E(s.name)+' '+badge(s)+'</div><span class="muted">'+(s.paused?'Paused for every document':s.name!==stepCodes[s.type]?E(stepCodes[s.type]):'')+'</span></div><div class="stepacts">'
    +'<button type="button" class="iconbtn" data-step-move="'+i+'|-1" aria-label="Move up" title="Move up"'+(i?'':' disabled')+'>'+icon('up')+'</button><button type="button" class="iconbtn" data-step-move="'+i+'|1" aria-label="Move down" title="Move down"'+(i<list.length-1?'':' disabled')+'>'+icon('down')+'</button>'
    +'<button type="button" class="iconbtn" data-step-pause="'+i+'" title="'+(s.paused?'Resume':'Pause')+' this step for every document" aria-label="'+(s.paused?'Resume':'Pause')+'">'+icon(s.paused?'play':'skip')+'</button><button type="button" class="iconbtn" data-step-remove="'+i+'" title="Remove from the plan" aria-label="Remove"'+(list.length>1?'':' disabled')+'>'+icon('minus')+'</button></div></div>').join('')}
  // Only a custom, team review or internal guidelines step can be done by a person.
  const syncWho=()=>{const t=$('#addstep')?.value,ok=personTypes.includes(t),p=$('#addwho-person');if(!p)return
    p.disabled=!ok;if(!ok&&p.checked){p.checked=false}
    $('#addwho-hint').textContent=ok?'A step done by a person is added at the end and is marked done in the document.':'Only a custom, team review or internal guidelines step can be done by a person.'}
  modal('<div class="modalhead"><div><h2 id="overlaytitle">Edit plan steps</h2></div><button type="button" class="iconbtn" data-close aria-label="Close">'+icon('close')+'</button></div>'
    +'<div class="modalbody pad"><p class="note">The steps every document goes through, in order: Draft (structure and what is missing), Checklist (completeness), Source QC (every fact against its source), Style (the Word package). Each step is run by '+E(who)+' or done by a person.</p><div id="steplist"></div>'
    +'<fieldset class="addstep"><legend>Add a step</legend><div class="gearform">'
    +'<label class="field">Step<select id="addstep">'+options(addable())+'</select></label>'
    +'<label class="field">Name <span class="muted">(optional)</span><input id="addname" maxlength="100" placeholder="For example: Medical review"></label>'
    +'<label class="field">What to do <span class="muted">(optional)</span><textarea id="addinstr" rows="2" maxlength="4000"></textarea></label>'
    +'<div class="field" role="radiogroup" aria-labelledby="addwho-label"><span id="addwho-label">Done by <span class="req">(required)</span></span>'
    +'<label class="radio"><input type="radio" name="addwho" value="assistant" id="addwho-assistant"> '+E(who)+'</label>'
    +'<label class="radio"><input type="radio" name="addwho" value="person" id="addwho-person"> A person (needs human intervention)</label>'
    +'<p class="hint" id="addwho-hint"></p></div>'
    +'<div class="rowbtns"><button type="button" class="btn" data-step-add>Add</button></div></div></fieldset>'
    +'<div class="rowbtns"><button type="button" class="btn primary" data-steps-save>Save steps</button><button type="button" class="btn" data-close>Cancel</button></div></div>')
  draw()
  $('#addstep').onchange=syncWho
  $('#dialog-content').onclick=async e=>{
    const b=e.target.closest('button');if(!b)return
    if(b.dataset.stepMove){const [i,d]=b.dataset.stepMove.split('|').map(Number);[list[i],list[i+d]]=[list[i+d],list[i]];draw()}
    if(b.dataset.stepPause!==undefined){list[+b.dataset.stepPause].paused=!list[+b.dataset.stepPause].paused;draw()}
    if(b.dataset.stepRemove!==undefined){list.splice(+b.dataset.stepRemove,1);draw()}
    if(b.hasAttribute('data-step-add')){
      const type=$('#addstep').value,performer=$('#dialog-content').querySelector('input[name=addwho]:checked')?.value
      if(!performer){toast('Choose who does this step: '+who+' or a person');$('#addwho-assistant').focus();return}
      const step={type,name:$('#addname').value.trim()||stepCodes[type],instruction:$('#addinstr').value.trim(),paused:false,performer}
      // A person's step goes at the end; an assistant step goes before Style (a Checklist before Source QC), as before.
      const at=performer==='person'?list.length:type==='checklist'&&list.some(s=>s.type==='qc')?list.findIndex(s=>s.type==='qc'):list.findIndex(s=>s.type==='style')
      list.splice(at<0?list.length:at,0,step)
      $('#addname').value='';$('#addinstr').value='';for(const r of $('#dialog-content').querySelectorAll('input[name=addwho]'))r.checked=false
      draw()
    }
    if(b.hasAttribute('data-steps-save')){
      const na=plan.documents.flatMap(d=>d.cells.filter(c=>c.status==='not_applicable'&&!plan.steps.find(s=>s.id===c.step)?.paused&&plan.steps.find(s=>s.id===c.step)?.performer!=='person').map(c=>({document:d.id,step:c.step}))).filter(x=>list.some(s=>s.id===x.step))
      await write('plan.save',{project:plan.project.id,revision:plan.project.revision,input:{
        documents:plan.documents.map(d=>({id:d.id,name:d.name,part:d.part,country:d.country,language:d.language,variant:d.variant,code:d.code,filename:d.filename,catalog:d.catalog??{},
          population:d.population??'',...(d.based_on?{based_on:d.based_on}:{}),supplied:!!d.supplied,...(d.redact!==null&&d.redact!==undefined?{redact:d.redact}:{})})),
        steps:list.map(s=>({...(s.id?{id:s.id}:{}),type:s.type,name:s.name,instruction:s.instruction??'',paused:!!s.paused,performer:s.performer??'assistant',...(s.review_view&&s.performer!=='person'&&s.type==='custom'?{view:s.review_view}:{})})),not_applicable:na}}).then(()=>{closeModal();toast('Steps saved');render()},err=>toast(err.message))
    }
  }
}

// ---------- inside an assistant ----------
const appLink=()=>'https://ctis.trialagents.com/'+(state.project?'?project='+encodeURIComponent(state.project)+(state.deliverable?'&deliverable='+encodeURIComponent(state.deliverable):''):'')
async function hostLink(href){
  const u=new URL(href,'https://ctis.trialagents.com')
  if(u.pathname==='/api/ctis/download'&&u.searchParams.get('deviation')){
    const f=await call('deviation.file',{project:u.searchParams.get('project'),input:{document:u.searchParams.get('deviation'),...(u.searchParams.get('n')?{n:+u.searchParams.get('n')}:{})}})
    return window.ctisHost.download(f).catch(()=>window.ctisHost.openLink(u.href))
  }
  if(u.pathname==='/api/ctis/download'&&u.searchParams.get('redaction')){
    const f=await call('redaction.file',{project:u.searchParams.get('project'),input:{document:u.searchParams.get('redaction'),...(u.searchParams.get('n')?{n:+u.searchParams.get('n')}:{})}})
    return window.ctisHost.download(f).catch(()=>window.ctisHost.openLink(u.href))
  }
  if(u.pathname==='/api/ctis/download'){
    const f=await call('version.file',{project:u.searchParams.get('project'),input:{deliverable:u.searchParams.get('deliverable'),...(u.searchParams.get('n')?{n:+u.searchParams.get('n')}:{})}})
    return window.ctisHost.download(f).catch(()=>window.ctisHost.openLink(u.href))
  }
  return window.ctisHost.openLink(u.href)
}

// ---------- events ----------
document.addEventListener('click',async e=>{
  const b=e.target.closest('button,a');if(!b)return
  const d=b.dataset
  try{
    if(d.onlyAssistant!==undefined){e.preventDefault();toast('Available in Claude or ChatGPT');return}
    if(b.classList.contains('sidebar-toggle')){setSidebar($('#rail').hidden);return}
    // December 2026: inside Claude and ChatGPT the sidebar closes once a button in it is clicked, to give the page the width.
    if(host!=='browser'&&b.closest('#rail')&&!$('#rail').hidden)setSidebar(false)
    if(d.tab){if(d.filterProject)state.filters[d.tab]={project:d.filterProject};return go(d.tab)}
    if(d.project)return go('plan',{project:d.project})
    if(d.cell)return go('plan',{project:state.project,deliverable:d.cell})
    if(d.openRedaction){const project=state.project;return openRedaction(project,d.openRedaction,+d.n,{onChange:()=>refreshPlan(project)})}
    if(d.requirement)return requirementDialog(state.plan.documents.find(x=>x.id===d.requirement))
    if(d.newProject!==undefined)return host==='browser'?newProjectDialog():askAssistant('Start a new TrialAgents CTIS project.')
    if(d.openApp!==undefined)return window.ctisHost.openLink(appLink())
    if(d.deviation){const doc=state.plan.documents.find(x=>x.id===d.deviation)
      return askAssistant('Write the deviation statement for '+doc.id+' ('+doc.name+', final version '+doc.final.version+') in TrialAgents CTIS project '+state.plan.project.code+' (project '+state.plan.project.id+').')}
    if(d.redact){const doc=state.plan.documents.find(x=>x.id===d.redact),v=doc.final.version
      return askAssistant('Redact '+doc.id+' ('+doc.name+', approved v'+v+') in TrialAgents CTIS project '+state.plan.project.code+' (project '+state.plan.project.id+'): prepare its redacted version for publication.')}
    if(d.askPlan)return askAssistant(d.askPlan)
    if(d.copyPrompt){try{await navigator.clipboard.writeText(d.copyPrompt);toast('Prompt copied. Paste it in Claude or ChatGPT.')}catch{toast(d.copyPrompt)};return}
    // Inside an assistant, links open through the host; Word files download through it.
    if(host!=='browser'&&b.tagName==='A'){e.preventDefault();return hostLink(b.getAttribute('href'))}
    if(d.useSource){
      const input={document:d.useSource,...(d.resource?{resource:d.resource}:{}),...(d.redactedResource?{redacted_resource:d.redactedResource}:{})}
      // Only a redacted file and no full one yet: the full version is kept by the sponsor.
      if(!d.resource&&d.redactedResource&&state.plan?.documents.find(x=>x.id===d.useSource)?.to_be_supplied)input.held_outside=true
      return write('document.supply',{project:state.project,input}).then(()=>{toast('Source used for '+docNo(d.useSource));render()}).catch(e=>toast(e.message))
    }
    if(d.archiveProject)return write('project.archive',{project:d.archiveProject}).then(()=>{toast('Project archived. Restore it from Show archived projects.');render()})
    if(d.restoreProject)return write('project.restore',{project:d.restoreProject}).then(()=>{toast('Project restored');render()})
    if(d.toggleArchived!==undefined){state.showArchived=!state.showArchived;return render()}
    if(d.editProject)return projectDrawer(d.editProject)
    if(d.duplicateProject){const {projects}=await call('project.list');return duplicateDialog(projects.find(p=>p.id===d.duplicateProject)??state.plan.project)}
    if(d.editSteps!==undefined)return stepsDialog()
    if(d.clearFilters!==undefined){state.filters[state.project]={part:'',country:'',language:'',action:''};return render()}
    if(d.close!==undefined)return closeModal()
    if(d.closeDrawer!==undefined)return closeDrawer()
    if(await registryEvents(b,state)||await settingsEvents(b,state))return
  }catch(err){toast(err.message)}
})
document.addEventListener('click',e=>{
  // December 2026: a cell that holds one document (the final document, a redacted version, a deviation statement) opens
  // it wherever it is clicked, its status included; its name is underlined while the cell is hovered.
  const td=!e.defaultPrevented&&e.target.closest('#matrix td')
  if(td&&!e.target.closest('button,a,input,select,textarea,label')){const op=td.querySelectorAll('.fnopen,.redfile');if(op.length===1){op[0].click();return}}
  // A step's status (Done, Not started, …) only says where a document is: clicking it opens nothing.
  if(e.defaultPrevented||e.target.closest('button,a,input,select,textarea,label,.state,.finalstate,.stepcell,.tag'))return
  const row=e.target.closest('tr[data-row]');if(row&&state.project)go('plan',{project:state.project,deliverable:row.dataset.row})
})
document.addEventListener('change',e=>{
  const s=e.target.closest('[data-filter]');if(!s||!state.project)return
  state.filters[state.project][s.dataset.filter]=s.value;render()
})
document.addEventListener('submit',async e=>{
  const form=e.target;e.preventDefault()
  try{
    if(form.id==='projectform')return await saveProject(form)
    if(form.id==='requirementform'){const f=formData(form),no=f.required==='no'
      if(no&&!String(f.reason??'').trim()){form.querySelector('output').textContent='Give the reason it is not required.';return}
      await write('document.requirement',{project:state.project,input:{document:form.dataset.document,not_required:no?f.reason.trim():null}});closeModal();toast(no?'Marked as not required':'Marked as required');return render()}
    if(form.id==='duplicateform'){const f=formData(form);const r=await write('project.duplicate',{project:form.dataset.id,input:{name:f.name,code:f.code}});closeModal();toast('Duplicated');return go('plan',{project:r.project.id})}
    if(await registrySubmit(form,state)||await settingsSubmit(form,state))return
  }catch(err){const out=form.querySelector('output');if(out)out.textContent=err.message;else toast(err.message)}
})

// Pointing at a cell for a moment starts reading its document (see prefetchDeliverable).
let hoverTimer
document.addEventListener('pointerover',e=>{
  const cell=e.target.closest?.('[data-cell]');if(!cell||!state.project)return
  clearTimeout(hoverTimer);const project=state.project,code=cell.dataset.cell
  hoverTimer=setTimeout(()=>{if(state.project===project)prefetchDeliverable(project,code)},120)
})
document.addEventListener('pointerout',e=>{if(e.target.closest?.('[data-cell]'))clearTimeout(hoverTimer)})

// ---------- live changes ----------
// The assistant saves from the chat and colleagues work from elsewhere, and the open view is not told (scope 0.1.22 §2).
// The view asks for the project's change stamp (one small read) and redraws only when someone else changed the plan or
// a status: every 4 s while it expects the assistant (for 3 minutes after work is handed to it, a tool result, or a change
// seen), otherwise once a minute; once when the page is shown again; never while it is hidden. The stamp covers the
// project shown, or (on the other pages) every project.
const watch={stamp:null,scope:null,timer:null,until:0,busy:false,last:0,known:null}
// December 2026: inside Claude and ChatGPT the view is not told about the assistant's saves in every host (ChatGPT sends
// the open view no result of a later tool call), so it looks every 15 s, and every 4 s for 3 minutes once the user goes
// to the chat (the view loses focus: they are probably asking for something) or a change came in.
const EXPECT=180_000,FAST=4000,SLOW=host==='browser'?60_000:15_000
const watchScope=()=>state.view==='plan'&&state.project?state.project:''
// What is on screen was read at this stamp (project.read and project.list return it with their data).
function noteStamp(scope,stamp){if(stamp==null)return;watch.scope=scope;watch.stamp=stamp}
function nextWatch(){
  clearTimeout(watch.timer)
  watch.timer=setTimeout(checkChanges,Date.now()<watch.until?FAST:SLOW)
}
function expectChanges(){const was=Date.now()<watch.until;watch.until=Date.now()+EXPECT;if(!was)nextWatch()}
export async function checkChanges(){
  if(watch.busy)return
  if(document.visibilityState==='hidden'||!state.account){nextWatch();return}
  watch.busy=true;watch.last=Date.now()
  try{
    const scope=watchScope(),since=watch.scope===scope&&watch.stamp!=null?String(watch.stamp):undefined
    const {stamp,others}=await call('workspace.stamp',{...(scope?{project:scope}:{}),input:since?{since}:{}})
    if(scope!==watchScope())return
    if(watch.scope!==scope){watch.scope=scope;watch.stamp=stamp;return}
    if(stamp===watch.stamp)return
    // Only this view's own changes, or none that move the plan or a status: nothing to redraw.
    watch.stamp=stamp;if(!others)return
    // A change came in: the assistant is probably running the plan, so keep looking often.
    watch.until=Date.now()+EXPECT
    if(state.view==='plan'&&state.project){
      await refreshPlan(state.project)
      if(state.deliverable)await refreshReader(state.project)
    }else if(state.view==='projects'&&host!=='browser'&&watch.known){
      // Inside an assistant the one open view follows the run: a project the assistant has just created opens its plan.
      const {projects}=await call('project.list'),made=projects.find(p=>!watch.known.has(p.id))
      for(const p of projects)watch.known.add(p.id)
      if(made)go('plan',{project:made.id,fresh:true});else await render()
    }else if(state.view!=='settings'&&!document.querySelector('#overlay[open],#drawer[open]')&&!document.activeElement?.closest?.('#page form'))await render()
  }catch{/* the next check tries again */}
  finally{watch.busy=false;nextWatch()}
}
// Work handed to the assistant (a message to the chat, a tool result) or a request it picks up later (Revise and
// continue, Continue, approval) is followed by its saves.
const handOffs=new Set(['revision.request','run.continue','approval.create','plan.save'])
window.addEventListener('ctis:expect',expectChanges)
window.addEventListener('ctis:write',e=>{if(handOffs.has(e.detail?.op))expectChanges()})
// Coming back to the page: one check (focus fires on every click into the view inside an assistant, so not twice in 3 s).
const lookNow=()=>{if(Date.now()-watch.last>3000)void checkChanges()}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')lookNow()})
window.addEventListener('focus',lookNow)
if(host!=='browser')window.addEventListener('blur',expectChanges)

// The sidebar starts hidden inside Claude and ChatGPT, where the workspace shares the chat's width; the menu button
// left of the logo shows and hides it (as in TrialAgents Pipeline). The browser app starts with it shown.
function setSidebar(show){
  const r=$('#rail'),t=document.querySelector('.sidebar-toggle');r.hidden=!show
  if(t){const label=show?'Hide sidebar':'Show sidebar';t.setAttribute('aria-expanded',String(show));t.setAttribute('aria-label',label);t.title=label}
}
;(async()=>{
  Object.assign(nav,{state,render,go})
  if(host!=='browser')setSidebar(false)
  if(host==='browser')readUrl()
  else{
    // AUTH-7: the view connects again by itself a few times; if every attempt failed, it says so and offers Retry.
    while(!(await window.ctisHost.ready.then(()=>true,()=>false))){
      $('#page').innerHTML='<section class="panel empty-panel" data-connection-error><h2>The connection to '+E(window.ctisHost.name)+' failed</h2><p>Nothing is lost. Try again; if it keeps failing, reopen the workspace from the chat.</p><p><button type="button" class="primary btn" data-reconnect>Retry</button></p></section>'
      await new Promise(r=>$('#page [data-reconnect]').addEventListener('click',r,{once:true}))
      $('#page').innerHTML='<section class="panel empty-panel"><p class="muted">Connecting…</p></section>'
      window.ctisHost.ready=window.ctisHost.reconnect()
    }
    const t=await window.ctisHost.initial();if(t)Object.assign(state,{view:t.view,project:t.project,deliverable:t.deliverable})
  }
  try{state.account=await call('account.read')}catch(e){if(e.status===401){if(host==='browser'){location.replace('/auth?mode=login&ctis=1');return}$('#page').innerHTML='<section class="panel empty-panel"><h2>Sign in to TrialAgents CTIS</h2><p><a class="primary btn" href="'+(host==='browser'?'':'https://ctis.trialagents.com')+'/auth?mode=login&ctis=1">Sign in</a></p></section>';return}}
  await render()
  window.ctisHost?.mounted?.()
  nextWatch()
})()
