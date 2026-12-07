// Populations, the reference package and documents adapted from a reference document (docs/TECHNICAL.md §1–§3).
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
let project,revision
const w=(op,input={},extra={})=>({op,project,input,requestId:randomUUID(),revision,...extra})
const doc=text=>({title:'',sections:[{id:'S01',heading:'',blocks:[{type:'paragraph',text}]}]})
const err=(status,re)=>e=>e.status===status&&(!re||re.test(e.message))

before(async()=>{await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))})
after(()=>pg.close())

const planning={populations:[{id:'single-dose-adults',label:'Single-dose adults'},{id:'multiple-dose-adults',label:'Multiple-dose adults'}],
  part1_scope:'completed_outside',reference_package:{country:'DE',language:'de'},format_choice:'country_format'}
const documents=[
  {id:'D01',name:'SIS and ICF – single dose – Spain',part:'II',country:'ES',language:'es',code:'L1_SIS-ICF',variant:'adults',filename:'X_L1_ES',population:'single-dose-adults',based_on:'D02'},
  {id:'D02',name:'SIS and ICF – single dose – Germany',part:'II',country:'DE',language:'de',code:'L1_SIS-ICF',variant:'adults',filename:'X_L1_DE',population:'single-dose-adults'}
]
const steps=[{type:'draft'}]

test('the plan stores populations and planning choices; the reference package runs first',async()=>{
  const created=await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-1',name:'EX-1',countries:['ES','DE']}},'Claude')
  project=created.project.id;revision=0
  await assert.rejects(run(owner,w('plan.save',{documents:[{...documents[0],based_on:'D01'},documents[1]],steps,planning}),'Claude'),err(400,/another document/))
  await assert.rejects(run(owner,w('plan.save',{documents:[{...documents[0],population:'children'},documents[1]],steps,planning}),'Claude'),err(400,/not one of the plan/))
  await assert.rejects(run(owner,w('plan.save',{documents:[documents[0],{...documents[1],based_on:'D01'}],steps,planning}),'Claude'),err(400,/cycle/))
  const saved=await run(owner,w('plan.save',{documents,steps,planning}),'Claude');revision=saved.project.revision
  assert.deepEqual(saved.project.planning.reference_package,{country:'DE',language:'de'})
  assert.equal(saved.project.planning.populations.length,2)
  assert.deepEqual(saved.documents.map(d=>d.id),['D02','D01'],'reference package first, although ES is the first country')
  assert.equal(saved.documents[0].reference_package,true)
  assert.deepEqual(saved.documents[1].reference,{document:'D02',approved:false})
  assert.deepEqual(saved.next,{deliverable:'D02-DR',document:'D02',step:'DR',run:1})
})

// Changed by design (RUN-20): no pause before drafting from an unapproved reference; the version gets a non-blocking
// comment naming the reference version, left out once the user chose to go ahead.
test('RUN-20: drafting from an unapproved reference does not pause; a comment names it; a later approval flags Reference changed',async()=>{
  const v=await run(owner,w('version.save',{deliverable:'D02-DR',base:0,content:doc('Deutscher Text.')}),'Claude')
  assert.equal(v.next.deliverable,'D01-DR');assert.equal(v.next.unapproved_reference,undefined,'no pause')
  const ctx=await run(owner,{op:'step.context',project,input:{deliverable:'D01-DR'}},'Claude')
  assert.equal(ctx.reference.document,'D02');assert.equal(ctx.reference.approved,false);assert.match(ctx.reference.note,/non-blocking comment/)
  assert.equal(ctx.reference.content.sections[0].blocks[0].text,'Deutscher Text.')
  assert.equal(ctx.document.population.label,'Single-dose adults');assert.equal(ctx.planning.format_choice,'country_format')
  assert.doesNotMatch(ctx.next,/ask the user/)
  const es=await run(owner,w('version.save',{deliverable:'D01-DR',base:0,content:doc('Texto en español.')}),'Claude')
  assert.equal(es.status.status,'done')
  assert.deepEqual(es.findings.map(f=>[f.severity,f.category]),[['flagged','decision']]);assert.match(es.findings[0].text,/Adapted from D02 .* v1, which is not approved yet/)
  await run(owner,w('approval.create',{deliverable:'D02-DR',n:1}),'web')
  const plan=await run(owner,{op:'project.read',project,input:{}},'web')
  const d01=plan.documents.find(d=>d.id==='D01')
  assert.equal(d01.cells[0].referenceChanged,true,'drafted from an unapproved version that has since been approved')
  assert.equal(d01.final.reference_changed,true)
  await run(owner,w('revision.request',{deliverable:'D01-DR',n:1}),'web')
  const ctx2=await run(owner,{op:'step.context',project,input:{}},'Claude')
  assert.equal(ctx2.revise,true);assert.equal(ctx2.reference.approved,true);assert.deepEqual(ctx2.reference.used_for_current,{document:'D02',step:'DR',n:1,approved:false})
  // Changed by design (REV-4): a revision saves changes only.
  const es2=await run(owner,w('version.save',{deliverable:'D01-DR',base:1,changes:{sections:doc('Texto revisado.').sections}}),'Claude')
  assert.equal(es2.status.status,'done','redrafted from the approved reference');assert.equal(es2.version,'v2')
  assert.equal((await run(owner,{op:'project.read',project,input:{}},'web')).documents.find(d=>d.id==='D01').final.reference_changed,undefined)
})
