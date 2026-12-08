import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {ctisHttp,protectedResource,claudeResource,metadataPath,claudeDomain} from '../mcp/http.mjs'
import {createHash} from 'node:crypto'

test('Claude runs a submission over MCP: plan, loop, block, resume in a new conversation, revise',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const store=ctis(db),user={id:'u:alex',email:'alex@example.org',firstName:'Alex',lastName:'Morgan'}
  const serve=ctisHttp({authorize:(token,aud)=>token==='good'&&aud===claudeResource?user:null,run:store,readWidget:async()=>'<html><head></head><body>workspace</body></html>'})
  let id=0
  const post=(method,params,token='good')=>serve(new Request(claudeResource,{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})}))
  async function rpc(method,params={}){
    const res=await post(method,params),raw=await res.text();assert.equal(res.status,200,raw)
    const json=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6));assert.ifError(json.error);return json.result
  }
  // workspace_context comes from open_ctis (or a save) in the same conversation; every other call carries it.
  let workspace_context
  const withContext=(name,args)=>name==='open_ctis'?args:{workspace_context,...args}
  const call=async(name,args)=>{const r=await rpc('tools/call',{name,arguments:withContext(name,args)});assert.ok(!r.isError,r.content?.[0]?.text);return r.structuredContent.result}
  const fails=async(name,args)=>{const r=await rpc('tools/call',{name,arguments:withContext(name,args)});assert.ok(r.isError,'expected an error');return r.content[0].text}
  const save=(args)=>call('save_ctis',{request_id:randomUUID(),...args})

  await t.test('sign-in and discovery',async()=>{
    const res=await post('tools/list',{},'bad');assert.equal(res.status,401)
    assert.ok(res.headers.get('www-authenticate').includes(metadataPath(claudeResource)))
    const meta=await protectedResource(undefined,claudeResource).json()
    // Changed by design (December 2026): resource_documentation is the short URL ctis.trialagents.com/connectors, as Outsource's.
    assert.equal(meta.resource,'https://mcp.trialagents.com/ctis/claude');assert.equal(meta.resource_documentation,'https://ctis.trialagents.com/connectors')
    // Claude registers with this issuer; the bare host's metadata belongs to another connector and refuses Claude's redirect URI.
    assert.deepEqual(meta.authorization_servers,['https://intel.trialagents.com/oauth/intel'])
    const adapter=await (await import('node:fs/promises')).readFile(new URL('../integration/shared-web/lib/adapter.ts',import.meta.url),'utf8')
    assert.match(adapter,/protectedResource\(oauthIssuer\(\)\+'\/oauth\/intel',ctisResource\(\)\)/,'the host passes the same issuer')
    // The workspace view: Claude displays it only with its own sandbox domain for this server URL (what Pipeline's Claude route sends).
    const expected=createHash('sha256').update('https://mcp.trialagents.com/ctis/claude').digest('hex').slice(0,32)+'.claudemcpcontent.com'
    assert.equal(claudeDomain(claudeResource),expected)
    const listed=(await rpc('resources/list')).resources[0],read=(await rpc('resources/read',{uri:listed.uri})).contents[0]
    assert.equal(listed.mimeType,'text/html;profile=mcp-app');assert.equal(read.text,'<html><head></head><body>workspace</body></html>')
    for(const meta of [listed._meta,read._meta])assert.deepEqual(meta.ui,{domain:expected,csp:{connectDomains:[],resourceDomains:[]}})
    // Changed by design (December 2026): v7 (fixed sidebar head, clickable document cells); v6 (Versions panel, steps done by a person, Revise); v5 before it (versions list,
    // Critical/Minor/Team, side-panel text), so Claude reads the new
    // view instead of the one it kept under v4.
    assert.equal(listed.uri,'ui://trialagents-ctis/claude-workspace-v7.html','an address never served with another domain')
    assert.equal((await rpc('resources/read',{uri:'ui://trialagents-ctis/claude-workspace-v4.html'})).contents[0].text,read.text,'v4 still reads')
    assert.equal((await rpc('resources/read',{uri:'ui://trialagents-ctis/claude-workspace-v3.html'})).contents[0].text,read.text,'v3 still reads')
    const old=(await rpc('resources/read',{uri:'ui://trialagents-ctis/claude-workspace-v1.html'})).contents[0]
    assert.equal(old.uri,'ui://trialagents-ctis/claude-workspace-v1.html');assert.equal(old.text,read.text,'conversations holding the old address still get the view')
    const init=await rpc('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'test',version:'1'},capabilities:{}})
    assert.equal(init.serverInfo.name,'TrialAgents CTIS');assert.match(init.instructions,/get_ctis_step/);assert.match(init.instructions,/never open with questions/)
  })

  await t.test('four tools, so at most four permission prompts; only save_ctis writes, and it never overwrites or deletes',async()=>{
    const {tools:listed}=await rpc('tools/list')
    const appOnly=listed.filter(x=>x._meta.ui?.visibility?.includes('app')),tools=listed.filter(x=>!appOnly.includes(x))
    assert.deepEqual(appOnly.map(x=>x.name),['ctis_workspace_read','ctis_workspace_request'],'the workspace view’s own tools are hidden from the model')
    assert.equal(appOnly[0].annotations.readOnlyHint,true,'the view reads without a prompt')
    assert.deepEqual(tools.map(x=>x.name),['open_ctis','read_ctis','get_ctis_step','save_ctis'])
    // Changed by design (December 2026): only open_ctis shows the view; saves no longer open another one, the open view follows them.
    assert.deepEqual(tools.filter(x=>x._meta.ui?.resourceUri).map(x=>x.name),['open_ctis'],'only opening shows the workspace view')
    const opener=tools.find(x=>x.name==='open_ctis').description
    assert.match(opener,/Open it once per conversation/,'open_ctis tells Claude to open the workspace once')
    assert.doesNotMatch(opener,/Saves show it/,'saves no longer show the workspace')
    for(const x of tools){
      assert.equal(x.inputSchema.type,'object');assert.ok(!x.inputSchema.oneOf&&!x.inputSchema.anyOf)
      assert.equal(x.annotations.readOnlyHint,x.name!=='save_ctis',x.name)
      assert.equal(x.annotations.destructiveHint,false,x.name)
      assert.equal(x.securitySchemes[0].type,'oauth2')
    }
    for(const word of ['approv','share','invite','upload','delete','continue'])assert.ok(!tools.some(x=>x.name.includes(word)),word)
  })

  await t.test('workspace first: nothing else runs until open_ctis has shown the workspace in this conversation',async()=>{
    for(const [name,args] of [['read_ctis',{what:'planning',countries:['DE']}],['read_ctis',{what:'projects'}],
      ['save_ctis',{action:'create_project',request_id:randomUUID(),code:'EX-0',name:'Should not exist'}]]){
      for(const ctx of [undefined,'guessed-context']){
        const r=await rpc('tools/call',{name,arguments:{...args,...(ctx?{workspace_context:ctx}:{})}})
        assert.ok(r.isError,name);assert.match(r.content[0].text,/open_ctis now.*has not run/)
      }
    }
    const opened=await call('open_ctis',{})
    assert.equal(opened.view,'projects');assert.equal(typeof opened.workspace_context,'string')
    assert.match((await rpc('tools/call',{name:'open_ctis',arguments:{}})).content[0].text,/workspace_context/,'the model sees it in the text result too')
    workspace_context=opened.workspace_context
    assert.equal((await call('read_ctis',{what:'projects'})).projects.length,0,'the refused create_project did not run')
  })

  let project
  await t.test('plan: planning catalog, project, plan shown in the workspace',async()=>{
    const planning=await call('read_ctis',{what:'planning',countries:['DE'],submission_type:'Initial application'})
    assert.match(planning.naming.text,/Filename/);assert.match(planning.instructions.text,/planning checklist/i);assert.deepEqual(planning.missing,['Part I','DE'])
    const created=await save({action:'create_project',code:'EX-101',name:'EX-101 initial application',sponsor:'Example Bio GmbH',submission_type:'Initial application'})
    project=created.project.id;assert.match(created.next_hint,/save_plan/);assert.equal(created.workspace_context,workspace_context,'saves return the same context')
    const plan=await save({action:'save_plan',project,revision:0,
      documents:[{id:'D01',name:'Protocol synopsis',part:'I',country:'EU',language:'en',code:'D1_protocol-synopsis',filename:'EX101_D1_protocol-synopsis_EU_en'},
        {id:'D04',name:'SIS and ICF – adults',part:'II',country:'DE',language:'de',code:'L1_SIS-ICF',variant:'adults',filename:'EX101_L1_SIS-ICF_adults_DE_de'},
        {id:'D05',name:'Recruitment arrangements',part:'II',country:'DE',language:'en',code:'K1_recruitment-arrangements',filename:'EX101_K1_recruitment-arrangements_DE_en'}],
      steps:[{type:'draft'},{type:'qc'},{type:'style'}],not_applicable:[{document:'D01',step:'ST'}]})
    assert.deepEqual(plan.steps,['DR Draft','QC Source QC','ST Style']);assert.match(plan.url,/^https:\/\/ctis\.trialagents\.com\/\?project=/)
    assert.deepEqual(plan.open,{view:'plan',project},'after saving a plan, the workspace opens on it')
    assert.doesNotMatch(plan.next_hint,/open_ctis/,'no second call: the save shows the workspace itself')
    await fails('save_ctis',{action:'save_plan',request_id:randomUUID(),project,revision:0,documents:[],steps:[{type:'draft'}]})
    // Part I national-language versions (a German IMP label) may carry the member state; Part II may never be EU.
    const other=(await save({action:'create_project',code:'EX-102',name:'EX-102 labels'})).project.id
    const doc=(id,part,country,code)=>({id,name:code,part,country,language:country==='DE'?'de':'en',code,filename:'EX102_'+code+'_'+country})
    assert.match(await fails('save_ctis',{action:'save_plan',request_id:randomUUID(),project:other,revision:0,documents:[doc('D01','II','EU','K1_recruitment-arrangements')],steps:[{type:'draft'}]}),/D01: Part II documents use a member state code/)
    const labels=await save({action:'save_plan',project:other,revision:0,documents:[doc('D01','I','EU','J1_label-IMP'),{...doc('D02','I','DE','J1_label-IMP'),variant:'DE',based_on:'D01'}],steps:[{type:'draft'}]})
    assert.deepEqual(labels.documents.map(d=>d.country),['EU','DE'])
  })

  await t.test('the loop: each step’s context comes from the server; findings block; the loop moves on',async()=>{
    const first=await call('get_ctis_step',{project})
    assert.equal(first.deliverable,'D01-DR');assert.equal(first.base,0)
    assert.deepEqual(first.instructions.map(i=>i.id),['draft','findings'])
    assert.ok(first.styling.instructions.some(x=>x.from==='design'),'draft gets the general styling instructions')
    const doc=(t)=>({title:'',sections:[{id:'S01',heading:'Summary',blocks:[{type:'paragraph',text:t}]}]})
    let r=await save({action:'save_version',project,deliverable:'D01-DR',base:0,content:doc('Adults aged 18 or older.')})
    assert.match(r.next_hint,/next is D01-QC/)
    // Round 11: a step that does not finish the run keeps the plan on screen; the document opens once all steps are done.
    assert.equal(r.final_ready,false);assert.deepEqual(r.open,{view:'plan',project});assert.doesNotMatch(r.url,/deliverable=/)
    const qc=await call('get_ctis_step',{project})
    assert.equal(qc.input.deliverable,'D01-DR');assert.equal(qc.input.content.sections[0].blocks[0].text,'Adults aged 18 or older.')
    r=await save({action:'save_version',project,deliverable:'D01-QC',base:0,content:doc('Adults aged 18 or older.'),
      claims:[{section:'S01',text:'adults aged 18 or older',kind:'source',source:{name:'EX-101 protocol',version:'3.0',locator:'§4.1',quote:'Adults aged 18 years or older.'}}]})
    assert.match(r.next_hint,/next is D04-DR/)
    assert.equal(r.final_ready,true);assert.deepEqual(r.open,{view:'plan',project,deliverable:'D01-QC'},'the last step opens the final version')
    const d04=await call('get_ctis_step',{project})
    assert.deepEqual(d04.styling.instructions.map(x=>x.from),['design','default','L1_SIS-ICF'])
    r=await save({action:'save_version',project,deliverable:'D04-DR',base:0,content:doc('Reisekosten bis 50 € pro Besuch.'),
      findings:[{category:'conflict',text:'The manual caps reimbursement at €50 for documented expenses.',section:'S01',key:'reimbursement'}]})
    // Changed by design (RUN-2): the finding does not stop the document; the run goes on with it.
    assert.equal(r.status.status,'done');assert.match(r.next_hint,/next is D04-QC/);assert.match(r.next_hint,/Do not wait for the user/)
  })

  // Changed by design (RUN-2, RUN-5, RUN-16): a new conversation resumes at the next step of the run; open issues are
  // listed, never a stop; the template and sources are sent once per run.
  await t.test('a new conversation resumes from the server; open issues do not stop it; the template is sent once per run',async()=>{
    const next=await call('get_ctis_step',{project})
    assert.equal(next.deliverable,'D04-QC');assert.equal(next.run,1);assert.equal(next.version,'v1')
    assert.deepEqual(next.earlier_issues[0].open.map(o=>o.category),['conflict'])
    assert.ok(!next.sources&&next.sources_digest,'later steps of a run name the source list by digest')
    const full=await call('get_ctis_step',{project,full:true})
    assert.equal(full.sources_digest,next.sources_digest);assert.ok(Array.isArray(full.sources))
    const text=await fails('save_ctis',{action:'save_version',request_id:randomUUID(),project,deliverable:'D04-ST',base:0,content:{title:'',sections:[{id:'S01',heading:'',blocks:[]}]}})
    assert.match(text,/Run D04-QC first/)
    await save({action:'save_version',project,deliverable:'D04-QC',base:0})
    const st=await save({action:'save_version',project,deliverable:'D04-ST',base:0})
    assert.equal(st.version,'v1');assert.match(st.next_hint,/next is D05-DR/)
  })

  // Changed by design (REV-4): a revision is a new run from Draft against the finished version.
  await t.test('revise: the server sends the comments; only changed sections come back',async()=>{
    await store(user,{op:'comment.create',project,requestId:randomUUID(),input:{deliverable:'D04-DR',version:1,text:'Keep the condition about documented expenses.',anchor:{section:'S01'}}},'web')
    await store(user,{op:'revision.request',project,requestId:randomUUID(),input:{deliverable:'D04-ST',n:1}},'web')
    const ctx=await call('get_ctis_step',{project})
    assert.equal(ctx.deliverable,'D04-DR');assert.equal(ctx.revise,true);assert.equal(ctx.run,2)
    assert.deepEqual(ctx.threads.filter(x=>x.severity!=='flagged').map(x=>[x.deliverable,x.number,x.kind]),[['D04-DR',1,'finding'],['D04-DR',2,'comment']])
    assert.ok(ctx.threads.filter(x=>x.severity==='flagged').every(x=>x.deliverable==='D04-ST'),'flagged Word fields of Style are listed too')
    assert.equal(ctx.revision.version,'v1');assert.equal(ctx.input.deliverable,'D04-ST');assert.match(ctx.output,/changes/)
    assert.deepEqual(ctx.instructions.map(i=>i.id),['revision','draft','findings'])
    const r=await save({action:'save_version',project,deliverable:'D04-DR',base:1,
      changes:{sections:[{id:'S01',heading:'Reisekosten',blocks:[{type:'paragraph',text:'Dokumentierte Reisekosten werden bis 50 € pro Besuch erstattet.'}]}]},
      addressed:[{thread:2,deliverable:'D04-DR',reply:'Kept the documented-expenses condition.'}]})
    assert.equal(r.status.status,'done');assert.equal(r.n,2);assert.equal(r.version,'v2');assert.match(r.next_hint,/next is D04-QC/)
    const read=await call('read_ctis',{what:'deliverable',project,deliverable:'D04-DR'})
    assert.equal(read.threads.find(x=>x.number===2).replies[0].source,'Claude')
  })

  await t.test('the Style step fills the form; the result links to the workspace',async()=>{
    const doc={title:'Recruitment arrangements',sections:[{id:'S01',heading:'Recruitment',blocks:[{type:'paragraph',text:'See form.'}]}]}
    await save({action:'save_version',project,deliverable:'D05-DR',base:0,content:doc})
    await save({action:'save_version',project,deliverable:'D05-QC',base:0,content:doc})
    const style=await call('get_ctis_step',{project,deliverable:'D05-ST'})
    assert.equal(style.styling.kind,'form');assert.ok(style.styling.slots.some(x=>x.id==='kv108'&&x.accepts==='choice'))
    const bad=await fails('save_ctis',{action:'save_version',request_id:randomUUID(),project,deliverable:'D05-ST',base:0,content:doc,fill:{wrong:'x'}})
    assert.match(bad,/Unknown Word fields: wrong/)
    const r=await save({action:'save_version',project,deliverable:'D05-ST',base:0,content:doc,fill:{kv101:'EX-101',kv102:'2026-500123-45-00',date:'1 Dec 2026',kv107:'false',kv108:'false',kv109:'false',kv110:'false'}})
    assert.equal(r.file,'K1_recruitment-arrangements_DE_en_v1.docx')
    assert.ok(r.findings.every(f=>f.category==='missing'),'required answers not given are reported')
    assert.match(r.url,/deliverable=D05-ST/)
  })

  await t.test('reads and sources',async()=>{
    const list=await call('read_ctis',{what:'projects'});assert.equal(list.projects[0].code,'EX-101')
    const plan=await call('read_ctis',{what:'project',project});assert.ok(plan.documents.length===3);assert.ok(plan.next_hint)
    const open=await call('open_ctis',{project,deliverable:'D04-DR'});assert.match(open.url,/deliverable=D04-DR/)
    const item=await call('read_ctis',{what:'catalog_item',id:'K1_recruitment-arrangements_DE'});assert.equal(item.kind,'form')
    const found=await call('read_ctis',{what:'catalog_search',category:'styling',code:'L1_SIS-ICF'});assert.deepEqual(found.items.map(i=>i.id),['L1_SIS-ICF'])
    const src=await call('read_ctis',{what:'sources',project,query:'adults'});assert.deepEqual(src.passages,[])
    // Without a query or a source: the project's sources with what each holds, read before asking for a file.
    assert.ok(Array.isArray((await call('read_ctis',{what:'sources',project})).sources))
    const {entries}=await call('read_ctis',{what:'logs',project})
    assert.ok(entries.every(e=>['Claude','web'].includes(e.source)))
  })
})
