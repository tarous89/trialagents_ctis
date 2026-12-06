// The revision context (get_ctis_step revise: true) carries what a revision uses, not the planning material of a first run.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCatalogDir} from '../app/server/catalog-files.mjs'

test('revise: no planning checklist, no template text, claims only in Source QC',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const run=ctis(db),owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Morgan'}
  const created=await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'BX-1',name:'BX-1',submission_type:'initial application',countries:['IE','DE']}},'Claude')
  const project=created.project.id
  await run(owner,{op:'plan.save',project,revision:created.project.revision,requestId:randomUUID(),input:{steps:[{type:'draft'},{type:'qc'}],
    documents:[{id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'}]}},'Claude')
  const content={title:'Cover letter',sections:[{id:'S01',heading:'Letterhead',blocks:[{type:'paragraph',text:'[[Sponsor letterhead]]'}]}]}
  for(const deliverable of ['D01-DR','D01-QC']){
    await run(owner,{op:'version.save',project,requestId:randomUUID(),input:{deliverable,base:0,content}},'Claude')
    await run(owner,{op:'comment.create',project,requestId:randomUUID(),input:{deliverable,version:1,text:'Use the sponsor address from the protocol.',anchor:{section:'S01'}}},'web')
    if(deliverable==='D01-DR')await run(owner,{op:'continue.set',project,requestId:randomUUID(),input:{deliverable,n:1}},'web')
  }
  const first=await run(owner,{op:'step.context',project,input:{deliverable:'D01-DR'}},'Claude')
  assert.ok(first.planning_checklist.length,'a first run plans the document');assert.ok(first.content_template.checklist.length)
  const draft=await run(owner,{op:'step.context',project,input:{deliverable:'D01-DR',revise:true}},'Claude')
  assert.ok(!('planning_checklist' in draft),'not needed to revise')
  assert.ok(!('checklist' in draft.content_template));assert.ok(!('text' in draft.content_template),'the template text is left out of a revision (scope 0.1.22 §3)')
  assert.match(draft.content_template.text_left_out,/read_ctis what: catalog_item/)
  assert.equal(draft.threads.length,1);assert.equal(draft.revision.version,1)
  assert.doesNotMatch(draft.output,/claims/,'a Draft revision sends no claims, as the Draft guide says')
  assert.match(draft.instructions.find(i=>i.id==='revision').text,/in a Source QC step, with new claims/)
  assert.ok(JSON.stringify(draft).length<JSON.stringify(first).length)
  const qc=await run(owner,{op:'step.context',project,input:{deliverable:'D01-QC',revise:true}},'Claude')
  assert.match(qc.output,/changes \(only the changed sections\), claims for those sections, and addressed/)
})
