// Blocking rules (scope 0.1.21 §1.2): a flagged finding is completed later and never stops the run; an Input required
// finding or a person's comment stops its document until a person acts, and Ignore and continue still lets it run on.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {invoke} from '../mcp/tools.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Kim'}
const section=(id,text)=>({id,heading:'',blocks:[{type:'paragraph',text}]})
const doc=(...sections)=>({title:'',sections})

async function setup(t){
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const run=ctis({transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))})
  const project=(await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-7',name:'EX-7'}},'web')).project.id
  await run(owner,{op:'plan.save',project,requestId:randomUUID(),revision:0,input:{documents:[
    {id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',filename:'EX7_COV'},
    {id:'D02',name:'Recruitment arrangements',part:'II',country:'DE',language:'de',filename:'EX7_REC'},
    {id:'D03',name:'Compliance with GDPR',part:'II',country:'DE',language:'de',filename:'EX7_GDPR'}],steps:[{type:'draft'},{type:'checklist'}]}},'web')
  const w=(op,input,who='Claude')=>run(owner,{op,project,input,requestId:randomUUID()},who)
  const r=(op,input={})=>run(owner,{op,project,input})
  return {run,project,w,r}
}

test('§5.5: only flagged findings keep the step done and the run moving; they stay listed and are carried to approval',async t=>{
  const {project,w,r,run}=await setup(t)
  const dr=await w('version.save',{deliverable:'D01-DR',base:0,content:doc(section('S01','Dear [[name of the contact person]],')),
    findings:[{category:'missing',severity:'flagged',text:'Add the name of the sponsor contact person.',section:'S01',key:'contact'}]})
  assert.equal(dr.status.status,'done','a flagged item never makes a step action_required')
  assert.deepEqual(dr.findings,[{number:1,category:'missing',severity:'flagged',text:'Add the name of the sponsor contact person.'}])
  assert.deepEqual(dr.next,{deliverable:'D01-CL',document:'D01',step:'CL'},'the next step runs')
  assert.deepEqual(dr.flagged,{step:1,document:1})
  // The assistant hears about it as something to complete later, never as a reason to stop.
  const hint=(await invoke('save_ctis',{action:'save_version',request_id:randomUUID(),project,deliverable:'D01-CL',base:0,content:doc(section('S01','Checked.'))},q=>run(owner,q,'Claude'))).structuredContent.result.next_hint
  assert.match(hint,/One flagged item in this document, to complete later \(not blocking\)\. Continue with get_ctis_step \(next is D02-DR\)/)
  // Listed on the deliverable and in the plan cell; carried into approval, which it does not block.
  const read=await r('deliverable.read',{deliverable:'D01-CL'})
  assert.deepEqual(read.flagged,{step:0,document:1});assert.equal(read.final.status,'awaiting_approval')
  const first=await r('deliverable.read',{deliverable:'D01-DR'})
  assert.equal(first.threads.find(x=>x.number===1).severity,'flagged')
  const cell=(await r('project.read')).documents.find(d=>d.id==='D01').cells[0]
  assert.equal(cell.status,'done');assert.equal(cell.flagged,1);assert.equal(cell.issues,0)
  await w('approval.create',{deliverable:'D01-CL',n:1},'web')
  assert.equal((await r('deliverable.read',{deliverable:'D01-CL'})).final.status,'approved')
  // Resolving a flagged item leaves the step as it was.
  const resolved=await w('thread.resolve',{deliverable:'D01-DR',number:1},'web')
  assert.equal(resolved.status.status,'done')
})

test('§5.5: an Input required finding or a person\'s comment stops the next step; Ignore and continue still works',async t=>{
  const {w,r}=await setup(t)
  const dr=await w('version.save',{deliverable:'D02-DR',base:0,content:doc(section('S01','Patients are recruited from clinic lists.')),
    findings:[{category:'decision',text:'Will you also advertise? It changes the section on advertising.',section:'S01'}]})
  assert.equal(dr.status.status,'action_required');assert.equal(dr.findings[0].severity,'input_required','the default')
  assert.notEqual(dr.next.document,'D02','the loop moves on to another document')
  await w('continue.set',{deliverable:'D02-DR',n:1},'web')
  const plan0=await r('project.read')
  assert.ok(!plan0.documents.find(d=>d.id==='D02').cells[1].blockedBy,'Ignore and continue lets the next step run')
  assert.ok((await w('version.save',{deliverable:'D02-CL',base:0,content:doc(section('S01','Checked.'))})).n)

  // A person's comment on an otherwise clean step stops it too.
  const d3=await w('version.save',{deliverable:'D03-DR',base:0,content:doc(section('S01','Data are processed under GDPR.'))})
  assert.equal(d3.status.status,'done')
  const c=await w('comment.create',{deliverable:'D03-DR',version:1,text:'Name the data protection officer.'},'web')
  assert.equal(c.status.status,'action_required')
  const plan=await r('project.read')
  assert.equal(plan.documents.find(d=>d.id==='D03').cells[0].status,'action_required')
  assert.notEqual(plan.next?.deliverable,'D03-CL')
})

test('ChatGPT: moving past open Input required findings is ctis_continue_past, not an argument of ctis_save_version',async t=>{
  const {w,run,project}=await setup(t)
  await w('version.save',{deliverable:'D02-DR',base:0,content:doc(section('S01','Clinic lists.')),findings:[{category:'decision',text:'Advertise too?'}]})
  const call=(name,args)=>invoke(name,{request_id:randomUUID(),project,...args},q=>run(owner,q,'ChatGPT'),undefined,'ChatGPT')
  const content=doc(section('S01','Checked.'))
  const refused=await call('ctis_save_version',{deliverable:'D02-CL',base:0,content})
  assert.ok(refused.isError);assert.match(refused.content[0].text,/ctis_continue_past/)
  assert.ok((await call('ctis_save_version',{deliverable:'D02-CL',base:0,content,continue_past:true})).isError,'not an argument of the everyday save')
  const moved=await call('ctis_continue_past',{deliverable:'D02-CL',base:0,content})
  assert.ok(!moved.isError,moved.content?.[0]?.text);assert.equal(moved.structuredContent.result.n,1)
})
