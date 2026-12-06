// One Review list (scope 0.1.21 §2.1): replying to a checklist item or a Source QC fact opens its thread (key
// check-<id>, flagged), so a reply never stops the document; a finding raised with an item shares that key.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Kim'}
const err=(status,re)=>e=>e.status===status&&(!re||re.test(e.message))

test('§5.9: replying to a passed checklist item creates a flagged thread with key check-<id>; the step stays done',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const run=ctis(db)
  const project=(await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-3',name:'EX-3'}},'web')).project.id
  await run(owner,{op:'plan.save',project,requestId:randomUUID(),revision:0,input:{steps:[{type:'draft'},{type:'checklist'},{type:'qc'}],
    documents:[{id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'}]}},'web')
  const w=(op,input,who='Claude')=>run(owner,{op,project,input,requestId:randomUUID()},who)
  const content={title:'Cover letter',sections:[{id:'S01',heading:'Letterhead',blocks:[{type:'paragraph',text:'Sponsor: Example Pharma GmbH, Berlin.'}]}]}
  await w('version.save',{deliverable:'D01-DR',base:0,content})
  const cl=await w('version.save',{deliverable:'D01-CL',base:0,content,checks:[{id:'C01',result:'passed',section:'S01'}]})
  assert.equal(cl.status.status,'done')

  await assert.rejects(w('thread.reply',{deliverable:'D01-CL',text:'Which one?'},'web'),err(400,/number or check/))
  await assert.rejects(w('thread.reply',{deliverable:'D01-CL',check:'C99',text:'x'},'web'),err(404,/C99 not found/))
  const r=await w('thread.reply',{deliverable:'D01-CL',check:'C01',text:'Keep the Berlin address.'},'web')
  assert.equal(r.status.status,'done','a reply to a checklist item never stops the document')
  const th=r.threads.find(x=>x.number===r.number)
  assert.equal(th.key,'check-C01');assert.equal(th.severity,'flagged');assert.match(th.text,/^C01 /)
  assert.deepEqual(th.replies.map(x=>x.text),['Keep the Berlin address.'])
  // A second reply goes to the same thread.
  const again=await w('thread.reply',{deliverable:'D01-CL',check:'C01',text:'And the street.'},'web')
  assert.equal(again.number,r.number);assert.equal(again.threads.filter(x=>x.key==='check-C01').length,1)
  const plan=await run(owner,{op:'project.read',project,input:{}})
  assert.equal(plan.documents[0].cells[1].status,'done');assert.equal(plan.documents[0].cells[1].flagged,1)

  // A Source QC fact: its thread is anchored to the fact's words.
  await w('version.save',{deliverable:'D01-QC',base:0,content,claims:[{section:'S01',text:'Example Pharma GmbH',kind:'user'}]})
  const f=await w('thread.reply',{deliverable:'D01-QC',check:'F0',text:'Use the legal name.'},'web')
  const ft=f.threads.find(x=>x.number===f.number)
  assert.equal(ft.key,'check-F0');assert.deepEqual(ft.anchor,{section:'S01',quote:'Example Pharma GmbH'});assert.equal(f.status.status,'done')
})
