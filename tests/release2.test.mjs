// Release 2 acceptance (docs/scope-single-final-deliverable.md §12): one run from Draft to Style that nothing stops, the
// quote check at Source QC (RUN-9), Style that keeps the facts (RUN-10) and an answer for the whole project (RUN-19).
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
const doc=text=>({title:'',sections:[{id:'S01',heading:'Study',blocks:[{type:'paragraph',text}]},{id:'S02',heading:'Contact',blocks:[{type:'paragraph',text:'[[Site contact]]'}]}]})

test('Release 2: a run nothing stops, quotes checked at Source QC, Style keeps the facts, a project answer reaches the next document',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCoreCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const run=ctis(db)
  const created=await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'R2-1',name:'R2-1',countries:['IE']}},'Claude')
  const project=created.project.id
  const w=(op,input,source='Claude',requestId=randomUUID())=>run(owner,{op,project,input,requestId},source)
  const protocol=await w('resource.record',{category:'source',name:'Protocol',type:'Protocol',version:'1',text:'The study enrols 120 adults aged 18 to 65 at three sites.',attach_to_project:true})
  const ib=await w('resource.record',{category:'source',name:'Investigator brochure',type:'IB',version:'2',attach_to_project:true})
  assert.equal(ib.passages,0,'recorded by name only')
  await run(owner,{op:'plan.save',project,revision:created.project.revision,requestId:randomUUID(),input:{steps:[{type:'draft'},{type:'qc'},{type:'style'}],
    documents:[{id:'D01',name:'Cover letter',part:'II',country:'IE',language:'en',code:'K1_cover-letter'},{id:'D02',name:'Recruitment',part:'II',country:'IE',language:'en',code:'K2_recruitment'}]}},'Claude')

  // RUN-2: a blocking finding at Draft does not stop the run; it is a comment on the version.
  const dr=await w('version.save',{deliverable:'D01-DR',base:0,content:doc('The study enrols 120 adults.'),
    findings:[{category:'decision',severity:'input_required',section:'S02',text:'Which site contact goes on the letter?'}]})
  assert.equal(dr.next.deliverable,'D01-QC','the next step of the same document, without a person')

  // RUN-4: the same request_id answers from its receipt; another payload under it is refused.
  const id=randomUUID(),claims=[{section:'S01',text:'120 adults',kind:'source',source:{resource:protocol.resource,quote:'enrols   120 adults'}}]
  // RUN-9: a quote that is not in the stored text is refused, with what was not found.
  await assert.rejects(w('version.save',{deliverable:'D01-QC',base:0,claims:[{section:'S01',text:'200 adults',kind:'source',source:{resource:protocol.resource,quote:'enrols 200 adults'}}]}),
    e=>e.status===422&&/not in the stored source text/.test(e.message)&&e.details.quotes_not_found[0].quote==='enrols 200 adults')
  const facts={names:[],dates:[],visit_schedule:[],contacts:[],compensation:[],insurance:[]}
  const qc=await w('version.save',{deliverable:'D01-QC',base:0,claims:[...claims,{section:'S01',text:'adults',kind:'source',source:{resource:ib.resource,quote:'Adults only.'}}],facts},'Claude',id)
  assert.deepEqual(qc.quotes,{checked:1,skipped:1},'whitespace normalised; the name-only source is counted, not refused')
  assert.deepEqual((await w('version.save',{deliverable:'D01-QC',base:0,claims:[...claims,{section:'S01',text:'adults',kind:'source',source:{resource:ib.resource,quote:'Adults only.'}}],facts},'Claude',id)).version,qc.version,'RUN-4: answered from the receipt')
  await assert.rejects(w('version.save',{deliverable:'D01-QC',base:0,claims},'Claude',id),e=>e.status===409)

  // RUN-11: those refusals counted; one refused save leaves the run Running, not Failed.
  assert.equal((await run(owner,{op:'project.read',project,input:{}},'web')).documents.find(d=>d.id==='D01').final.status,'running')

  // RUN-10: Style may not change a fact Source QC verified, unless the note names the change.
  await assert.rejects(w('version.save',{deliverable:'D01-ST',base:0,content:doc('The study enrols 150 adults.')}),e=>e.status===422&&/Style changes no fact/.test(e.message))
  const st=await w('version.save',{deliverable:'D01-ST',base:0,content:doc('The study enrols 120 adults.')})
  assert.equal(st.version,'v1')
  const plan=await run(owner,{op:'project.read',project,input:{}},'web'),d01=plan.documents.find(d=>d.id==='D01')
  assert.equal(d01.final.status,'ready_for_review');assert.equal(d01.final.blocking,1,'the Draft finding is a comment on v1')

  // RUN-19: a person's answer for the whole project is in the next document's step context.
  const thread=(await run(owner,{op:'deliverable.read',project,input:{deliverable:'D01-DR'}},'web')).threads.find(x=>x.severity==='input_required')
  await assert.rejects(w('thread.reply',{deliverable:'D01-DR',number:thread.number,text:'x',project:true},'Claude'),e=>e.status===403,'only a person')
  await w('thread.reply',{deliverable:'D01-DR',number:thread.number,text:'Dr Byrne, Dublin site, for every document.',project:true},'web')
  const next=await run(owner,{op:'step.context',project,input:{}},'Claude')
  assert.equal(next.deliverable,'D02-DR')
  assert.deepEqual(next.project_answers.map(a=>[a.question,a.text]),[['Which site contact goes on the letter?','Dr Byrne, Dublin site, for every document.']])
})
