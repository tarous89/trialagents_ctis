// Connector session (scope "single final deliverable", section 2): AUTH-8 and AUTH-9 are kept behaviour; these tests pin them.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {ctisHttp,claudeResource} from '../mcp/http.mjs'

async function setup(t){
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  return {pg,store:ctis(db)}
}

test('workspace_context does not depend on the access token; a transient failure is retried and a retried save replays (AUTH-8, AUTH-9)',async t=>{
  const {pg,store}=await setup(t)
  const user={id:'u:alex',email:'alex@example.org',firstName:'Alex',lastName:'Morgan'}
  // Two access tokens of the same connection: the one issued before a renewal and the one after.
  let failNext=0,runs=0
  const run=async(...a)=>{runs++;if(failNext>0){failNext--;throw Object.assign(new Error('Connection terminated unexpectedly'),{code:'ECONNRESET'})}return store(...a)}
  const serve=ctisHttp({authorize:(token,aud)=>['before-renewal','after-renewal'].includes(token)&&aud===claudeResource?user:null,run,readWidget:async()=>'<html><head></head><body>workspace</body></html>'})
  let id=0
  async function rpc(token,name,args){
    const res=await serve(new Request(claudeResource,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:args}})}))
    const raw=await res.text();assert.equal(res.status,200,raw)
    const json=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6));assert.ifError(json.error)
    assert.ok(!json.result.isError,json.result.content?.[0]?.text);return json.result.structuredContent.result
  }
  const before=(await rpc('before-renewal','open_ctis',{})).workspace_context
  const after=(await rpc('after-renewal','open_ctis',{})).workspace_context
  assert.equal(after,before,'AUTH-8: a renewed token keeps the same workspace_context')
  // A call made with the new token and the context from before the renewal runs.
  assert.deepEqual((await rpc('after-renewal','read_ctis',{workspace_context:before,what:'projects'})).projects,[])

  // AUTH-9: a transient database failure is retried on the server, inside the same call.
  failNext=2;runs=0
  const request_id=randomUUID()
  const created=await rpc('before-renewal','save_ctis',{workspace_context:before,request_id,action:'create_project',code:'EX-101',name:'EX-101 initial application',sponsor:'Example Bio GmbH',submission_type:'Initial application'})
  assert.equal(failNext,0);assert.ok(runs>=3,'two transient failures, then the save ran')
  // The assistant repeats the save (its answer was lost), after a renewal: answered from the receipt, nothing new.
  const again=await rpc('after-renewal','save_ctis',{workspace_context:after,request_id,action:'create_project',code:'EX-101',name:'EX-101 initial application',sponsor:'Example Bio GmbH',submission_type:'Initial application'})
  assert.equal(again.project.id,created.project.id)
  assert.equal((await pg.query('select count(*)::int n from ctis.project')).rows[0].n,1,'one project')
})
