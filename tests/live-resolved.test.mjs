// Scope 0.1.22: the workspace's change check (§2), resolved = ignored (§8), and retries after a connector error (§3, §6).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {retrying,transientError} from '../mcp/http.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Kim'}
const doc=text=>({title:'',sections:[{id:'S01',heading:'',blocks:[{type:'paragraph',text}]}]})

async function setup(t){
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const run=ctis(db)
  const created=await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-9',name:'EX-9'}},'web')
  const project=created.project.id
  await run(owner,{op:'plan.save',project,requestId:randomUUID(),revision:0,input:{steps:[{type:'draft'},{type:'checklist'}],
    documents:[{id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',filename:'EX9_COV'}]}},'web')
  const w=(op,input,who='Claude')=>run(owner,{op,project,input,requestId:randomUUID()},who)
  const r=(op,input={},who='Claude')=>run(owner,{op,project,input},who)
  return {run,project,w,r}
}

test('§2: the change stamp moves with every change, and says whether someone else made it',async t=>{
  const {run,project,w,r}=await setup(t)
  const stamp=async(input={},who='web')=>r('workspace.stamp',input,who)
  const first=await stamp()
  assert.match(first.stamp,/^\d+$/);assert.equal(first.others,false)
  await w('version.save',{deliverable:'D01-DR',base:0,content:doc('Dear committee.')},'Claude')
  const afterAssistant=await stamp({since:first.stamp})
  assert.ok(BigInt(afterAssistant.stamp)>BigInt(first.stamp));assert.equal(afterAssistant.others,true,'the assistant saved: the view redraws')
  await w('comment.create',{deliverable:'D01-DR',version:1,text:'Name the committee.'},'web')
  const own=await stamp({since:afterAssistant.stamp})
  assert.ok(BigInt(own.stamp)>BigInt(afterAssistant.stamp));assert.equal(own.others,false,'its own comment is drawn already')
  assert.equal((await stamp({since:own.stamp})).others,false,'nothing new')
  // The same person in Claude's workspace view is another client: the browser redraws for it.
  const c2=await w('comment.create',{deliverable:'D01-DR',version:1,text:'And the date.'},'Claude workspace')
  const fromClaude=await stamp({since:own.stamp})
  assert.equal(fromClaude.others,true)
  // A reply or an edit by someone else moves no status: the stamp moves, but nothing to redraw.
  await w('thread.reply',{deliverable:'D01-DR',number:c2.number??2,text:'Noted.'},'Claude')
  const replied=await stamp({since:fromClaude.stamp})
  assert.notEqual(replied.stamp,fromClaude.stamp);assert.equal(replied.others,false,'a reply is not a status change')
  // Without a project: every project of the owner (the projects page).
  const all=await run(owner,{op:'workspace.stamp',input:{}},'web')
  assert.equal(all.stamp,(await stamp()).stamp)
  // What is on screen comes with its stamp, so a change before the first check is not missed.
  assert.equal((await r('project.read')).stamp,all.stamp)
  assert.equal((await run(owner,{op:'project.list',input:{}},'web')).stamp,all.stamp)
  await assert.rejects(stamp({since:'not a number'}),e=>e.status===400)
  const stranger={id:'u:other',email:'o@example.org',firstName:'O',lastName:'P'}
  await assert.rejects(run(stranger,{op:'workspace.stamp',project,input:{}},'web'),e=>e.status===404||e.status===403)
})

// Changed by design (RUN-3, VER-1): a step saves once per run, so each later report is a new run (Draft, then Checklist).
test('§8: a finding a person resolved is ignored; one the run resolved is raised again',async t=>{
  const {w,r}=await setup(t)
  const finding={category:'missing',severity:'input_required',text:'Add the sponsor contact person.',section:'S01',key:'contact'}
  const first=await w('version.save',{deliverable:'D01-DR',base:0,content:doc('Dear committee.'),findings:[finding]})
  const number=first.findings[0].number
  await w('thread.resolve',{deliverable:'D01-DR',number},'web')
  // The next step's context lists it as ignored, with the rule.
  const ctx=await r('step.context',{deliverable:'D01-CL'})
  assert.deepEqual(ctx.resolved_by_people.map(x=>x.number),[number])
  assert.match(ctx.resolved_rule,/treat it as ignored/)
  const runOf=async(n,text,findings)=>{const dr=await w('version.save',{deliverable:'D01-DR',base:n,content:doc(text),findings});await w('version.save',{deliverable:'D01-CL',base:n});return dr}
  await w('version.save',{deliverable:'D01-CL',base:0})
  // A later run that reports it again keeps it resolved and says so. Changed by design (REV-6): while the text it was
  // about is unchanged (the later run keeps the same section text).
  const again=await runOf(1,'Dear committee.',[finding])
  assert.deepEqual(again.findings,[]);assert.deepEqual(again.ignored.map(x=>x.number),[number])
  const read=await r('deliverable.read',{deliverable:'D01-DR'})
  const thread=read.threads.find(x=>x.number===number)
  assert.ok(!thread||thread.status==='resolved','still resolved')
  // A finding the run itself superseded (resolved by the system) comes back when it is reported again.
  const other={...finding,key:'date',text:'Add the date.'}
  const third=await runOf(2,'Dear committee 3.',[other])
  await runOf(3,'Dear committee 4.',[])
  const fifth=await runOf(4,'Dear committee 5.',[other])
  assert.equal(fifth.findings[0].number,third.findings[0].number,'same thread, opened again');assert.equal(fifth.ignored,undefined)
})

// Changed by design (REV-4): the revision is asked for on the final version and runs from Draft.
test('§8: a revision whose comments were all resolved closes with empty changes and no new version',async t=>{
  const {w,r}=await setup(t)
  await w('version.save',{deliverable:'D01-DR',base:0,content:doc('Dear committee.')})
  await w('version.save',{deliverable:'D01-CL',base:0})
  const c1=await w('comment.create',{deliverable:'D01-CL',version:1,text:'Name the committee.'},'web')
  await w('comment.create',{deliverable:'D01-CL',version:1,text:'Add the date.'},'web')
  await w('revision.request',{deliverable:'D01-CL',n:1},'web')
  await w('thread.resolve',{deliverable:'D01-CL',number:c1.number??1},'web')
  const ctx=await r('step.context',{deliverable:'D01-CL',revise:true})
  assert.equal(ctx.deliverable,'D01-DR','a revision starts at the first step')
  assert.ok(ctx.resolved_by_people?.length,'the resolved comment is listed as ignored')
  const open=ctx.threads.filter(x=>x.status!=='resolved')
  const saved=await w('version.save',{deliverable:'D01-DR',base:1,changes:{sections:[]},addressed:open.map(x=>({thread:x.number,deliverable:x.deliverable,reply:'Left blank for you to fill in.'}))})
  assert.equal(saved.unchanged,true);assert.equal(saved.n,1,'no new version')
  const read=await r('deliverable.read',{deliverable:'D01-CL'})
  assert.equal(read.versions.length,1);assert.ok(!read.revision,'the request is done')
  assert.ok(read.threads.some(x=>x.replies?.some(y=>y.text==='Left blank for you to fill in.')),'the answer is posted')
  assert.notEqual((await r('next.step')).revise,true,'the run moves on')
  // Outside a requested revision, empty changes are not a save.
  await assert.rejects(w('version.save',{deliverable:'D01-DR',base:1,changes:{sections:[]}}),e=>e.status>=400)
})

test('§3, §6: a dropped database connection is retried; other errors are not',async()=>{
  let n=0
  const flaky=()=>{if(++n<3)throw Object.assign(new Error('Connection terminated unexpectedly'));return 'ok'}
  assert.equal(await retrying(flaky,{delays:[1,1]}),'ok');assert.equal(n,3)
  n=0
  await assert.rejects(retrying(()=>{n++;throw Object.assign(new Error('Thread #4 is already resolved'),{status:409})},{delays:[1]}),/already resolved/)
  assert.equal(n,1,'an answer from the store is not retried')
  n=0
  await assert.rejects(retrying(()=>{n++;throw new Error('ECONNRESET')},{tries:2,delays:[1]}),/ECONNRESET/);assert.equal(n,2,'at most tries')
  assert.equal(transientError(Object.assign(new Error('x'),{code:'57P01'})),true,'admin shutdown')
  assert.equal(transientError(Object.assign(new Error('Connection terminated'),{status:500})),false)
})
