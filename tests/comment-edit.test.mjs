// People edit their own comments and replies, never someone else's or the assistant's findings. Thread changes answer
// with the deliverable's threads and status, so the workspace needs no second request.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {seedExamples,people} from '../app/server/examples.mjs'

test('edit own comments and replies only; thread changes return the threads',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const store=ctis(db),ids=await seedExamples(store,{db}),alex=people.alex,project=ids.ex101
  const w=(user,op,input)=>store(user,{op,project,input,requestId:crypto.randomUUID()})
  const read=async()=>(await store(alex,{op:'deliverable.read',project,input:{deliverable:'D04-QC'}})).threads
  const finding=(await read()).find(x=>x.kind==='finding')
  assert.equal(finding.mine,false,'findings are not editable')
  await assert.rejects(w(alex,'comment.edit',{deliverable:'D04-QC',number:finding.number,text:'x'}),e=>e.status===403)

  const made=await w(alex,'comment.create',{deliverable:'D04-QC',version:1,text:'Shorter, please.',anchor:{section:'S01',quote:'Sie'}})
  const own=made.threads.find(x=>x.number===made.number)
  assert.equal(own.mine,true);assert.equal(made.status.status,'done','RUN-2: a comment no longer makes its step action required')
  const edited=await w(alex,'comment.edit',{deliverable:'D04-QC',number:made.number,text:'Shorter, please: two sentences.'})
  const after=edited.threads.find(x=>x.number===made.number)
  assert.equal(after.text,'Shorter, please: two sentences.');assert.ok(after.edited_at)

  const replied=await w(alex,'thread.reply',{deliverable:'D04-QC',number:finding.number,text:'Use €50.'})
  const reply=replied.threads.find(x=>x.number===finding.number).replies.at(-1)
  assert.equal(reply.mine,true);assert.ok(Number.isInteger(+reply.id))
  await w(alex,'reply.edit',{deliverable:'D04-QC',number:finding.number,reply:+reply.id,text:'Use the €50 cap.'})
  assert.equal((await read()).find(x=>x.number===finding.number).replies.at(-1).text,'Use the €50 cap.')

  // Someone else cannot edit them.
  const other=people.sofia??Object.values(people).find(p=>p.id!==alex.id)
  await assert.rejects(w(other,'comment.edit',{deliverable:'D04-QC',number:made.number,text:'x'}),e=>[403,404].includes(e.status))
  await assert.rejects(w(other,'reply.edit',{deliverable:'D04-QC',number:finding.number,reply:+reply.id,text:'x'}),e=>[403,404].includes(e.status))

  const resolved=await w(alex,'thread.resolve',{deliverable:'D04-QC',number:made.number})
  assert.equal(resolved.thread_status,'resolved');assert.equal(resolved.threads.find(x=>x.number===made.number).status,'resolved')
})

test('a thread change answers with the same status a fresh read gives, without loading the board twice',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  let boards=0,counting=false
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>{if(counting&&sql.startsWith('SELECT id,name,part,country'))boards++;return (await tx.query(sql,p)).rows}))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const store=ctis(db),ids=await seedExamples(store,{db}),alex=people.alex,project=ids.ex101,deliverable='D04-QC'
  const w=async(op,input)=>{boards=0;counting=true;try{return await store(alex,{op,project,input:{deliverable,...input},requestId:crypto.randomUUID()})}finally{counting=false}}
  const fresh=async()=>(await store(alex,{op:'deliverable.read',project,input:{deliverable}})).status
  const same=async(r,what)=>{assert.equal(boards,1,what+': the board is loaded once');assert.deepEqual(r.status,await fresh(),what)}

  const made=await w('comment.create',{version:1,text:'Shorter, please.',anchor:{section:'S01'}});await same(made,'comment')
  await same(await w('thread.reply',{number:made.number,text:'Two sentences.'}),'reply')
  await same(await w('comment.edit',{number:made.number,text:'Shorter, please: two sentences.'}),'edit')
  for(const x of made.threads.filter(x=>x.status==='open'))await same(await w('thread.resolve',{number:x.number}),'resolve #'+x.number)
  // RUN-2: open threads no longer change a step's status; they are counted on the document's final column.
  const final=async()=>(await store(alex,{op:'deliverable.read',project,input:{deliverable}})).final
  assert.equal((await final()).blocking??0,0,'every thread resolved')
  await same(await w('thread.reopen',{number:made.number}),'reopen')
  assert.equal((await final()).blocking,1)
})
