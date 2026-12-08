import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'

const pg=new PGlite()
const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
const run=ctis(db)
const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Morgan'}
const reviewer={id:'u:reviewer',email:'sofia@example.org',firstName:'Sofia',lastName:'Ruiz'}
const editor={id:'u:editor',email:'editor@example.org',firstName:'Lee',lastName:'Chan'}
const stranger={id:'u:stranger',email:'stranger@example.org'}
let project,revision
const w=(op,input={},extra={})=>({op,project,input,requestId:randomUUID(),revision,...extra})
const r=(op,input={})=>({op,project,input})
const section=(id,text,heading='')=>({id,heading,blocks:[{type:'paragraph',text}]})
const doc=(...sections)=>({title:'',sections})
const err=(status,re)=>e=>e.status===status&&(!re||re.test(e.message))

before(async()=>{
  const schema=await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8')
  await pg.exec(schema);await pg.exec(schema) // migrations are additive and safe to rerun
})
after(()=>pg.close())

const plan={
  documents:[
    {id:'D01',name:'Protocol synopsis',part:'I',country:'EU',language:'en',filename:'EX101_SYN_EU_en'},
    {id:'D04',name:'Participant information & consent',part:'II',country:'DE',language:'de',filename:'EX101_ICF_DE_de'},
    {id:'D07',name:'Participant information & consent',part:'II',country:'ES',language:'es',filename:'EX101_ICF_ES_es'}
  ],
  steps:[{type:'draft'},{type:'checklist'},{type:'qc'},{type:'style'}],
  not_applicable:[{document:'D01',step:'ST'}]
}

test('create a project and save a plan; retries replay, stale revisions are refused',async()=>{
  const created=await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-101',name:'EX-101 initial application',countries:['DE']}},'Claude')
  project=created.project.id;revision=0
  const save=w('plan.save',plan)
  const saved=await run(owner,save,'Claude')
  assert.deepEqual(saved.steps.map(s=>s.id),['DR','CL','QC','ST'])
  assert.deepEqual(saved.project.countries,['DE','ES'],'Part II countries are added to the project')
  assert.equal(saved.project.revision,1)
  assert.deepEqual(await run(owner,save,'Claude'),saved,'the same request ID returns the first result')
  await assert.rejects(run(owner,{...save,input:{...plan,steps:[{type:'draft'}]}},'Claude'),err(409,/different change/))
  await assert.rejects(run(owner,w('plan.save',plan),'Claude'),err(409,/changed since/))
  revision=1
  assert.deepEqual(saved.next,{deliverable:'D01-DR',document:'D01',step:'DR',run:1})
  assert.equal(saved.documents[0].cells.at(-1).status,'not_applicable')
})

test('the loop: each save returns the next deliverable, one document at a time',async()=>{
  const v1=await run(owner,w('version.save',{deliverable:'D01-DR',base:0,content:doc(section('S01','The study enrols adults aged 18 or older.'))}),'Claude')
  assert.equal(v1.n,1);assert.equal(v1.run,1);assert.equal(v1.version,'v1');assert.equal(v1.status.status,'done')
  assert.deepEqual(v1.next,{deliverable:'D01-CL',document:'D01',step:'CL',run:1})
  await assert.rejects(run(owner,w('version.save',{deliverable:'D01-QC',base:0,content:doc(section('S01','x'))}),'Claude'),err(409,/Run D01-CL first/))
  await assert.rejects(run(owner,w('version.save',{deliverable:'D01-DR',base:0,content:doc(section('S01','x'))}),'Claude'),err(409,/newer version/))
  const cl=await run(owner,w('version.save',{deliverable:'D01-CL',base:0,content:doc(section('S01','All sections present.'))}),'Claude')
  const qc=await run(owner,w('version.save',{deliverable:'D01-QC',base:0,content:doc(section('S01','The study enrols adults aged 18 or older.')),
    claims:[{section:'S01',text:'adults aged 18 or older',kind:'source',source:{name:'EX-101 protocol',version:'3.0',locator:'§4.1',quote:'Adults aged 18 years or older.'}}]}),'Claude')
  assert.deepEqual([cl.next.deliverable,qc.next.deliverable],['D01-QC','D04-DR'],'D01 has no style step, so the loop moves to D04')
})

// Changed by design (RUN-2): a finding no longer blocks its document; the run goes on to Style and the finding is a
// comment on the finished version v1.
test('RUN-2: a document with a blocking finding runs to Style without a person; the finding is a comment on v1',async()=>{
  await run(owner,w('version.save',{deliverable:'D04-DR',base:0,content:doc(section('S01','Besuch in Woche 12.'),section('S02','Reisekosten bis 50 € pro Besuch.'))}),'Claude')
  await run(owner,w('version.save',{deliverable:'D04-CL',base:0,content:doc(section('S01','Besuch in Woche 12.'),section('S02','Reisekosten bis 50 € pro Besuch.'))}),'Claude')
  const qc=await run(owner,w('version.save',{deliverable:'D04-QC',base:0,content:doc(section('S01','Besuch in Woche 12.'),section('S02','Reisekosten bis 50 € pro Besuch.')),
    findings:[{category:'conflict',text:'The source caps reimbursement at €50 for documented expenses.',section:'S02',key:'reimbursement'}]}),'Claude')
  assert.equal(qc.status.status,'done')
  assert.deepEqual(qc.findings,[{number:1,category:'conflict',severity:'input_required',text:'The source caps reimbursement at €50 for documented expenses.'}])
  assert.equal(qc.next.deliverable,'D04-ST')
  const st=await run(owner,w('version.save',{deliverable:'D04-ST',base:0}),'Claude')
  assert.equal(st.version,'v1');assert.equal(st.next.deliverable,'D07-DR')
  const d04=(await run(owner,r('project.read'))).documents.find(d=>d.id==='D04')
  assert.equal(d04.final.status,'ready_for_review');assert.equal(d04.final.run,1);assert.equal(d04.final.blocking,1)
})

test('RUN-8: Continue is a person\'s click; people-only actions are refused from an assistant',async()=>{
  await assert.rejects(run(owner,w('run.continue',{document:'D04'}),'Claude'),err(403,/Only a person/))
  await assert.rejects(run(owner,w('revision.request',{deliverable:'D04-ST',n:1}),'Claude'),err(403,/Only a person/))
  const c=await run(owner,w('run.continue',{document:'D04'}),'web')
  assert.equal(c.document,'D04')
})

// Changed by design (REV-4, VER-1): a revision is a new run from the first step, asked for on the final version.
// Changed by design (REV-7): a team comment the revision addressed stays open, marked "Addressed in v2", for a person to
// resolve.
test('revise: a new run from Draft with changed sections only; findings on untouched sections carry over; addressed comments resolve',async()=>{
  const c=await run(owner,w('comment.create',{deliverable:'D04-QC',version:1,text:'Keep the condition about documented expenses.',anchor:{section:'S02',quote:'50 €'}}),'web')
  assert.equal(c.number,2,'findings and comments share one numbered list')
  await assert.rejects(run(owner,w('revision.request',{deliverable:'D04-QC',n:1}),'web'),err(409,/not the current version of D04/))
  const asked=await run(owner,w('revision.request',{deliverable:'D04-ST',n:1}),'web')
  assert.equal(asked.revision.version,'v1');assert.equal(asked.revision.threads,2)
  let read=await run(owner,r('project.read'))
  assert.equal(read.documents.find(d=>d.id==='D04').final.status,'revision_requested')
  assert.deepEqual(read.next,{deliverable:'D04-DR',document:'D04',step:'DR',revise:true,run:2})
  const ctx=await run(owner,r('step.context',{}),'Claude')
  assert.equal(ctx.revise,true);assert.equal(ctx.run,2);assert.equal(ctx.input.deliverable,'D04-ST');assert.equal(ctx.input.version,'v1')
  assert.deepEqual(ctx.threads.map(t=>[t.deliverable,t.number]),[['D04-QC',1],['D04-QC',2]],'a revision answers every open comment of the document')
  await assert.rejects(run(owner,w('version.save',{deliverable:'D04-DR',base:1,changes:{sections:[section('S09','x')],remove:['S09']}}),'Claude'),err(400))
  const rev=await run(owner,w('version.save',{deliverable:'D04-DR',base:1,
    changes:{sections:[section('S02','Dokumentierte Reisekosten werden bis 50 € pro Besuch erstattet.')]},
    addressed:[{thread:2,deliverable:'D04-QC',reply:'Rewrote S02 to keep the documented-expenses condition.'}]}),'Claude')
  assert.deepEqual([rev.n,rev.run,rev.version],[2,2,'v2'])
  read=await run(owner,r('project.read'))
  const d04=read.documents.find(d=>d.id==='D04')
  assert.deepEqual([d04.final.status,d04.final.version,d04.final.run],['revision_running',1,1],'the final column still opens v1 (BOARD-4)')
  await run(owner,w('version.save',{deliverable:'D04-CL',base:1}),'Claude')
  await run(owner,w('version.save',{deliverable:'D04-QC',base:1,changes:{sections:[section('S02','Dokumentierte Reisekosten werden bis 50 € pro Besuch erstattet.')]},
    claims:[{section:'S02',text:'bis 50 € pro Besuch',kind:'source',source:{name:'Country operations manual',locator:'DE §3',quote:'Documented travel expenses may be reimbursed up to €50 per visit.'}}]}),'Claude')
  const st=await run(owner,w('version.save',{deliverable:'D04-ST',base:1}),'Claude')
  assert.equal(st.version,'v2')
  const fin=await run(owner,r('deliverable.read',{deliverable:'D04-ST'}))
  assert.deepEqual(fin.version.content.sections.map(s=>s.blocks[0].text),['Besuch in Woche 12.','Dokumentierte Reisekosten werden bis 50 € pro Besuch erstattet.'])
  assert.equal(fin.final.status,'ready_for_review');assert.equal(fin.final.run,2)
  const qc=await run(owner,r('deliverable.read',{deliverable:'D04-QC'}))
  assert.deepEqual(qc.version.claims.map(x=>x.section),['S02'])
  assert.deepEqual(qc.threads.map(t=>[t.number,t.status,t.resolved_by,t.addressed_in]),[[1,'resolved','system',null],[2,'open',null,2]])
  assert.equal(qc.threads[1].replies[0].source,'Claude')
})

// Changed by design (VER-6): a new Draft starts a new run; later steps are not "source changed", they are the next steps.
test('VER-6: no cascade; a new Draft is a new run and the later steps follow in it',async()=>{
  const read=await run(owner,r('project.read'))
  const d01=read.documents.find(d=>d.id==='D01')
  assert.equal(d01.final.status,'ready_for_review')
  await run(owner,w('version.save',{deliverable:'D01-DR',base:1,changes:{sections:[section('S01','The study enrols adults aged 18 to 75.')]}}),'Claude')
  const after=(await run(owner,r('project.read'))).documents.find(d=>d.id==='D01')
  assert.deepEqual(after.cells.map(c=>[c.status,c.sourceChanged??false]),[['done',false],['running',false],['not_started',false],['not_applicable',false]])
  const rerun=await run(owner,w('version.save',{deliverable:'D01-CL',base:1}),'Claude')
  assert.equal(rerun.status.status,'done');assert.equal(rerun.run,2)
})

test('only the owner approves, in the app, the current final version; open comments do not prevent it',async()=>{
  const read=await run(owner,r('project.read'))
  assert.equal(read.next.deliverable,'D01-QC','a document mid-run finishes first')
  await assert.rejects(run(owner,w('approval.create',{deliverable:'D01-QC',n:1}),'web'),err(409,/being made/))
  await run(owner,w('version.save',{deliverable:'D01-QC',base:1,content:doc(section('S01','The study enrols adults aged 18 to 75.'))}),'Claude')
  await assert.rejects(run(owner,w('approval.create',{deliverable:'D01-QC',n:2}),'Claude'),err(403))
  await assert.rejects(run(owner,w('approval.create',{deliverable:'D01-QC',n:1}),'web'),err(409,/current version/))
  await assert.rejects(run(owner,w('approval.create',{deliverable:'D01-CL',n:2}),'web'),err(409,/final version/))
  await run(owner,w('approval.create',{deliverable:'D01-QC',n:2}),'web')
  const d01=(await run(owner,r('project.read'))).documents.find(d=>d.id==='D01')
  assert.deepEqual([d01.final.status,d01.final.step,d01.final.version,d01.final.run],['approved','QC',2,2])
  await run(owner,w('version.save',{deliverable:'D01-DR',base:2,changes:{sections:[section('S01','Adults aged 18 to 75.')]}}),'Claude')
  const kept=(await run(owner,r('project.read'))).documents.find(d=>d.id==='D01')
  assert.deepEqual([kept.final.status,kept.final.version,kept.final.run],['revision_running',2,2],'the approved version stays shown until the new one is finished')
})

// Changed by design (VER-2): only a final version is restored, as a new version; checkpoints are read-only in History.
test('restore makes an earlier final version the next version',async()=>{
  const r1=await run(owner,r('deliverable.read',{deliverable:'D04-ST'}))
  const cur=r1.version.n
  await assert.rejects(run(owner,w('version.restore',{deliverable:'D04-ST',n:1,base:cur}),'Claude'),err(403))
  await assert.rejects(run(owner,w('version.restore',{deliverable:'D04-QC',n:1,base:2}),'web'),err(409,/final version/))
  const res=await run(owner,w('version.restore',{deliverable:'D04-ST',n:1,base:cur}),'web')
  assert.deepEqual([res.n,res.run],[cur+1,3])
  const r2=await run(owner,r('deliverable.read',{deliverable:'D04-ST'}))
  assert.equal(r2.version.restored_from,1)
  assert.equal(r2.final.status,'ready_for_review');assert.equal(r2.final.run,3)
  const h=await run(owner,r('document.history',{document:'D04'}))
  assert.deepEqual(h.runs.map(x=>x.version),['v3','v2','v1']);assert.equal(h.current,'v3')
  assert.deepEqual(h.runs[1].checkpoints.map(x=>x.label),['v2·draft','v2·checklist','v2·source-qc','v2·style'])
})

test('sharing needs the Team plan; roles and scopes limit what people see and do',async()=>{
  await assert.rejects(run(owner,w('share.create',{email:reviewer.email,scope:'document',document:'D04',role:'commenter'}),'web'),err(402))
  await pg.query("UPDATE ctis.account SET plan='team' WHERE user_id=$1",[owner.id])
  await assert.rejects(run(owner,w('share.create',{email:reviewer.email,scope:'document',document:'D04',role:'commenter'}),'Claude'),err(403))
  await run(owner,w('share.create',{email:reviewer.email,scope:'document',document:'D04',role:'commenter'}),'web')
  await run(owner,w('share.create',{email:editor.email,scope:'project',role:'editor'}),'web')
  await assert.rejects(run(stranger,r('project.read')),err(404))
  const seen=await run(reviewer,r('project.read'))
  assert.deepEqual(seen.documents.map(d=>d.id),['D04']);assert.equal(seen.next,null)
  assert.equal((await run(reviewer,r('deliverable.read',{deliverable:'D04-QC'}))).resources,null,'document shares do not see sources')
  await assert.rejects(run(reviewer,r('deliverable.read',{deliverable:'D01-DR'})),err(404))
  const n=(await run(reviewer,r('deliverable.read',{deliverable:'D04-QC'}))).version.n
  await run(reviewer,w('comment.create',{deliverable:'D04-QC',version:n,text:'@Alex please check',mentions:[owner.email]}),'web')
  await assert.rejects(run(reviewer,w('comment.create',{deliverable:'D04-QC',version:n,text:'x',mentions:[stranger.email]}),'web'),err(400,/Invite/))
  await assert.rejects(run(reviewer,w('version.save',{deliverable:'D04-QC',base:n,changes:{sections:[section('S01','x')]}}),'Claude'),err(403,/comment/))
  await assert.rejects(run(reviewer,w('run.continue',{document:'D04'}),'web'),err(403))
  // A project editor can run the plan through their own assistant, but cannot plan, share or approve.
  assert.ok((await run(editor,r('next.step'))).deliverable)
  await assert.rejects(run(editor,w('plan.save',plan),'Claude'),err(403))
  await assert.rejects(run(editor,w('approval.create',{deliverable:'D04-ST',n:1}),'web'),err(403))
  const list=await run(editor,{op:'project.list',input:{}})
  assert.equal(list.shared[0].owner_name,'Alex Morgan')
  // When the Team plan lapses, shared access stops; the owner keeps everything.
  await pg.query("UPDATE ctis.account SET paid_until=now()-interval '1 day' WHERE user_id=$1",[owner.id])
  await assert.rejects(run(editor,r('project.read')),err(404))
  assert.ok((await run(owner,r('project.read'))).documents.length)
  await pg.query("UPDATE ctis.account SET paid_until=NULL WHERE user_id=$1",[owner.id])
})

test('sources: project list, document overrides and the snapshot on each version',async()=>{
  const p=await run(owner,{...w('resource.record',{category:'source',name:'EX-101 protocol',type:'Protocol',version:'3.0',doc_date:'2026-09-14'})},'Claude')
  const m=await run(owner,{...w('resource.record',{category:'source',name:'Country operations manual',type:'Study manual',version:'2.0',attach_to_project:false})},'Claude')
  assert.equal(p.attached,true);assert.equal(m.attached,false)
  await run(owner,w('document.resources.set',{document:'D04',add:[m.resource]}),'web')
  const read=await run(owner,r('deliverable.read',{deliverable:'D04-QC'}))
  assert.deepEqual(read.resources.map(x=>x.name).sort(),['Country operations manual','EX-101 protocol'])
  const d07=(await run(owner,r('deliverable.read',{deliverable:'D07-DR'})))
  assert.deepEqual(d07.resources.map(x=>x.name),['EX-101 protocol'])
  const saved=await run(owner,w('version.save',{deliverable:'D07-DR',base:0,content:doc(section('S01','Visita en la semana 12.'))}),'Claude')
  const v=(await run(owner,r('deliverable.read',{deliverable:'D07-DR'}))).version
  assert.equal(saved.n,1);assert.deepEqual(v.resources.map(x=>x.version),['3.0'])
  await run(owner,w('resources.set',{resources:[]}),'web')
  assert.deepEqual((await run(owner,r('deliverable.read',{deliverable:'D07-DR'}))).version.resources.map(x=>x.name),['EX-101 protocol'],'snapshots never change')
})

test('duplicate copies the plan and the sources and templates, but no deliverables',async()=>{
  await assert.rejects(run(owner,w('project.duplicate',{code:'EX-101-SM1',name:'EX-101 substantial modification 1'}),'Claude'),err(403))
  const copy=await run(owner,w('project.duplicate',{code:'EX-101-SM1',name:'EX-101 substantial modification 1'}),'web')
  const read=await run(owner,{op:'project.read',project:copy.project.id,input:{}})
  assert.deepEqual(read.documents.map(d=>d.id),['D01','D04','D07'])
  assert.ok(read.documents.every(d=>d.cells.every(c=>c.version===null)))
  assert.equal(read.documents[0].cells.at(-1).status,'not_applicable')
  assert.deepEqual(read.next,{deliverable:'D01-DR',document:'D01',step:'DR',run:1})
  const d04=await run(owner,{op:'deliverable.read',project:copy.project.id,input:{deliverable:'D04-QC'}})
  assert.equal(d04.version,null);assert.deepEqual(d04.threads,[])
  assert.deepEqual(d04.resources.map(x=>x.name),['Country operations manual'],'document overrides are copied')
  await assert.rejects(run(editor,{op:'project.read',project:copy.project.id,input:{}}),err(404),'shares are not copied')
})

// Replaces "moving on needs the user" (RUN-2 removed continue_past): RUN-3 refusals say where the document is, and
// RUN-11 marks a step that keeps being refused as Failed until a person clicks Continue.
test('RUN-3, RUN-11: refusals return the latest checkpoint and the next step; three refusals of a step mark the run failed',async()=>{
  const ask={deliverable:'D07-QC',base:0,content:doc(section('S01','Visita en la semana 12.'))}
  await assert.rejects(run(owner,w('version.save',ask),'Claude'),e=>e.status===409&&e.details.blocked_by==='D07-CL'&&e.details.latest.deliverable==='D07-DR'&&e.details.next==='D07-CL')
  await assert.rejects(run(owner,w('version.save',{deliverable:'D07-DR',base:0,content:doc(section('S01','x'))}),'Claude'),e=>e.status===409&&e.details.current===1&&e.details.next==='D07-CL')
  const bad={deliverable:'D07-CL',base:0,content:doc(section('S01','Visita en la semana 12.')),findings:[{category:'comment',text:'A remark'}]}
  for(let k=0;k<3;k++)await assert.rejects(run(owner,w('version.save',bad),'Claude'),err(400,/Findings are only/))
  let d07=(await run(owner,r('project.read'))).documents.find(d=>d.id==='D07')
  assert.equal(d07.final.status,'failed');assert.match(d07.final.reason,/Findings are only/)
  const next=await run(owner,r('next.step'),'Claude')
  assert.notEqual(next.deliverable,'D07-CL','a failed run waits for Continue')
  const cont=await run(owner,w('run.continue',{document:'D07'}),'web')
  assert.equal(cont.next,'D07-CL')
  d07=(await run(owner,r('project.read'))).documents.find(d=>d.id==='D07')
  assert.notEqual(d07.final.status,'failed')
  const saved=await run(owner,w('version.save',{...bad,findings:[{category:'missing',text:'Provide the local study contact.',section:'S01'}]}),'Claude')
  assert.equal(saved.status.status,'done');assert.equal(saved.next.deliverable,'D07-QC','nothing stops the run (RUN-2)')
})

// December 2026 style: the Continue button is gone. When the user asks, the assistant resumes a failed run itself.
// Changed by design (December 2026, round 13, the OpenAI scan): get_ctis_step is read-only, so resuming moved from
// step.context resume: true to run.start (save_ctis action start_run) with resume: true; step.context refuses resume.
test('Resume: save_ctis start_run with resume: true clears a failed run so it runs again; reading a step writes nothing',async()=>{
  const bad={deliverable:'D07-QC',base:0,content:doc(section('S01','Visita en la semana 12.')),findings:[{category:'comment',text:'A remark'}]}
  for(let k=0;k<3;k++)await assert.rejects(run(owner,w('version.save',bad),'Claude'),err(400,/Findings are only/))
  assert.equal((await run(owner,r('project.read'))).documents.find(d=>d.id==='D07').final.status,'failed')
  assert.notEqual((await run(owner,r('next.step'),'Claude')).deliverable,'D07-QC','a failed run is not offered without resume')
  const before=(await pg.query('SELECT * FROM ctis.run_state ORDER BY project_id,document_id')).rows
  const plain=await run(owner,r('step.context',{deliverable:'D07-QC'}),'Claude')
  assert.equal(plain.deliverable,'D07-QC')
  await run(owner,r('step.context'),'Claude')
  assert.deepEqual((await pg.query('SELECT * FROM ctis.run_state ORDER BY project_id,document_id')).rows,before,'reading a step writes no run state')
  assert.equal((await run(owner,r('project.read'))).documents.find(d=>d.id==='D07').final.status,'failed','reading the step alone does not clear it')
  await assert.rejects(run(owner,r('step.context',{deliverable:'D07-QC',resume:true}),'Claude'),err(400))
  await assert.rejects(run(reviewer,w('run.start',{resume:true}),'Claude'),err(403))
  const resumed=await run(owner,w('run.start',{deliverable:'D07-QC',resume:true}),'Claude')
  assert.deepEqual(resumed.resumed,['D07']);assert.equal(resumed.next.deliverable,'D07-QC','the run resumes where it stopped');assert.equal(resumed.running,true)
  assert.equal((await run(owner,r('project.read'))).documents.find(d=>d.id==='D07').final.status,'running')
  const {entries}=await run(owner,{op:'logs',input:{limit:10}})
  assert.ok(entries.some(e=>e.action==='run.continued'&&e.target==='D07'&&e.source==='Claude'))
})

test('every change is in Logs with who and through which client',async()=>{
  const {entries}=await run(owner,{op:'logs',input:{limit:100}})
  const actions=new Set(entries.map(e=>e.action))
  for(const a of ['project.created','plan.saved','version.saved','run.continued','revision.requested','version.restored','final.approved','share.created','comment.created','project.duplicated'])assert.ok(actions.has(a),a)
  assert.ok(entries.some(e=>e.action==='version.saved'&&e.source==='Claude'&&e.actor_name==='Alex Morgan'))
  assert.ok(entries.some(e=>e.action==='final.approved'&&e.source==='web'))
})
