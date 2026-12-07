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

// Changed by design (REV-4, RUN-17): the request is on the document's finished version; the revision is a new run from
// Draft; it comes before the next new document, and after its first step the run goes on through its own steps.
test('§5.7: a revision asked for in the workspace comes first; its save marks it done and the run continues',async t=>{
  const {run,project,w,r}=await setup(t,{documents:[
    {id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',filename:'EX8_COV'},
    {id:'D02',name:'Recruitment arrangements',part:'II',country:'DE',language:'de',filename:'EX8_REC'}],steps:[{type:'draft'},{type:'checklist'}]})
  await w('version.save',{deliverable:'D01-DR',base:0,content:doc('Dear committee.')})
  const cl=await w('version.save',{deliverable:'D01-CL',base:0,content:doc('Dear committee.')})
  assert.equal(cl.next.deliverable,'D02-DR')
  // The user comments on the version and clicks Revise: people only, on the current final version.
  await w('comment.create',{deliverable:'D01-DR',version:1,text:'Address the letter to the ethics committee by name.'},'web')
  await assert.rejects(w('revision.request',{deliverable:'D01-CL',n:1}),err(403,/Only a person/))
  await assert.rejects(w('revision.request',{deliverable:'D01-CL',n:2},'web'),err(409,/not the current version/))
  await assert.rejects(w('revision.request',{deliverable:'D01-DR',n:1},'web'),err(409,/not the current version/))
  const rq=await w('revision.request',{deliverable:'D01-CL',n:1},'Claude workspace')
  // Changed by design (REV-3): the request also counts the answers it includes.
  assert.deepEqual(rq.revision,{n:1,version:'v1',by:'Alex Kim',threads:1,answers:0})
  assert.equal((await r('deliverable.read',{deliverable:'D01-DR'})).revision.n,1,'the view shows "Revision requested" from the server')
  assert.deepEqual(await r('next.step'),{deliverable:'D01-DR',document:'D01',step:'DR',revise:true,run:2})

  // Any later turn: get_ctis_step without a deliverable returns the revision context.
  const call=(name,args)=>invoke(name,args,q=>run(owner,q,'Claude')).then(x=>{assert.ok(!x.isError,x.content?.[0]?.text);return x.structuredContent.result})
  const step=await call('get_ctis_step',{project})
  assert.equal(step.deliverable,'D01-DR');assert.equal(step.revise,true);assert.ok(step.revision,'the revision context')
  assert.equal(step.threads.length,1);assert.match(step.output,/changes against D01 v1 \(only the changed sections\)/)
  assert.match(step.next,/names the next step of this revision/)
  assert.match(step.instructions.find(i=>i.id==='revision').text,/retry with the same `request_id`/)

  // The save marks it done; the result's next is the following step of the revision run, not the revision again.
  const saved=await call('save_ctis',{action:'save_version',request_id:randomUUID(),project,deliverable:'D01-DR',base:1,
    changes:{sections:[{id:'S01',heading:'',blocks:[{type:'paragraph',text:'Dear Ethics Committee of Berlin.'}]}]},addressed:[{thread:1,deliverable:'D01-DR',reply:'Addressed to the Berlin committee.'}]})
  assert.equal(saved.n,2);assert.equal(saved.version,'v2');assert.equal(saved.next.revise,undefined)
  assert.equal(saved.next.deliverable,'D01-CL','the revision run continues with its Checklist')
  assert.equal((await r('deliverable.read',{deliverable:'D01-DR'})).revision,null)
  const cl2=await w('version.save',{deliverable:'D01-CL',base:1})
  assert.equal(cl2.version,'v2');assert.equal(cl2.next.deliverable,'D02-DR')
  // A request can be cancelled, and then does not hold the run.
  await w('revision.request',{deliverable:'D01-CL',n:2},'web')
  await w('revision.cancel',{deliverable:'D01-CL'},'web')
  assert.equal((await r('next.step')).revise,undefined)
})

// Changed by design (RUN-20): an unapproved reference never pauses the run; going ahead (set_reference_use) only leaves
// out the comment that names the reference version.
test('§5.8, RUN-20: an unapproved reference does not pause; going ahead once leaves out the comment on the next adapted documents',async t=>{
  const planning={populations:[{id:'adults',label:'Adults'}],part1_scope:'completed_outside',reference_package:{country:'DE',language:'de'}}
  const d=(id,country,language,extra={})=>({id,name:'SIS and ICF – '+country,part:'II',country,language,code:'L1_SIS-ICF',variant:'adults',filename:'X_'+id,population:'adults',...extra})
  const {run,project,w,r,revision}=await setup(t,{countries:['DE','ES','FR'],planning,steps:[{type:'draft'}],
    documents:[d('D01','DE','de'),d('D02','ES','es',{based_on:'D01'}),d('D03','FR','fr',{based_on:'D01'})]})
  const v=await w('version.save',{deliverable:'D01-DR',base:0,content:doc('Deutscher Text.')})
  assert.equal(v.next.deliverable,'D02-DR');assert.equal(v.next.unapproved_reference,undefined,'no pause')
  const es=await w('version.save',{deliverable:'D02-DR',base:0,content:doc('Texto.')})
  assert.deepEqual(es.findings.map(f=>f.severity),['flagged'],'the comment names the reference version, and does not block')
  // The user says: go ahead with the current version, for every adapted document.
  const call=(args)=>invoke('save_ctis',{request_id:randomUUID(),project,...args},q=>run(owner,q,'Claude')).then(x=>{assert.ok(!x.isError,x.content?.[0]?.text);return x.structuredContent.result})
  const use=await call({action:'set_reference_use'})
  assert.equal(use.next.deliverable,'D03-DR')
  assert.match(use.next_hint,/Continue now with get_ctis_step \(next is D03-DR\)/)
  const ctx=await r('step.context',{})
  assert.doesNotMatch(ctx.next,/ask the user/,'get_ctis_step does not ask')
  assert.match(ctx.reference.note,/left out: the user chose to go ahead/)
  const fr=await w('version.save',{deliverable:'D03-DR',base:0,content:doc('Texte.')})
  assert.deepEqual(fr.findings,[],'no comment once the user chose to go ahead')
  // A plan save keeps the decision; forgetting it brings the comment back.
  const plan=await r('project.read')
  await w('plan.save',{planning,steps:[{type:'draft'}],documents:[d('D01','DE','de'),d('D02','ES','es',{based_on:'D01'}),d('D03','FR','fr',{based_on:'D01'})]},'web',{revision:plan.project.revision})
  assert.ok((await r('project.read')).project.planning.reference_use)
  await w('reference.use',{use:'ask'})
  assert.match((await r('step.context',{deliverable:'D03-DR'})).reference.note,/non-blocking comment naming it\./)
  // Per document: only while it is adapted from the same reference.
  await w('reference.use',{document:'D03'})
  assert.match((await r('step.context',{deliverable:'D03-DR'})).reference.note,/left out/)
  await assert.rejects(w('reference.use',{document:'D01'}),err(409,/not adapted/))
  assert.ok(revision>=1)
})
