// The workspace inside Claude: the bundled view in an MCP Apps host bridge, under Claude's sandbox policy.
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

test('the Claude view is self-contained and uses Claude wording',async()=>{
  execFileSync(process.execPath,[fileURLToPath(new URL('scripts/build.mjs',root))],{stdio:'ignore'})
  const html=await read('ctis-claude.html')
  for(const phrase of ['ctis_workspace_request','Open TrialAgents app','Revise and continue'])assert.ok(html.includes(phrase),phrase)
  assert.ok(!/<script[^>]+src=/.test(html),'no external scripts');assert.ok(!html.includes('/ctis-assets/'))
})

for(const [assistant,audience] of [['Claude',claudeResource],['ChatGPT',chatgptResource]])
test(assistant+' shows the workspace, runs app-only requests and sends workflow actions to chat',{timeout:60000},async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('app/server/schema.sql',root),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('catalog',root))))
  const checkoutUrl='https://checkout.stripe.com/c/test'
  const store=ctis(db,{billing:{checkout:async()=>({url:checkoutUrl})}}),ids=await seedExamples(store,{db}),user=people.alex
  if(assistant==='ChatGPT')await db.transaction(q=>q("UPDATE ctis.account SET plan='individual' WHERE user_id=$1",[user.id]))
  const serve=ctisHttp({audience,authorize:async()=>user,run:store,readWidget:()=>read('ctis-'+assistant.toLowerCase()+'.html')})
  async function mcp(method,params){
    const res=await serve(new Request(audience,{method:'POST',headers:{authorization:'Bearer x','content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}))
    const raw=await res.text(),json=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6))
    assert.ifError(json.error);return json.result
  }
  const tool=(name,args)=>mcp('tools/call',{name,arguments:args})
  const {tools}=await mcp('tools/list',{})
  const uri=tools.find(x=>x.name==='open_ctis')._meta.ui.resourceUri
  const {contents:[resource]}=await mcp('resources/read',{uri})
  assert.equal(resource.mimeType,'text/html;profile=mcp-app');assert.deepEqual(resource._meta.ui.csp.connectDomains,[])
  assert.ok((await tool('ctis_workspace_request',{request:{op:'project.create',input:{code:'X',name:'X'},requestId:randomUUID()}})).isError,'projects are created in the chat')
  const open=await tool('open_ctis',{project:ids.ex101})
  assert.equal(open.structuredContent.result.view,'plan')
  // The view's first data travels with the result, hidden from the model.
  assert.deepEqual(open._meta['trialagents/prefetch'].map(p=>p.op),['account.read','project.read'])
  assert.ok(!open.content[0].text.includes('prefetch')&&!('prefetch' in open.structuredContent.result))

  const host=await build({stdin:{resolveDir:fileURLToPath(root),contents:`
    import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
    const iframe=document.querySelector('iframe'),bridge=new AppBridge(null,{name:'test',version:'1'},{serverTools:{},openLinks:{},message:{text:{}},downloadFile:{}},{hostContext:{displayMode:'inline',availableDisplayModes:['inline','fullscreen']}});
    bridge.onrequestdisplaymode=p=>window.display(p.mode).then(()=>({mode:p.mode}));
    bridge.oncalltool=p=>window.dispatch(p);bridge.onopenlink=p=>window.opened(p.url).then(()=>({}));
    bridge.onmessage=p=>window.sent(p).then(()=>({}));
    bridge.oninitialized=()=>bridge.sendToolResult(${JSON.stringify({content:open.content,structuredContent:open.structuredContent,_meta:open._meta})});
    bridge.connect(new PostMessageTransport(iframe.contentWindow,iframe.contentWindow)).then(()=>iframe.src='/widget');`},bundle:true,write:false,format:'iife'})
  const browser=await chromium.launch();t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1200,height:860}}),links=[],messages=[],calls=[],errors=[],appOrigin=[]
  page.on('pageerror',e=>errors.push(e.message))
  // What the assistant would read when the message arrives: the replies saved on D04-QC at that moment.
  const savedAtSend=[]
  await page.exposeFunction('sent',async p=>{messages.push(p.content?.[0]?.text)
    savedAtSend.push((await store(people.alex,{op:'deliverable.read',project:ids.ex101,input:{deliverable:'D04-QC'}})).threads.flatMap(t=>t.replies.map(r=>r.text)))})
  const modes=[];await page.exposeFunction('display',m=>modes.push(m))
  let receivedLink
  await page.exposeFunction('opened',u=>{links.push(u);receivedLink?.(u)})
  async function clickLink(button){
    const opened=new Promise(resolve=>{receivedLink=resolve})
    await button.click()
    return await opened
  }
  // hold: replies wait here until released, as a slow connection would keep them.
  let hold=null
  await page.exposeFunction('dispatch',async p=>{const op=p.arguments?.request?.op??p.name;calls.push(op);if(hold&&op==='thread.reply')await hold.promise;return tool(p.name,p.arguments)})
  // Claude's sandbox: nothing from outside origins.
  const csp="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src blob: data:"
  await page.route('https://host.example/**',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/widget')return route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':csp},body:resource.text})
    if(path==='/host.js')return route.fulfill({contentType:'application/javascript',body:host.outputFiles[0].text})
    return route.fulfill({contentType:'text/html',body:'<style>*{margin:0}iframe{width:100vw;height:100vh;border:none}</style><iframe></iframe><script src="/host.js"></script>'})
  })
  await page.route('https://ctis.trialagents.com/**',r=>{appOrigin.push(r.request().url());return r.fulfill({status:404,body:''})})
  await page.goto('https://host.example/')
  const frame=page.frameLocator('iframe')
  await frame.locator('#matrix').waitFor({timeout:10000}).catch(async e=>{throw new Error(JSON.stringify({errors,calls}),{cause:e})})
  assert.match(await frame.locator('#planpage h1').innerText(),/EX-101/)
  // As Intel's workspace: the view asks Claude, once, to open in the panel next to the chat.
  assert.deepEqual(modes,['fullscreen'])
  if(assistant==='Claude'&&process.env.CTIS_SCREENSHOT)await page.screenshot({path:process.env.CTIS_SCREENSHOT})
  // Header: back to the app.
  await frame.locator('[data-open-app]').click()
  await page.waitForFunction(()=>true);await new Promise(r=>setTimeout(r,200))
  assert.equal(links.at(-1),'https://ctis.trialagents.com/?project='+ids.ex101)
  // The first screen came from the tool result: no request through the assistant for it.
  assert.ok(!calls.includes('project.read')&&!calls.includes('account.read'),JSON.stringify(calls))
  // No Continue button: the assistant is asked in the chat. A waiting step opens nothing and says what starts it.
  assert.equal(await frame.locator('[data-continue-plan]').count(),0)
  const waiting=frame.locator('.waitcell').first()
  assert.equal(await waiting.locator('button').count(),0)
  const tips=await frame.locator('.waitcell').evaluateAll(els=>els.map(e=>e.dataset.tip))
  assert.ok(tips.some(t=>t==='Ask '+assistant+' to generate this document.'||t.startsWith('Ask '+assistant+' to run ')),tips.join(' | '))
  await waiting.hover();assert.equal(await waiting.evaluate(e=>getComputedStyle(e,'::after').display),'block')
  // Review: reply in place, comment on selected words, edit your own comment, resolve; each without reloading.
  await frame.locator('[data-cell="D04-QC"]').click();await frame.locator('.threadcard').first().waitFor()
  const before=calls.length
  // The reply box opens from the Reply icon (scope 0.1.22 §4).
  assert.equal(await frame.locator('[data-reply-form]').count(),0)
  await frame.locator('.threadcard [data-reply]').first().click()
  const replyBox=frame.locator('[data-reply-form] textarea').first()
  await replyBox.fill('The manual caps it at €50; use that.');await replyBox.press('Enter')
  await frame.locator('.reply:has-text("caps it at €50")').waitFor()
  await frame.locator('.threadcard.pending').waitFor({state:'detached'})
  await frame.locator('.para .prose').first().evaluate(el=>{
    document.activeElement?.blur() // as a press in the document would
    const node=document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode(),r=document.createRange(),i=node.data.indexOf(' ')+1
    r.setStart(node,i);r.setEnd(node,node.data.indexOf(' ',i));getSelection().removeAllRanges();getSelection().addRange(r)
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));el.dispatchEvent(new MouseEvent('click',{bubbles:true}))
  })
  const word=await frame.locator('.para .prose').first().evaluate(()=>getSelection().toString())
  assert.ok(word.length>1,'the selection survives the click on its section')
  await frame.locator('#selection-toolbar').click()
  assert.equal(await frame.locator('#threadform .selectedquote').innerText(),word)
  await frame.locator('#thread-text').fill('Use the participant’s wording here.');await frame.locator('#threadform button.primary').click()
  await frame.locator('.threadcard.usercomment:has-text("participant’s wording")').waitFor()
  await frame.locator('.threadcard.pending').waitFor({state:'detached'})
  const after=await store(user,{op:'deliverable.read',project:ids.ex101,input:{deliverable:'D04-QC'}})
  const mine=after.threads.find(t=>t.text==='Use the participant’s wording here.')
  assert.equal(mine.anchor.quote,word);assert.ok(mine.anchor.section,'saved with its section')
  assert.ok(after.threads.some(t=>t.replies.some(r=>r.text==='The manual caps it at €50; use that.')))
  await frame.locator('.threadcard.usercomment [data-edit="comment"]').click()
  await frame.locator('[data-edit-form] textarea').fill('Use the participant’s own wording here.');await frame.locator('[data-edit-form] button.primary').click()
  await frame.locator('.threadcard.usercomment:has-text("own wording") .edited').waitFor()
  await frame.locator('.threadcard.pending').waitFor({state:'detached'})
  const ownCard=frame.locator('.threadcard.usercomment:has-text("own wording")')
  await ownCard.locator('[data-resolve]').click();await ownCard.waitFor({state:'detached'})
  await new Promise(r=>setTimeout(r,300))
  assert.equal((await store(user,{op:'deliverable.read',project:ids.ex101,input:{deliverable:'D04-QC'}})).threads.find(t=>t.number===mine.number).status,'resolved')
  // Each change is one request; the document is never read again. The plan behind is refreshed only when a step's
  // status moves, and none did here (the step still has open findings).
  // The change check (workspace.stamp) sees only this view's own changes: it reads nothing again.
  const ops=calls.slice(before).filter(op=>op!=='workspace.stamp')
  assert.deepEqual(ops,['thread.reply','comment.create','comment.edit','thread.resolve'])
  // What to do, above the comments; Revise is "Revise and continue" and says exactly what to call.
  if(assistant==='ChatGPT')assert.equal(await clickLink(frame.locator('[data-invite]')),'https://ctis.trialagents.com/?project='+ids.ex101+'&deliverable=D04-QC&action=invite')
  const revise=frame.locator('[data-revise]')
  assert.ok(!(await revise.isDisabled()))
  assert.match(await frame.locator('.reviewGuide').innerText(),/open comment.*Revise and continue/s)
  assert.match(await revise.innerText(),/Revise and continue/)
  // A reply sent with Enter and Revise and continue clicked at once: the message waits until the reply is saved.
  hold=Promise.withResolvers()
  await frame.locator('.threadcard [data-reply]').first().click()
  const lastBox=frame.locator('[data-reply-form] textarea').first()
  await lastBox.fill('Keep the visit schedule as it is.');await lastBox.press('Enter')
  await frame.locator('.reply.pending:has-text("visit schedule")').waitFor()
  const sentBefore=messages.length
  await revise.click();await new Promise(r=>setTimeout(r,300))
  assert.equal(messages.length,sentBefore,'nothing is sent while a reply is still being saved')
  assert.ok(await revise.isDisabled(),'Revise and continue cannot be clicked twice meanwhile')
  hold.resolve();hold=null
  // Revise and continue closes the document and returns to the plan (scope 0.1.22 §10).
  await frame.locator('#matrix').waitFor();await frame.locator('#review-sidebar').waitFor({state:'detached'})
  // The request is on the server: any later turn sees it, and the view shows it after a reload.
  assert.equal((await store(user,{op:'deliverable.read',project:ids.ex101,input:{deliverable:'D04-QC'}})).revision.n,1)
  assert.equal(messages.length,sentBefore+1)
  assert.ok(savedAtSend.at(-1).includes('Keep the visit schedule as it is.'),'the reply was saved before the assistant was asked')
  assert.match(messages.at(-1),/^Revise #4 .+ \(Source QC, D04-QC\) in TrialAgents CTIS project .* then continue the plan\. Call get_ctis_step with project [0-9a-f-]{36}, deliverable D04-QC and revise: true, workspace_context [\w-]{24}\..* If a call says to open the workspace first, call open_ctis with project [0-9a-f-]{36} and deliverable D04-QC and repeat the call yourself\. If a call fails with a connector, network or session error or times out, call it again yourself.*never ask me to click again\.$/)
  // People's actions run through the app-only tool and are recorded as the workspace in Claude.
  await frame.locator('[data-cell="D04-QC"]').click();await frame.locator('.readerBottom .tag:has-text("Revision requested")').waitFor()
  await frame.locator('[data-continue]').click();await frame.locator('#review-sidebar').waitFor({state:'detached'})
  await new Promise(r=>setTimeout(r,200))
  // Ignore and continue also asks the assistant for the next document.
  assert.match(messages.at(-1),/^I moved on past the open comments on #4 .+ Continue the plan: call get_ctis_step with project [0-9a-f-]{36} and workspace_context [\w-]{24}, without a deliverable, and generate the next document it returns\. If a call says to open the workspace first, call open_ctis with project [0-9a-f-]{36} and repeat the call yourself\. If a call fails with a connector, network or session error or times out, call it again yourself.*never ask me to click again\.$/)
  const {entries}=await store(user,{op:'logs',project:ids.ex101,input:{limit:5}})
  assert.ok(entries.some(e=>e.action==='continue.set'&&e.source===assistant+' workspace'))
  assert.ok(calls.every(c=>c==='ctis_workspace_request'||typeof c==='string'))
  // Links open through Claude; nothing is fetched from the app origin.
  await frame.locator('a:has-text("Download all")').click();await new Promise(r=>setTimeout(r,200))
  assert.match(links.at(-1),/^https:\/\/ctis\.trialagents\.com\/api\/ctis\/export\?project=/)
  if(assistant==='ChatGPT'){
    await frame.locator('.sidebar-toggle').click()
    await frame.locator('[data-tab="settings"]').first().click()
    await frame.locator('[data-settings-section="Team"]').click()
    assert.equal(await clickLink(frame.locator('[data-manage-team]')),'https://ctis.trialagents.com/?tab=settings&section=Team')
    await frame.locator('[data-settings-section="Billing"]').click()
    assert.equal(await clickLink(frame.locator('[data-upgrade]')),checkoutUrl)
  }
  assert.deepEqual(appOrigin,[]);assert.deepEqual(errors,[])
})
