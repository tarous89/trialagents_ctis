// Connector failures are visible (scope 0.1.21 §1.4): one server log line per MCP request with the tool, status and
// duration, sign-in failures included, and never the token or the arguments; request.failed entries carry a duration.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {ctisHttp,chatgptResource} from '../mcp/http.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Kim'}

test('one log line per MCP request, sign-in failures included; failures carry their duration',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const store=ctis({transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))})
  const lines=[]
  const serve=ctisHttp({audience:chatgptResource,run:store,log:l=>lines.push(l),
    authorize:token=>{if(token==='down')throw new Error('auth service down');return token==='good'?owner:null}})
  const post=(token,body)=>serve(new Request(chatgptResource,{method:'POST',body:JSON.stringify(body),
    headers:{...(token?{authorization:'Bearer '+token}:{}),'content-type':'application/json',accept:'application/json, text/event-stream'}}))
  const call=(token,name,args)=>post(token,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args,_meta:{'openai/session':'s1'}}})

  assert.equal((await call(null,'open_ctis',{})).status,401)
  assert.equal((await call('expired-secret-token','open_ctis',{})).status,401)
  assert.equal((await call('down','open_ctis',{})).status,503)
  await (await call('good','open_ctis',{})).text()
  await (await call('good','ctis_read_project',{project:'not-a-project'})).text()
  assert.deepEqual(lines.map(l=>[l.method,l.tool,l.status,l.auth??null,l.error??null]),[
    ['tools/call','open_ctis',401,'missing',null],
    ['tools/call','open_ctis',401,'failed',null],
    ['tools/call','open_ctis',503,'unavailable',null],
    ['tools/call','open_ctis',200,null,null],
    ['tools/call','ctis_read_project',200,null,400]])
  assert.ok(lines.every(l=>l.ctis==='mcp'&&l.assistant==='ChatGPT'&&Number.isInteger(l.duration_ms)))
  assert.doesNotMatch(JSON.stringify(lines),/expired-secret-token|not-a-project/,'never the token or the arguments')

  const {entries}=await store(owner,{op:'logs',input:{limit:5}})
  const failed=entries.find(e=>e.action==='request.failed')
  assert.ok(Number.isInteger(failed.details.duration_ms),'the failure says how long the call ran')
})
