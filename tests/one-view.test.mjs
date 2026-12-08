// December 2026: the assistant opens the workspace once. Saves show no view of their own; the one open view follows them:
// it moves to a project the assistant has just created and shows the plan as it is saved. The plan's final column says
// Draft (not clickable) for a document not drafted yet, and the status and language read lighter than before.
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
import {ctisHttp,claudeResource} from '../mcp/http.mjs'

const root=new URL('../',import.meta.url)

test('one view: open_ctis once; the open view moves to the project the assistant creates and shows its plan',{timeout:90000},async t=>{
  execFileSync(process.execPath,[fileURLToPath(new URL('scripts/build.mjs',root))],{stdio:'ignore'})
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('app/server/schema.sql',root),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('catalog',root))))
  const store=ctis(db),user=people.alex;await seedExamples(store,{db})
  const serve=ctisHttp({audience:claudeResource,authorize:async()=>user,run:store,readWidget:()=>readFile(new URL('dist/ctis-claude.html',root),'utf8')})
  async function mcp(method,params){
    const res=await serve(new Request(claudeResource,{method:'POST',headers:{authorization:'Bearer x','content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}))
    const raw=await res.text(),json=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6))
    assert.ifError(json.error);return json.result
  }
  const tool=(name,args)=>mcp('tools/call',{name,arguments:args})
  const {tools}=await mcp('tools/list',{})
  assert.deepEqual(tools.filter(x=>x._meta?.ui?.resourceUri).map(x=>x.name),['open_ctis'],'only open_ctis shows a view')
  const {contents:[resource]}=await mcp('resources/read',{uri:tools.find(x=>x.name==='open_ctis')._meta.ui.resourceUri})
  const open=await tool('open_ctis',{})
  assert.equal(open.structuredContent.result.view,'projects')
  const context=open.structuredContent.result.workspace_context

  const host=await build({stdin:{resolveDir:fileURLToPath(root),contents:`
    import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
    const iframe=document.querySelector('iframe'),bridge=new AppBridge(null,{name:'test',version:'1'},{serverTools:{},openLinks:{},message:{text:{}},downloadFile:{}},{hostContext:{displayMode:'inline',availableDisplayModes:['inline','fullscreen']}});
    bridge.onrequestdisplaymode=p=>Promise.resolve({mode:p.mode});
    bridge.oncalltool=p=>window.dispatch(p);
    bridge.oninitialized=()=>bridge.sendToolResult(${JSON.stringify({content:open.content,structuredContent:open.structuredContent,_meta:open._meta})});
    bridge.connect(new PostMessageTransport(iframe.contentWindow,iframe.contentWindow)).then(()=>iframe.src='/widget');`},bundle:true,write:false,format:'iife'})
  const browser=await chromium.launch();t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1400,height:900}}),errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.exposeFunction('dispatch',p=>tool(p.name,p.arguments))
  await page.route('https://host.example/**',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/widget')return route.fulfill({contentType:'text/html',body:resource.text})
    if(path==='/host.js')return route.fulfill({contentType:'application/javascript',body:host.outputFiles[0].text})
    return route.fulfill({contentType:'text/html',body:'<style>*{margin:0}iframe{width:100vw;height:100vh;border:none}</style><iframe></iframe><script src="/host.js"></script>'})
  })
  await page.goto('https://host.example/')
  const frame=page.frameLocator('iframe')
  await frame.locator('[data-project]').first().waitFor({timeout:15000}).catch(e=>{throw new Error(JSON.stringify(errors),{cause:e})})

  // The assistant creates the project and saves the plan; neither result shows a view, and the open one follows.
  const made=await tool('save_ctis',{workspace_context:context,action:'create_project',request_id:randomUUID(),code:'NEW-1',name:'New study'})
  assert.equal(made._meta?.ui,undefined);assert.equal(made._meta?.['trialagents/prefetch'],undefined)
  const project=made.structuredContent.result.project.id
  await frame.locator('#planpage h1:has-text("New study")').waitFor({timeout:15000})
  await tool('save_ctis',{workspace_context:context,action:'save_plan',request_id:randomUUID(),project,revision:0,
    documents:[{id:'D01',code:'B1_cover-letter',name:'Cover letter',part:'I',country:'EU',language:'en'}],steps:[{type:'draft'},{type:'style'}]})
  await frame.locator('#matrix tr:has-text("Cover letter")').waitFor({timeout:15000})

  // Not drafted yet: Draft, not clickable; the status and the language are lighter than before.
  const row=frame.locator('#matrix tr:has-text("Cover letter")')
  assert.equal((await row.locator('.finalcol .finalstate').innerText()).trim(),'Draft')
  assert.equal(await row.locator('.finalcol button,[data-cell]').count(),0,'nothing to open')
  assert.doesNotMatch(await row.innerText(),/undefined/)
  assert.equal(await row.locator('.outlang').evaluate(e=>getComputedStyle(e).fontWeight),'400')
  assert.equal(await row.locator('.stepcell .state').first().evaluate(e=>getComputedStyle(e).fontWeight),'450')
  assert.deepEqual(errors,[])
})
