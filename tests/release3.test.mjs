// Release 3 acceptance (docs/scope-single-final-deliverable.md §12): review and revision on the server. Approve whatever is
// open (REV-1), Revise only when something is new (REV-2), the request as a snapshot (REV-3), a revision as a new run that
// copies what it does not name (REV-4, REV-5), resolved stays resolved (REV-6), addressed comments (REV-7), Changes since vN
// (REV-8), refusals that name the current state (REV-10), the approval kept until vN+1 (REV-12), cancelling a running
// revision (REV-11), carried comments (VER-5), the assumed default (COM-1) and answered, resolved or ignored (COM-3).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir} from '../app/server/catalog-files.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Morgan'}
const para=text=>[{type:'paragraph',text}]
const content={title:'',sections:[
  {id:'S01',heading:'Study',blocks:para('The study enrols 120 adults aged 18 to 65 at three sites.')},
  {id:'S02',heading:'Contact',blocks:para('Contact [[Site contact]] at the coordinating site.')},
  {id:'S03',heading:'Sites',blocks:para('Dublin, Cork and Galway.')}]}

async function setup(t){
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCoreCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const run=ctis(db)
  const created=await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'R3-1',name:'R3-1',countries:['IE']}},'Claude')
  const project=created.project.id
  await run(owner,{op:'plan.save',project,revision:created.project.revision,requestId:randomUUID(),input:{steps:[{type:'draft'},{type:'checklist'},{type:'qc'},{type:'style'}],
    documents:[{id:'D01',name:'Cover letter',part:'II',country:'IE',language:'en',code:'K1_cover-letter'}]}},'Claude')
  const w=(op,input,source='Claude')=>run(owner,{op,project,input,requestId:randomUUID()},source)
  const r=(op,input={},source='web')=>run(owner,{op,project,input},source)
  // A run through the later steps, each keeping its input (REV-5: they run again in a revision's run).
  const finish=async(from=0)=>{
    const out=[]
    for(const s of ['CL','QC','ST']){const v=await w('version.save',{deliverable:'D01-'+s,base:from});out.push(v.next?.deliverable??null)}
    return out
  }
  return {run,project,w,r,finish}
}

test('Release 3: approve whatever is open, revise from Draft with changes only, resolved stays resolved, comments carried',async t=>{
  const {w,r,finish}=await setup(t)
  const dr=await w('version.save',{deliverable:'D01-DR',base:0,content,findings:[
    {category:'decision',section:'S02',text:'Which site contact goes on the letter?',key:'site-contact',assumed:'The coordinating site’s study nurse'},
    {category:'decision',severity:'flagged',section:'S02',text:'A shorter sentence would read better.',key:'tone'},
    {category:'decision',section:'S01',text:'Confirm the age range.',key:'age',quote:'aged 18 to 65'}]})
  assert.equal(dr.next.deliverable,'D01-CL')
  assert.deepEqual(await finish(),['D01-QC','D01-ST',null])

  // COM-1: the default an assistant comment assumed comes with it; the final version lists the comments of every step.
  let st=await r('deliverable.read',{deliverable:'D01-ST'})
  const byKey=k=>st.threads.find(x=>x.key===k)
  assert.equal(byKey('site-contact').assumed,'The coordinating site’s study nurse')
  assert.equal(byKey('site-contact').deliverable,'D01-DR')

  // REV-1: Approve is offered whatever is open; the confirmation carries the blocking and placeholder counts.
  assert.deepEqual(st.approve,{n:1,version:'v1',blocking:2,placeholders:1})
  // REV-2: nothing new yet (no answer, no team comment, no changed source): Revise is not offered. It says how many
  // assistant comments are unanswered.
  const assistantOpen=st.threads.filter(x=>x.kind==='finding'&&x.status==='open').length
  assert.ok(assistantOpen>=3,'the Draft comments and the Style step’s Word fields')
  assert.deepEqual(st.revise,{enabled:false,answers:0,comments:0,changed:false,unanswered:assistantOpen})
  const ok=await w('approval.create',{deliverable:'D01-ST',n:1},'web')
  assert.deepEqual([ok.approved,ok.blocking,ok.placeholders],[1,2,1])

  // COM-3: a comment is answered, resolved or ignored; resolved and ignored are the same for the assistant.
  const num=k=>byKey(k).number
  await w('thread.reply',{deliverable:'D01-DR',number:num('site-contact'),text:'Use Dr Byrne.'},'web')
  await w('thread.resolve',{deliverable:'D01-DR',number:num('tone')},'web')
  await w('thread.resolve',{deliverable:'D01-DR',number:num('age')},'web')
  // Team comments: one on words of S01, one on S03.
  const c1=await w('comment.create',{deliverable:'D01-ST',version:1,text:'Say how many sites.',anchor:{section:'S01',quote:'enrols 120 adults'}},'web')
  const c2=await w('comment.create',{deliverable:'D01-ST',version:1,text:'Is Galway confirmed?',anchor:{section:'S03',quote:'Galway'}},'web')
  st=await r('deliverable.read',{deliverable:'D01-ST'})
  assert.deepEqual(st.revise,{enabled:true,answers:1,comments:2,changed:false,unanswered:assistantOpen-3})

  // REV-10: Revise names the version it acts on and is refused, with the current state, if it moved.
  await assert.rejects(w('revision.request',{deliverable:'D01-ST',n:2},'web'),e=>e.status===409&&e.details.current.version==='v1')
  const rq=await w('revision.request',{deliverable:'D01-ST',n:1},'web')
  // REV-3: the request is a snapshot of the threads and answers it includes.
  assert.equal(rq.revision.threads,assistantOpen-2+2);assert.equal(rq.revision.answers,1)
  // REV-12: Revise on an approved version: the approval stays on v1 until v2 is approved.
  let plan=await r('project.read');assert.deepEqual([plan.documents[0].final.status,plan.documents[0].final.approved],['revision_requested',true])

  // REV-4: a revision is a new run from Draft that saves changes only.
  await assert.rejects(w('version.save',{deliverable:'D01-DR',base:1,content}),e=>e.status===422&&/changes/.test(e.message))
  const ctx=await r('step.context',{},'Claude')
  assert.equal(ctx.deliverable,'D01-DR');assert.equal(ctx.revise,true)
  assert.deepEqual(ctx.resolved_by_people.map(x=>x.key).sort(),['age','tone'],'COM-3: resolved and ignored are never raised again')
  const changes={sections:[{id:'S01',heading:'Study',blocks:para('The study enrols 150 adults aged 18 to 70 at two sites.')}],remove:['S03']}
  const v2=await w('version.save',{deliverable:'D01-DR',base:1,changes,
    // REV-6: "tone" (S02, unchanged) is dropped; "age" (S01, rewritten) is kept.
    findings:[{category:'decision',severity:'flagged',section:'S02',text:'A shorter sentence would read better.',key:'tone'},
      {category:'decision',section:'S01',text:'Confirm the new age range.',key:'age'}],
    addressed:[{deliverable:'D01-DR',thread:num('site-contact'),reply:'Named Dr Byrne.'},{deliverable:'D01-ST',thread:c1.number,reply:'The letter now says two sites.'}]})
  assert.equal(v2.version,'v2')
  assert.deepEqual(v2.ignored.map(x=>x.key),['tone'],'resolved stays resolved while its section is unchanged')
  assert.deepEqual(v2.findings.map(x=>x.text),['Confirm the new age range.'],'kept: its section changed since it was resolved')
  // REV-5: Checklist, Source QC and Style run again in that run.
  assert.deepEqual(await finish(1),['D01-QC','D01-ST',null])
  st=await r('deliverable.read',{deliverable:'D01-ST'})
  // REV-4: every section not named in changes is byte-identical to the previous version.
  const v1=await r('deliverable.read',{deliverable:'D01-ST',n:1})
  assert.equal(JSON.stringify(st.version.content.sections.find(s=>s.id==='S02')),JSON.stringify(v1.version.content.sections.find(s=>s.id==='S02')))
  assert.deepEqual(st.version.content.sections.map(s=>s.id),['S01','S02'])
  // REV-7: the answered assistant comment closed; the team comment is marked addressed and left for a person.
  const t1=st.threads.find(x=>x.deliverable==='D01-ST'&&x.number===c1.number),t2=st.threads.find(x=>x.deliverable==='D01-ST'&&x.number===c2.number)
  assert.equal(st.threads.find(x=>x.key==='site-contact').status,'resolved')
  assert.deepEqual([t1.status,t1.addressed_in],['open',2])
  // VER-5: a comment on rewritten words shows "earlier wording"; one on a removed section is detached; neither is dropped.
  assert.equal(t1.anchor_state,'earlier_wording');assert.equal(t2.anchor_state,'detached');assert.equal(t2.status,'open')
  // REV-8: Changes since v1, per section.
  const diff=await r('version.compare',{document:'D01',from:1})
  assert.deepEqual(diff.sections.map(s=>[s.id,s.change]),[['S01','changed'],['S02','same'],['S03','removed']])
  assert.equal(diff.from,'v1');assert.equal(diff.to,'v2')
  // REV-12: v1 stays approved until v2 is approved.
  plan=await r('project.read');assert.deepEqual([plan.documents[0].final.status,plan.documents[0].final.run],['ready_for_review',2])

  // REV-2: after v2, Revise is disabled until something new is added.
  assert.equal(st.revise.enabled,false)
  const c3=await w('comment.create',{deliverable:'D01-ST',version:2,text:'Add the sponsor’s address.',anchor:{section:'S02'}},'web')
  assert.equal((await r('deliverable.read',{deliverable:'D01-ST'})).revise.enabled,true)

  // REV-3: a comment added while the revision runs stays open and is on the new version.
  const rq3=await w('revision.request',{deliverable:'D01-ST',n:2},'web')
  assert.ok(rq3.revision.threads>=2)
  await w('version.save',{deliverable:'D01-DR',base:2,changes:{sections:[{id:'S02',heading:'Contact',blocks:para('Contact Dr Byrne, 1 Main Street, Dublin.')}]},
    addressed:[{deliverable:'D01-ST',thread:c3.number,reply:'Added the address.'}]})
  const late=await w('comment.create',{deliverable:'D01-ST',version:2,text:'Check the postcode.',anchor:{section:'S02'}},'web')
  await finish(2)
  st=await r('deliverable.read',{deliverable:'D01-ST'})
  const lt=st.threads.find(x=>x.deliverable==='D01-ST'&&x.number===late.number)
  assert.deepEqual([lt.status,lt.run],['open',3],'open on the new version')
  assert.equal(st.revise.enabled,true,'and it is new since the request')

  // REV-11: a running revision can be cancelled; its checkpoints stay in History and the previous version stays current.
  await w('revision.request',{deliverable:'D01-ST',n:3},'web')
  await w('version.save',{deliverable:'D01-DR',base:3,changes:{sections:[{id:'S01',heading:'Study',blocks:para('Cancelled wording.')}]}})
  plan=await r('project.read');assert.equal(plan.documents[0].final.status,'revision_running')
  await w('revision.cancel',{deliverable:'D01-ST'},'web')
  plan=await r('project.read');assert.deepEqual([plan.documents[0].final.status,plan.documents[0].final.run],['ready_for_review',3])
  const h=await r('document.history',{document:'D01'})
  assert.deepEqual(h.runs.map(x=>[x.version,!!x.cancelled]),[['v4',true],['v3',false],['v2',false],['v1',false]])
  assert.equal(h.current,'v3');assert.equal(h.running,null)
  assert.equal((await r('next.step',{},'Claude')).stop,true,'nothing to continue')
  await assert.rejects(w('version.save',{deliverable:'D01-CL',base:3}),e=>e.status===409)
  // The next revision is v5.
  await w('comment.create',{deliverable:'D01-ST',version:3,text:'Shorter please.'},'web')
  await w('revision.request',{deliverable:'D01-ST',n:3},'web')
  assert.equal((await w('version.save',{deliverable:'D01-DR',base:4,changes:{sections:[{id:'S01',heading:'Study',blocks:para('Short.')}]}})).version,'v5')
})

test('VIEW-8: a download that is not approved, or that holds placeholders, says DRAFT in its file name',async t=>{
  const {w,r,finish}=await setup(t)
  await w('version.save',{deliverable:'D01-DR',base:0,content})
  await finish()
  const file=()=>r('version.file',{deliverable:'D01-ST'}).then(f=>f.name)
  assert.equal(await file(),'K1_cover-letter_IE_en_v1_DRAFT.docx','not approved, and a placeholder left')
  await w('approval.create',{deliverable:'D01-ST',n:1},'web')
  assert.equal(await file(),'K1_cover-letter_IE_en_v1_DRAFT.docx','approved, but [[Site contact]] is still open')
  // v2 fills the placeholder: not approved yet, then approved.
  await w('comment.create',{deliverable:'D01-ST',version:1,text:'Name the contact.'},'web')
  await w('revision.request',{deliverable:'D01-ST',n:1},'web')
  await w('version.save',{deliverable:'D01-DR',base:1,changes:{sections:[{id:'S02',heading:'Contact',blocks:para('Contact Dr Byrne at the coordinating site.')}]}})
  await finish(1)
  assert.equal(await file(),'K1_cover-letter_IE_en_v2_DRAFT.docx')
  await w('approval.create',{deliverable:'D01-ST',n:2},'web')
  assert.equal(await file(),'K1_cover-letter_IE_en_v2.docx')
  // The approval stays on v1's file too (REV-12); it still has its placeholder.
  assert.equal((await r('version.file',{deliverable:'D01-ST',n:1})).name,'K1_cover-letter_IE_en_v1_DRAFT.docx')
})

test('PERF-1: the final version brings its run’s checkpoints and checklist; facts load on their own; every view read runs through the read tool',async t=>{
  const {w,r,finish}=await setup(t)
  await w('version.save',{deliverable:'D01-DR',base:0,content})
  await w('version.save',{deliverable:'D01-CL',base:0,checks:[{id:'C01',result:'passed'}]}).catch(()=>w('version.save',{deliverable:'D01-CL',base:0}))
  await w('version.save',{deliverable:'D01-QC',base:0,claims:[{section:'S01',text:'120 adults',kind:'standard'}]})
  await w('version.save',{deliverable:'D01-ST',base:0})
  const st=await r('deliverable.read',{deliverable:'D01-ST',facts:false})
  assert.deepEqual(st.run_steps.map(x=>[x.deliverable,x.type,x.n]),[['D01-DR','draft',1],['D01-CL','checklist',1],['D01-QC','qc',1],['D01-ST','style',1]])
  assert.equal(st.checklists.length,1);assert.equal(st.checklists[0].deliverable,'D01-CL');assert.ok(Array.isArray(st.checklists[0].items))
  assert.equal(st.version.claims??null,null,'the view gets no facts with the document')
  assert.equal((await r('deliverable.read',{deliverable:'D01-ST'})).version.claims.length,1,'the assistant still does')
  const facts=await r('version.facts',{deliverable:'D01-QC',n:1})
  assert.deepEqual(facts.claims.map(x=>x.text),['120 adults'])
  await assert.rejects(r('version.facts',{deliverable:'D01-QC',n:9}),e=>e.status===404)
  // Every op the view reads (no request id) is one ctis_workspace_read runs; History and the new tabs included.
  const {viewReads}=await import('../mcp/tools.mjs')
  const {readdir}=await import('node:fs/promises')
  const dir=new URL('../app/web/',import.meta.url),ops=new Set()
  for(const f of (await readdir(dir)).filter(f=>f.endsWith('.js')))for(const m of (await readFile(new URL(f,dir),'utf8')).matchAll(/\bcall\('([a-z.]+)'/g))ops.add(m[1])
  for(const op of ops)assert.ok(viewReads.has(op),op+' is a view read')
})
