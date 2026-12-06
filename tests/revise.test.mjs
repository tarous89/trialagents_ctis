// Revise and continue (scope 0.1.21 §1.3): a revision the user asks for in the workspace is kept on the server, the run
// picks it up first and then continues; the user's choice to go ahead with an unapproved reference is remembered.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {fileURLToPath} from 'node:url'
import {invoke} from '../mcp/tools.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Kim'}
const doc=text=>({title:'',sections:[{id:'S01',heading:'',blocks:[{type:'paragraph',text}]}]})
const err=(status,re)=>e=>e.status===status&&(!re||re.test(e.message))

async function setup(t,plan){
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const run=ctis(db)
  const created=await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-8',name:'EX-8',countries:plan.countries??[]}},'web')
  const project=created.project.id
  const {countries,...input}=plan
  const saved=await run(owner,{op:'plan.save',project,requestId:randomUUID(),revision:0,input},'web')
  const w=(op,input,who='Claude',extra={})=>run(owner,{op,project,input,requestId:randomUUID(),...extra},who)
  const r=(op,input={})=>run(owner,{op,project,input},'Claude')
  return {run,project,w,r,revision:saved.project.revision}
}

test('§5.7: a revision asked for in the workspace comes first; its save marks it done and the run continues',async t=>{
  const {run,project,w,r}=await setup(t,{documents:[
    {id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',filename:'EX8_COV'},
    {id:'D02',name:'Recruitment arrangements',part:'II',country:'DE',language:'de',filename:'EX8_REC'}],steps:[{type:'draft'},{type:'checklist'}]})
  await w('version.save',{deliverable:'D01-DR',base:0,content:doc('Dear committee.')})
  const cl=await w('version.save',{deliverable:'D01-CL',base:0,content:doc('Dear committee.')})
  assert.equal(cl.next.deliverable,'D02-DR')
  // The user comments on the draft and clicks Revise and continue: people only, on the current version.
  await w('comment.create',{deliverable:'D01-DR',version:1,text:'Address the letter to the ethics committee by name.'},'web')
  await assert.rejects(w('revision.request',{deliverable:'D01-DR',n:1}),err(403,/Only a person/))
  await assert.rejects(w('revision.request',{deliverable:'D01-DR',n:2},'web'),err(409,/not the current version/))
  const rq=await w('revision.request',{deliverable:'D01-DR',n:1},'Claude workspace')
  assert.deepEqual(rq.revision,{n:1,by:'Alex Kim'})
  assert.equal((await r('deliverable.read',{deliverable:'D01-DR'})).revision.n,1,'the view shows "Revision requested" from the server')
  assert.deepEqual(await r('next.step'),{deliverable:'D01-DR',document:'D01',step:'DR',revise:true})

  // Any later turn: get_ctis_step without a deliverable returns the revision context.
  const call=(name,args)=>invoke(name,args,q=>run(owner,q,'Claude')).then(x=>{assert.ok(!x.isError,x.content?.[0]?.text);return x.structuredContent.result})
  const step=await call('get_ctis_step',{project})
  assert.equal(step.deliverable,'D01-DR');assert.equal(step.revise,true);assert.ok(step.revision,'the revision context')
  assert.equal(step.threads.length,1);assert.match(step.output,/changes \(only the changed sections\)/)
  assert.match(step.next,/follow the returned next unless the user asked for this revision only/)
  assert.match(step.instructions.find(i=>i.id==='revision').text,/retry with the same `request_id`/)

  // The save marks it done; the result's next is the following step, not the revision again.
  const saved=await call('save_ctis',{action:'save_version',request_id:randomUUID(),project,deliverable:'D01-DR',base:1,
    changes:{sections:[{id:'S01',heading:'',blocks:[{type:'paragraph',text:'Dear Ethics Committee of Berlin.'}]}]},addressed:[{thread:1,reply:'Addressed to the Berlin committee.'}]})
  assert.equal(saved.n,2);assert.equal(saved.next.revise,undefined)
  // The Checklist after it now shows Source changed (a person decides to rerun it), so the run goes on with D02.
  assert.equal(saved.next.deliverable,'D02-DR','the run continues with the following step')
  assert.equal((await r('deliverable.read',{deliverable:'D01-DR'})).revision,null)
  // A request for a version that is no longer current does not hold the run.
  await w('revision.request',{deliverable:'D01-DR',n:2},'web')
  await w('revision.cancel',{deliverable:'D01-DR'},'web')
  assert.equal((await r('next.step')).revise,undefined)
})

test('§5.8: going ahead with an unapproved reference once is remembered; the next adapted documents do not pause',async t=>{
  const planning={populations:[{id:'adults',label:'Adults'}],part1_scope:'completed_outside',reference_package:{country:'DE',language:'de'}}
  const d=(id,country,language,extra={})=>({id,name:'SIS and ICF – '+country,part:'II',country,language,code:'L1_SIS-ICF',variant:'adults',filename:'X_'+id,population:'adults',...extra})
  const {run,project,w,r,revision}=await setup(t,{countries:['DE','ES','FR'],planning,steps:[{type:'draft'}],
    documents:[d('D01','DE','de'),d('D02','ES','es',{based_on:'D01'}),d('D03','FR','fr',{based_on:'D01'})]})
  const v=await w('version.save',{deliverable:'D01-DR',base:0,content:doc('Deutscher Text.')})
  assert.equal(v.next.deliverable,'D02-DR');assert.equal(v.next.unapproved_reference.document,'D01','the run asks the first time')
  // The user says: go ahead with the current version, for every adapted document.
  const call=(args)=>invoke('save_ctis',{request_id:randomUUID(),project,...args},q=>run(owner,q,'Claude')).then(x=>{assert.ok(!x.isError,x.content?.[0]?.text);return x.structuredContent.result})
  const use=await call({action:'set_reference_use'})
  assert.equal(use.next.deliverable,'D02-DR');assert.equal(use.next.unapproved_reference,undefined)
  assert.match(use.next_hint,/Continue with get_ctis_step \(next is D02-DR\)/)
  const ctx=await r('step.context',{})
  assert.doesNotMatch(ctx.next,/ask the user/,'get_ctis_step does not ask again')
  const es=await w('version.save',{deliverable:'D02-DR',base:0,content:doc('Texto.')})
  assert.equal(es.next.deliverable,'D03-DR');assert.equal(es.next.unapproved_reference,undefined,'the next adapted document does not pause')
  // A plan save keeps the decision; forgetting it asks again.
  const plan=await r('project.read')
  await w('plan.save',{planning,steps:[{type:'draft'}],documents:[d('D01','DE','de'),d('D02','ES','es',{based_on:'D01'}),d('D03','FR','fr',{based_on:'D01'})]},'web',{revision:plan.project.revision})
  assert.equal((await r('next.step')).unapproved_reference,undefined)
  await w('reference.use',{use:'ask'})
  assert.equal((await r('next.step')).unapproved_reference.document,'D01')
  // Per document: only while it is adapted from the same reference.
  await w('reference.use',{document:'D03'})
  assert.equal((await r('next.step')).unapproved_reference,undefined)
  await assert.rejects(w('reference.use',{document:'D01'}),err(409,/not adapted/))
  assert.ok(revision>=1)
})
