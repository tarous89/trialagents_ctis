import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {ctisHttp,protectedResource,claudeResource,chatgptResource,metadataPath} from '../mcp/http.mjs'
import {toolList,toolListFor} from '../mcp/tools.mjs'

const root=new URL('../',import.meta.url),read=p=>readFile(new URL(p,root))
const json=async p=>JSON.parse(await read(p))

test('the ChatGPT plugin is the Claude plugin in ChatGPT’s format',async()=>{
  const claude=await json('plugins/claude/.claude-plugin/plugin.json'),chatgpt=await json('plugins/chatgpt/plugin.json')
  const ui=chatgpt.extensions['com.openai'].interface
  for(const k of ['name','author','homepage','repository','license','keywords'])assert.deepEqual(chatgpt[k],claude[k],k)
  assert.equal(chatgpt.description,claude.description.replace('with Claude','with ChatGPT'))
  assert.equal(ui.displayName,claude.displayName);assert.equal(ui.developerName,claude.author.name)
  assert.deepEqual([ui.websiteURL,ui.supportURL,ui.privacyPolicyURL,ui.termsOfServiceURL],[claude.homepage,claude.supportUrl,claude.privacyPolicyUrl,claude.termsOfServiceUrl])
  assert.equal(chatgpt.extensions['com.openai'].onboardingSkill,'./skills/ctis/SKILL.md')
  const servers=(await json('plugins/chatgpt/mcp.json')).mcpServers,claudeServers=(await json('plugins/claude/.mcp.json')).mcpServers
  assert.deepEqual(Object.keys(servers),Object.keys(claudeServers),'one server name: trialagents-ctis')
  assert.equal(servers['trialagents-ctis'].url,'https://mcp.trialagents.com/ctis/chatgpt')
  // Changed by design (December 2026): OpenAI requires the three endpoint URLs next to dcr (mcp_auth_incomplete); still exactly
  // these fields, so no static headers or secrets.
  assert.deepEqual(servers['trialagents-ctis'].extensions['com.openai'].auth,{type:'oauth',client:{mode:'dcr'},
    // Changed by design (December 2026, round 12): CTIS's own endpoints, which add the resource ChatGPT leaves out.
    authorizationUrl:'https://intel.trialagents.com/oauth/ctis/authorize',tokenUrl:'https://intel.trialagents.com/oauth/ctis/token',
    registrationUrl:'https://intel.trialagents.com/oauth/register',baseScopes:['mcp:tools']},'TrialAgents sign-in, no static headers')
  // Changed by design (December 2026): one review-case set of eight (five actions, three declined); plugin.json carries it.
  const options={features:await json('plugins/chatgpt/review/plugin-features.json')}
  assert.ok(chatgpt.extensions['com.openai'].interface.shortDescription.length<=30)
  assert.deepEqual(chatgpt.extensions['com.openai'].review.test_cases,options.features.test_cases)
  const tools=new Set(toolListFor('ChatGPT').map(t=>t.name))
  for(const {test_cases:cases} of Object.values(options)){
    assert.equal(cases.positive.length,5);assert.equal(cases.negative.length,3)
    for(const c of cases.positive)for(const name of c.tools_triggered.split(', '))assert.ok(tools.has(name),name)
  }
})

test('the ChatGPT skill gates source recording and refers to available tools',async()=>{
  const skill=(await read('plugins/chatgpt/skills/ctis/SKILL.md')).toString()
  assert.ok(skill.indexOf('decline material containing identifiable patient information')<skill.indexOf('call `open_ctis`'))
  const names=new Set(toolListFor('ChatGPT').map(t=>t.name))
  for(const [name] of skill.matchAll(/\bctis_[a-z_]+/g))assert.ok(names.has(name),name)
})

test('the ChatGPT archives: one submission per review option, and the private browser test',async()=>{
  const out=await mkdtemp(path.join(tmpdir(),'ctis-chatgpt-'))
  try{
    const script=new URL('scripts/package-plugins.py',root).pathname
    const submissions=execFileSync('python3',[script,'--host','chatgpt','--output',out]).toString().trim().split('\n')
    const {version}=await json('plugins/chatgpt/plugin.json')
    assert.deepEqual(submissions.map(f=>path.basename(f)),['plugin-features'].map(o=>'trialagents-ctis-chatgpt-submission-'+o+'-'+version+'.zip'))
    const cases=async f=>JSON.parse(await (await JSZip.loadAsync(await readFile(f))).file('plugin.json').async('string')).extensions['com.openai'].review.test_cases
    assert.deepEqual(await cases(submissions[0]),(await json('plugins/chatgpt/review/plugin-features.json')).test_cases)
    const submission=submissions[0]
    const browser=execFileSync('python3',[script,'--browser-app-id','asdk_app_ctis_fixture','--output',out]).toString().trim()
    const pub=await JSZip.loadAsync(await readFile(submission)),priv=await JSZip.loadAsync(await readFile(browser))
    const names=z=>Object.keys(z.files).filter(n=>!z.files[n].dir).sort()
    assert.deepEqual(names(pub),['assets/composer-icon-dark.png','assets/composer-icon.png','assets/logo-dark.png','assets/logo.png','mcp.json','plugin.json','skills/ctis/SKILL.md','skills/ctis/agents/openai.yaml'])
    assert.deepEqual(names(priv).filter(n=>!names(pub).includes(n)),['.app.json']);assert.ok(!priv.files['mcp.json'])
    assert.deepEqual(JSON.parse(await priv.file('.app.json').async('string')),{apps:{'trialagents-ctis':{id:'asdk_app_ctis_fixture',required:true}}})
    const review=JSON.parse(await priv.file('plugin.json').async('string')).extensions['com.openai'].review
    assert.ok(!review.test_cases&&!review.prompts,'the private test carries no review cases')
    assert.throws(()=>execFileSync('python3',[script,'--browser-app-id','Plugin_test','--output',out],{stdio:'pipe'}))
  }finally{await rm(out,{recursive:true,force:true})}
})

test('ChatGPT exposes scoped operations and advertises the effect of replacing a plan',()=>{
  const tools=Object.fromEntries(toolListFor('ChatGPT').map(t=>[t.name,t]))
  assert.ok(!tools.save_ctis&&!tools.read_ctis)
  for(const t of Object.values(tools)){
    assert.equal(t.inputSchema.additionalProperties,false)
    assert.ok(!t.inputSchema.properties.action&&!t.inputSchema.properties.what)
    for(const key of t.inputSchema.required??[])assert.ok(t.inputSchema.properties[key],t.name+' '+key)
  }
  assert.equal(tools.ctis_save_plan.annotations.destructiveHint,true)
  assert.equal(tools.ctis_create_project.annotations.destructiveHint,false)
  assert.equal(tools.ctis_read_project.annotations.readOnlyHint,true)
  assert.equal(tools.ctis_workspace_request._meta['openai/visibility'],'private')
  assert.equal(tools.ctis_workspace_request.annotations.destructiveHint,true)
  // §5.10: the view's reads have their own read-only tool; the annotations say what each call can do (§2.3).
  assert.deepEqual(tools.ctis_workspace_read.annotations,{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false})
  assert.equal(tools.ctis_workspace_read._meta['openai/visibility'],'private')
  // Changed by design (December 2026, round 13, the OpenAI scan): ctis_complete_resource replaces a source's file or
  // text, so it is destructive; ctis_record_resource adds only; ctis_start_run holds the run marking and resume that
  // get_ctis_step used to write, so get_ctis_step is read-only.
  for(const name of ['ctis_reply','ctis_supply_document','ctis_record_resource','ctis_save_version','ctis_create_project','ctis_start_run'])
    assert.equal(tools[name].annotations.destructiveHint,false,name)
  for(const name of ['ctis_update_project','ctis_save_plan','ctis_complete_resource'])assert.equal(tools[name].annotations.destructiveHint,true,name)
  assert.equal(tools.get_ctis_step.annotations.readOnlyHint,true);assert.ok(!tools.get_ctis_step.inputSchema.properties.resume)
  assert.deepEqual(Object.keys(tools.ctis_start_run.inputSchema.properties).sort(),['deliverable','project','request_id','resume','workspace_context'].sort())
  // RUN-2: nothing stops a run, so there is nothing to move past.
  assert.ok(!tools.ctis_continue_past,'ctis_continue_past is removed');assert.ok(!tools.ctis_save_version.inputSchema.properties.continue_past)
  assert.match(tools.ctis_save_plan.description,/omitted/i)
  // Only open_ctis shows the workspace; saves do not re-render it on every call of an answer.
  assert.equal(tools.open_ctis._meta['openai/outputTemplate'],tools.open_ctis._meta.ui.resourceUri)
  for(const t of Object.values(tools).filter(t=>t.name!=='open_ctis')){
    assert.equal(t._meta['openai/outputTemplate'],undefined,t.name);assert.equal(t._meta.ui?.resourceUri,undefined,t.name)
  }
  // Attachments reach the server as files (openai/fileParams), so a protocol given in the chat is stored and searchable.
  assert.deepEqual(tools.ctis_record_resource._meta['openai/fileParams'],['file'])
  assert.deepEqual(tools.ctis_supply_document._meta['openai/fileParams'],['file','redacted_file'])
  assert.equal(tools.ctis_save_plan._meta['openai/fileParams'],undefined)
  // Declared as the attachment object ChatGPT fills in: with a description only, the model sent the file's name.
  const file=tools.ctis_record_resource.inputSchema.properties.file
  assert.equal(file.type,'object');assert.deepEqual(file.required,['download_url','file_id']);assert.equal(file.additionalProperties,true)
  assert.deepEqual(tools.ctis_complete_resource._meta['openai/fileParams'],['file'])
})

test('ChatGPT runs a submission over its own endpoint and is recorded as ChatGPT',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const billing={checkout:async()=>({url:'https://checkout.stripe.com/c/test'}),portal:async()=>({url:'https://billing.stripe.com/p/test'})}
  const store=ctis(db,{billing}),user={id:'u:sam',email:'sam@example.org',firstName:'Sam',lastName:'Lee'},sources=[]
  const run=(u,r,source)=>{sources.push(source);return store(u,r,source)}
  const serve=ctisHttp({audience:chatgptResource,authorize:(token,aud)=>token.startsWith('good')&&aud===chatgptResource?user:null,run,readWidget:async()=>'<html>chatgpt view</html>'})
  let id=0
  const post=(url,method,params,token='good')=>serve(new Request(url,{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})}))
  async function rpc(method,params={},token='good'){
    const res=await post(chatgptResource,method,params,token),raw=await res.text();assert.equal(res.status,200,raw)
    const body=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6));assert.ifError(body.error);return body.result
  }

  // Sign-in: its own audience and discovery document; a Claude token does not work here.
  const denied=await post(chatgptResource,'tools/list',{},'bad');assert.equal(denied.status,401)
  assert.match(denied.headers.get('www-authenticate'),/\/\.well-known\/oauth-protected-resource\/ctis\/chatgpt"/)
  assert.equal(metadataPath(chatgptResource),'/.well-known/oauth-protected-resource/ctis/chatgpt')
  const meta=await protectedResource(undefined,chatgptResource).json()
  assert.equal(meta.resource,'https://mcp.trialagents.com/ctis/chatgpt');assert.deepEqual(meta.authorization_servers,['https://intel.trialagents.com/oauth/intel'])
  assert.equal((await post(claudeResource,'tools/list',{})).status,404,'the ChatGPT handler serves only its own path')
  const adapter=(await read('integration/shared-web/lib/adapter.ts')).toString()
  assert.match(adapter,/ctisHttp\(\{authorize,run:runCtis,readWidget:widget\('chatgpt'\),audience:ctisResource\(true\)\}\)/)
  assert.match(adapter,/protectedResource\(oauthIssuer\(\)\+'\/oauth\/intel',ctisResource\(true\)\)/)

  // The view: same bundled workspace, ChatGPT's address and metadata.
  const listed=(await rpc('resources/list')).resources
  assert.deepEqual(listed.map(r=>r.uri),['ui://trialagents-ctis/chatgpt-workspace-v5.html']) // changed by design: a new address for the new view (v4, v5: December 2026)
  assert.equal((await rpc('resources/read',{uri:'ui://trialagents-ctis/chatgpt-workspace-v2.html'})).contents[0].text,'<html>chatgpt view</html>','v2 still reads')
  assert.equal((await rpc('resources/read',{uri:'ui://trialagents-ctis/chatgpt-workspace-v1.html'})).contents[0].text,'<html>chatgpt view</html>','v1 still reads')
  const view=(await rpc('resources/read',{uri:listed[0].uri})).contents[0]
  assert.equal(view.text,'<html>chatgpt view</html>');assert.equal(view.mimeType,'text/html;profile=mcp-app')
  for(const m of [listed[0]._meta,view._meta]){
    assert.deepEqual(m.ui,{domain:'https://ctis.trialagents.com',csp:{connectDomains:[],resourceDomains:[]}})
    assert.equal(m['openai/widgetDomain'],'https://ctis.trialagents.com')
    assert.deepEqual(m['openai/widgetCSP'],{connect_domains:[],resource_domains:[],redirect_domains:['https://ctis.trialagents.com']})
    assert.deepEqual(m['openai/ui'],{preferredDisplayMode:'fullscreen',availableDisplayModes:['fullscreen']})
  }
  await assert.rejects(rpc('resources/read',{uri:'ui://trialagents-ctis/claude-workspace-v3.html'}),'ChatGPT does not serve Claude’s view')
  const init=await rpc('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'chatgpt',version:'1'},capabilities:{}})
  assert.match(init.instructions,/First call open_ctis/)

  // The same workspace-first loop, recorded as ChatGPT. ChatGPT's session makes its own workspace_context.
  const session={_meta:{'openai/session':'conversation-1'}}
  const opened=(await rpc('tools/call',{name:'open_ctis',arguments:{},...session})).structuredContent.result
  assert.equal(opened.view,'projects');assert.ok(opened.workspace_context)
  const other=(await rpc('tools/call',{name:'open_ctis',arguments:{},_meta:{'openai/session':'conversation-2'}})).structuredContent.result
  assert.notEqual(other.workspace_context,opened.workspace_context,'another ChatGPT conversation must open its own workspace')
  const created=await rpc('tools/call',{name:'ctis_create_project',arguments:{workspace_context:opened.workspace_context,request_id:randomUUID(),code:'RX-204',name:'RX-204 initial application',countries:['DE']},...session})
  assert.ok(!created.isError,created.content?.[0]?.text)
  assert.deepEqual(created.structuredContent.result.open,{view:'plan',project:created.structuredContent.result.project.id})
  // ChatGPT refreshes its access token every 15 minutes in a long conversation: the workspace stays the same one.
  const refreshed=await rpc('tools/call',{name:'ctis_read_projects',arguments:{workspace_context:opened.workspace_context},...session},'good-refreshed')
  assert.ok(!refreshed.isError,'a refreshed token keeps this conversation\'s workspace: '+refreshed.content?.[0]?.text)
  // A read with an earlier view's context runs and hands back this conversation's (scope 0.1.22 §3); a save does not.
  const stale=await rpc('tools/call',{name:'ctis_read_projects',arguments:{workspace_context:other.workspace_context},...session})
  assert.ok(!stale.isError,stale.content?.[0]?.text)
  assert.equal(stale.structuredContent.result.workspace_context,opened.workspace_context)
  assert.match(stale.structuredContent.result.workspace_context_note,/earlier view/)
  const wrong=await rpc('tools/call',{name:'ctis_create_project',arguments:{workspace_context:other.workspace_context,request_id:randomUUID(),code:'RX-205',name:'Should not exist'},...session})
  assert.ok(wrong.isError,'a save with a context from another conversation does not run')
  assert.ok(sources.length&&sources.every(s=>s==='ChatGPT'),sources.join())
  // §5.10: the read-only view tool runs reads and refuses any change, whatever the view sends.
  const listedByView=await rpc('tools/call',{name:'ctis_workspace_read',arguments:{request:{op:'project.list'}}})
  assert.ok(!listedByView.isError);assert.ok(Array.isArray(listedByView.structuredContent.result.projects))
  for(const request of [{op:'comment.create',project:created.structuredContent.result.project.id,input:{},requestId:randomUUID()},{op:'project.list',requestId:randomUUID()},{op:'billing.portal'}]){
    const refused=await rpc('tools/call',{name:'ctis_workspace_read',arguments:{request}})
    assert.ok(refused.isError,request.op);assert.equal(refused.structuredContent.status,403);assert.match(refused.content[0].text,/not a read/)
  }
  // OpenAI app review (5.1-5.2): the ChatGPT workspace starts no checkout and opens no billing portal.
  for(const op of ['billing.checkout','billing.portal']){
    const response=await rpc('tools/call',{name:'ctis_workspace_request',arguments:{request:{op,requestId:randomUUID()}}})
    assert.ok(response.isError,op);assert.equal(response.structuredContent.status,403)
    assert.match(response.content[0].text,/managed in your TrialAgents account/)
    assert.doesNotMatch(JSON.stringify(response),/stripe\.com/)
    assert.equal(sources.at(-1),'ChatGPT workspace')
  }
  const override=await rpc('tools/call',{name:'ctis_create_project',arguments:{action:'save_plan',workspace_context:opened.workspace_context,code:'X',name:'X',request_id:randomUUID()},...session})
  assert.ok(override.isError)
  const legacy=await rpc('tools/call',{name:'save_ctis',arguments:{}})
  assert.ok(legacy.isError)
  const panel=await rpc('tools/call',{name:'ctis_workspace_request',arguments:{request:{op:'project.list'}}})
  assert.ok(!panel.isError);assert.equal(sources.at(-1),'ChatGPT workspace')
})

test('ChatGPT sign-in: the CTIS patch adds the ChatGPT audience on top of the Claude one',async()=>{
  const patch=(await read('integration/shared-web/chatgpt.patch')).toString()
  assert.match(patch,/\+export function ctisResource\(chatgpt=false\)\{/)
  assert.match(patch,/\+ return oauthResource\(\)\.replace\(\/\\\/mcp\$\/, ''\)\+\(chatgpt\?'\/ctis\/chatgpt':'\/ctis\/claude'\);/)
  assert.match(patch,/\[ctisResource\(\),ctisResource\(true\)\]:\[\]/,'accepted while CTIS_MCP_ENABLED is not false')
  assert.match(patch,/\|\|resource===ctisResource\(true\)\)await/,'the same account lock')
  assert.match(patch,/\+    : await hasChatGPTConnection\(user\.id,true,parameters\.clientId,isPipeline\|\|isCtis\?parameters\.resource:undefined\);/,'consent checks the CTIS ChatGPT connection')
  const files=[...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(m=>m[1]).sort()
  assert.deepEqual(files,['app/lib/oauth-account-lock.ts','app/lib/oauth-config.ts','app/lib/oauth-validation.ts','app/oauth/authorize/route.ts'])
  // Every changed line is one CTIS added (host.patch), except the consent page's ChatGPT connection check, which only
  // gains "||isCtis": for Intel and Pipeline sign-ins it is the same expression as before.
  const shared='    : await hasChatGPTConnection(user.id,true,parameters.clientId,isPipeline?parameters.resource:undefined);'
  for(const line of patch.split('\n').filter(l=>/^[-+][^-+]/.test(l))){
    if(line==='-'+shared)continue
    if(line==='+'+shared.replace('isPipeline?','isPipeline||isCtis?'))continue
    assert.match(line,/ctis/i,line)
  }
  assert.equal(patch.split('\n').filter(l=>l==='-'+shared).length,1)
  const routes=['integration/shared-web/app/ctis/chatgpt/route.ts','integration/shared-web/app/.well-known/oauth-protected-resource/ctis/chatgpt/route.ts']
  for(const r of routes)assert.match((await read(r)).toString(),/CTIS_MCP_ENABLED!=='false'/)
  const stage=(await read('scripts/stage-app.mjs')).toString()
  assert.match(stage,/\['host\.patch','chatgpt\.patch'\]/);assert.match(stage,/'ctis-chatgpt\.html'/)
})
