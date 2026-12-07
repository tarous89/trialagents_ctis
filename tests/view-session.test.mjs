// Release 1 of the scope "single final deliverable": the workspace view inside Claude and ChatGPT reconnects after a failed
// connection (AUTH-7), shows Retry when a document cannot be read (VIEW-7), reopens an unchanged document without reading
// its body (PERF-2, PERF-3) and reports its opening timings on the server's log line (PERF-4).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {build} from 'esbuild'
import {chromium} from 'playwright-core'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {seedExamples,people} from '../app/server/examples.mjs'
import {ctisHttp,claudeResource,chatgptResource} from '../mcp/http.mjs'

const root=new URL('../',import.meta.url)
const read=f=>readFile(new URL('dist/'+f,root),'utf8')
execFileSync(process.execPath,[fileURLToPath(new URL('scripts/build.mjs',root))],{stdio:'ignore'})

for(const [assistant,audience] of [['Claude',claudeResource],['ChatGPT',chatgptResource]])
test(assistant+': reconnects, retries a failed read, shows Retry, reopens without reading the body, reports timings',{timeout:90000},async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('app/server/schema.sql',root),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('catalog',root))))
  const store=ctis(db),ids=await seedExamples(store,{db}),user=people.alex
  if(assistant==='ChatGPT')await db.transaction(q=>q("UPDATE ctis.account SET plan='team' WHERE user_id=$1",[user.id]))
  const lines=[]
  const serve=ctisHttp({audience,authorize:async()=>user,run:store,readWidget:()=>read('ctis-'+assistant.toLowerCase()+'.html'),log:l=>lines.push(l)})
  async function mcp(method,params){
    const res=await serve(new Request(audience,{method:'POST',headers:{authorization:'Bearer x','content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}))
    const raw=await res.text(),json=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6))
    assert.ifError(json.error);return json.result
  }
  const tool=(name,args)=>mcp('tools/call',{name,arguments:args})
  const {tools}=await mcp('tools/list',{})
  const {contents:[resource]}=await mcp('resources/read',{uri:tools.find(x=>x.name==='open_ctis')._meta.ui.resourceUri})
  // The assistant opened the workspace on a document.
  const open=await tool('open_ctis',{project:ids.ex101,deliverable:'D04-QC'})
  assert.equal(open.structuredContent.result.deliverable,'D04-QC')

  // AUTH-7: the host refuses the view's first handshake (a failed connection); the view connects again by itself.
  const host=await build({stdin:{resolveDir:fileURLToPath(root),contents:`
    import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
    const iframe=document.querySelector('iframe');let refused=0;
    const bridge=new AppBridge(null,{name:'test',version:'1'},{serverTools:{},openLinks:{},message:{text:{}},downloadFile:{}},{hostContext:{displayMode:'fullscreen',availableDisplayModes:['inline','fullscreen']}});
    bridge.oncalltool=p=>window.dispatch(p);bridge.onopenlink=()=>Promise.resolve({});bridge.onmessage=()=>Promise.resolve({});
    bridge.oninitialized=()=>{window.initialized(refused);bridge.sendToolResult(${JSON.stringify({content:open.content,structuredContent:open.structuredContent,_meta:open._meta})})};
    function refuse(e){
      if(e.source!==iframe.contentWindow||e.data?.method!=='ui/initialize')return;
      refused++;window.removeEventListener('message',refuse);
      iframe.contentWindow.postMessage({jsonrpc:'2.0',id:e.data.id,error:{code:-32000,message:'Connection failed'}},'*');
      bridge.connect(new PostMessageTransport(iframe.contentWindow,iframe.contentWindow));
    }
    window.addEventListener('message',refuse);iframe.src='/widget';`},bundle:true,write:false,format:'iife'})
  const browser=await chromium.launch();t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1280,height:860}}),errors=[],calls=[],answers=[]
  page.on('pageerror',e=>errors.push(e.message))
  let refusedBefore=null;await page.exposeFunction('initialized',n=>{refusedBefore=n})
  // fail: the next reads of that op fail at the bridge, as a dropped connection does.
  const fail={op:null,times:0}
  await page.exposeFunction('dispatch',async p=>{
    const request=p.arguments?.request,op=request?.op??p.name;calls.push(request??{op})
    if(op===fail.op&&fail.times>0){fail.times--;throw new Error('The connection was lost')}
    const r=await tool(p.name,p.arguments);answers.push({op,result:r.structuredContent?.result});return r
  })
  await page.route('https://host.example/**',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/widget')return route.fulfill({contentType:'text/html',body:resource.text})
    if(path==='/host.js')return route.fulfill({contentType:'application/javascript',body:host.outputFiles[0].text})
    return route.fulfill({contentType:'text/html',body:'<style>*{margin:0}iframe{width:100vw;height:100vh;border:none}</style><iframe></iframe><script src="/host.js"></script>'})
  })
  await page.goto('https://host.example/')
  const frame=page.frameLocator('iframe')
  // Lands on the same project and document the assistant opened, after the refused first attempt.
  await frame.locator('#overlaytitle:has-text("D04-QC")').waitFor({timeout:20000}).catch(async e=>{throw new Error(JSON.stringify({errors,calls}),{cause:e})})
  await frame.locator('#review-sidebar .threadcard').first().waitFor()
  assert.equal(refusedBefore,1,'the first handshake was refused and the view connected again')
  assert.match(await frame.locator('#planpage h1').innerText(),/EX-101/)
  if(assistant==='Claude'&&process.env.CTIS_SCREENSHOT_DIR)await page.screenshot({path:process.env.CTIS_SCREENSHOT_DIR+'/reconnected.png'})
  await frame.locator('[data-close-reader]').click();await frame.locator('#overlay[open]').waitFor({state:'detached'}).catch(()=>{})

  // AUTH-7: a read that fails once is tried again, and the document opens.
  fail.op='deliverable.read';fail.times=1
  let before=calls.length
  await frame.locator('tr[data-row="D07-DR"] td.numcell').click()
  await frame.locator('#overlaytitle:has-text("D07-DR")').waitFor()
  await frame.locator('#overlay .paper h2').waitFor()
  assert.equal(calls.slice(before).filter(c=>c.op==='deliverable.read').length,2,'one failed read, one retry')
  await frame.locator('[data-close-reader]').click()

  // VIEW-7: when the retry fails too, the reader shows the document's name and Retry; nothing stays loading.
  fail.op='deliverable.read';fail.times=2
  // BOARD-3: rows open their latest version (the synopsis: D01-QC); step cells open nothing.
  await frame.locator('tr[data-row="D01-QC"] td.numcell').click()
  await frame.locator('[data-read-failed]').waitFor()
  assert.match(await frame.locator('#overlaytitle').innerText(),/Protocol synopsis.*D01-QC/s)
  assert.equal(await frame.locator('#overlay [aria-busy="true"]').count(),0,'no loading state after the failure')
  assert.match(await frame.locator('[data-read-failed]').innerText(),/could not be loaded/)
  if(assistant==='Claude'&&process.env.CTIS_SCREENSHOT_DIR)await page.screenshot({path:process.env.CTIS_SCREENSHOT_DIR+'/read-failed.png'})
  await frame.locator('[data-retry-read]').click()
  await frame.locator('#overlay .paper h2').waitFor()
  assert.equal(await frame.locator('[data-read-failed]').count(),0)
  await frame.locator('[data-close-reader]').click()

  // PERF-2, PERF-3: reopening the unchanged D04-QC reads no document (only the change stamp).
  before=calls.length
  await frame.locator('tr[data-row="D04-QC"] td.numcell').click()
  await frame.locator('#overlay .paper h2').waitFor();await frame.locator('#review-sidebar .threadcard').first().waitFor()
  await new Promise(r=>setTimeout(r,500))
  assert.deepEqual(calls.slice(before).map(c=>c.op).filter(op=>op!=='workspace.stamp'),[],'no read on reopen')
  await frame.locator('[data-close-reader]').click()
  // Another person comments meanwhile: on reopen the comment shows, and the document body is not sent again.
  const n=(await store(user,{op:'deliverable.read',project:ids.ex101,input:{deliverable:'D04-QC'}})).version.n
  await store(people.sofia,{op:'comment.create',project:ids.ex101,requestId:randomUUID(),input:{deliverable:'D04-QC',version:n,text:'Sofia: the visit window needs a date.',anchor:{section:'S02'}}},'web')
  before=calls.length;const answered=answers.length
  await frame.locator('tr[data-row="D04-QC"] td.numcell').click()
  await frame.locator('.threadcard:has-text("visit window needs a date")').waitFor({timeout:10000})
  const reads=calls.slice(before).filter(c=>c.op==='deliverable.read')
  assert.ok(reads.length>=1&&reads.every(r=>r.input.known===n),JSON.stringify(reads))
  assert.ok(answers.slice(answered).filter(a=>a.op==='deliverable.read').every(a=>a.result.version===null&&a.result.version_unchanged===n),'no document body in the answer')
  assert.match(await frame.locator('#overlay .paper h2').innerText(),/Patienteninformation/,'the document is still shown')

  // PERF-4: the opening's timings travel with the next request and are logged on the ctis:'mcp' line.
  await frame.locator('[data-close-reader]').click()
  await frame.locator('tr[data-row="D07-DR"] td.numcell').click();await frame.locator('#overlay .paper h2').waitFor()
  await page.waitForFunction(()=>true);await new Promise(r=>setTimeout(r,300))
  const sent=calls.filter(c=>c.timings).map(c=>c.timings)
  assert.ok(sent.length>=3,JSON.stringify(sent))
  const first=sent.find(x=>x.cache_hit===false&&x.bridge_ms!=null)
  assert.ok(first&&first.document_ms>=0&&first.sidebar_ms>=first.document_ms&&first.payload_bytes>0,JSON.stringify(sent))
  assert.ok(sent.some(x=>x.cache_hit===true),'a reopen from the cache is reported')
  assert.ok(sent.some(x=>x.failed===true),'a failed opening is reported')
  const logged=lines.filter(l=>l.ctis==='mcp'&&l.view)
  assert.ok(logged.length>=3&&logged.every(l=>l.assistant===assistant&&typeof l.view.cache_hit==='boolean'),JSON.stringify(logged.slice(0,2)))
  assert.ok(!JSON.stringify(logged).includes('Patienteninformation'),'never document text')
  assert.deepEqual(errors,[])
})
