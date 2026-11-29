// Archived projects: hidden from the list, listed separately, restored by the owner (people only).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'

test('archive hides a project; the owner lists and restores it in the app',async()=>{
  const pg=new PGlite();await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const run=ctis({transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))})
  const owner={id:'u1',email:'o@example.org',firstName:'O',lastName:'W'},other={id:'u2',email:'x@example.org',firstName:'X',lastName:'Y'}
  const p=(await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'A-1',name:'A'}},'Claude')).project.id
  await assert.rejects(run(owner,{op:'project.archive',project:p,requestId:randomUUID(),input:{}},'Claude'),e=>e.status===403)
  await run(owner,{op:'project.archive',project:p,requestId:randomUUID(),input:{}},'web')
  let list=await run(owner,{op:'project.list',input:{}},'web')
  assert.equal(list.projects.length,0);assert.deepEqual(list.archived.map(x=>x.code),['A-1'])
  await assert.rejects(run(owner,{op:'project.read',project:p,input:{}},'web'),e=>e.status===404)
  await assert.rejects(run(other,{op:'project.restore',project:p,requestId:randomUUID(),input:{}},'web'),e=>e.status===404)
  await run(owner,{op:'project.restore',project:p,requestId:randomUUID(),input:{}},'web')
  list=await run(owner,{op:'project.list',input:{}},'web')
  assert.deepEqual(list.projects.map(x=>x.code),['A-1']);assert.equal(list.archived.length,0)
  await pg.close()
})
