// Preview speed (scope 0.1.21 §2.2): reads leave the account row alone, the view's document read leaves sources for
// later, and a save that opens a deliverable carries the plan and the document for the view.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {invoke} from '../mcp/tools.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Kim'}

test('reads skip the account write; sources load on request; open_ctis prefetches what the view opens, a save carries nothing for a view',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const queries=[]
  const run=ctis({transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>{queries.push(sql);return (await tx.query(sql,p)).rows}))})
  const project=(await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-4',name:'EX-4'}},'web')).project.id
  await run(owner,{op:'plan.save',project,requestId:randomUUID(),revision:0,input:{documents:[{id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en'}],steps:[{type:'draft'}]}},'web')
  await run(owner,{op:'resource.record',project,requestId:randomUUID(),input:{category:'source',name:'Protocol',type:'Protocol',version:'1',text:'Adults.',attach_to_project:true}},'web')

  queries.length=0
  await run(owner,{op:'project.read',project,input:{}},'web')
  assert.ok(!queries.some(q=>/INSERT INTO ctis\.account/.test(q)),'a read by a known person writes nothing to the account')
  await run({...owner,firstName:'Alexandra'},{op:'project.read',project,input:{}},'web')
  assert.equal((await pg.query("SELECT display_name FROM ctis.account WHERE user_id='u:owner'")).rows[0].display_name,'Alexandra Kim','a changed name is still saved')

  const call=args=>invoke('save_ctis',{request_id:randomUUID(),project,...args},q=>run(owner,q,'Claude'))
  const saved=await call({action:'save_version',deliverable:'D01-DR',base:0,content:{title:'',sections:[{id:'S01',heading:'',blocks:[{type:'paragraph',text:'Dear committee.'}]}]}})
  // Changed by design (December 2026): a save opens no view, so it carries no prefetch; open_ctis does.
  assert.equal(saved._meta?.['trialagents/prefetch'],undefined)
  const opened=await invoke('open_ctis',{project,deliverable:'D01-DR'},q=>run(owner,q,'Claude'))
  const pre=opened._meta['trialagents/prefetch'].filter(p=>p.op!=='account.read')
  assert.deepEqual(pre.map(p=>[p.op,p.input]),[['project.read',{}],['deliverable.read',{deliverable:'D01-DR',resources:false}]])
  assert.equal(pre[1].result.version.n,1);assert.equal(pre[1].result.resources,null);assert.equal(pre[1].result.can_see_resources,true)
  assert.ok(!opened.content[0].text.includes('trialagents/prefetch'),'the model does not see it')
  const res=await run(owner,{op:'document.resources',project,input:{document:'D01'}},'web')
  assert.deepEqual(res.resources.map(r=>r.name),['Protocol'])
})
