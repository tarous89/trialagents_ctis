// ChatGPT: files the user attaches reach TrialAgents CTIS (openai/fileParams), a sponsor-redacted protocol counts as the
// redacted version, and a provisional project (TRIAL-1) is renamed from the protocol without changing any filename.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {PDFDocument,StandardFonts} from 'pdf-lib'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir as loadCatalogDir} from '../app/server/catalog-files.mjs'
import {ctisHttp,chatgptResource} from '../mcp/http.mjs'
import {fetchAttachment} from '../mcp/tools.mjs'

async function redactedProtocol(){
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),page=pdf.addPage([595,842])
  page.drawText('Clinical Study Protocol IZA-01, version 2.0 (redacted)',{x:60,y:780,size:14,font})
  page.drawText('Study population: adults with non-small cell lung cancer. Sponsor contact: [redacted]',{x:60,y:740,size:10,font})
  return Buffer.from(await pdf.save())
}

test('ChatGPT: an attached redacted protocol is stored and is the redacted version; filenames carry no study code',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const store=ctis(db),user={id:'u:alex',email:'alex@example.org',firstName:'Alex',lastName:'Kim'}
  const pdf=await redactedProtocol(),fetched=[]
  const fetcher=async(url,init)=>{
    fetched.push(url);assert.equal(init.redirect,'manual')
    if(url==='https://files.oaiusercontent.com/redirect')return new Response(null,{status:302,headers:{location:'https://files.oaiusercontent.com/protocol'}})
    if(url==='https://files.oaiusercontent.com/expired')return new Response('expired',{status:403})
    return new Response(pdf,{headers:{'content-type':'application/pdf'}})
  }
  const serve=ctisHttp({audience:chatgptResource,authorize:()=>user,run:store,fetcher})
  let id=0
  async function call(name,args={}){
    const res=await serve(new Request(chatgptResource,{method:'POST',headers:{authorization:'Bearer good','content-type':'application/json',accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:args,_meta:{'openai/session':'c1'}}})}))
    const raw=await res.text(),body=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6))
    assert.ifError(body.error);return body.result
  }
  const ok=r=>{assert.ok(!r.isError,r.content?.[0]?.text);return r.structuredContent.result}
  const workspace_context=ok(await call('open_ctis')).workspace_context

  // No study code yet: the provisional TRIAL-1. Filenames the assistant prefixes with it are stored without it.
  const created=ok(await call('ctis_create_project',{workspace_context,request_id:randomUUID(),code:'TRIAL-1',name:'Trial 1',countries:['IE']}))
  const project=created.project.id
  const plan=ok(await call('ctis_save_plan',{workspace_context,request_id:randomUUID(),project,revision:created.project.revision,steps:[{type:'draft'},{type:'checklist'}],documents:[
    {id:'D01',name:'Protocol',part:'I',country:'EU',language:'en',code:'D1_protocol',filename:'TRIAL1_D1_protocol_EU_en',supplied:true},
    {id:'D02',name:'Cover letter',part:'I',country:'EU',language:'en',code:'C1_cover-letter',filename:'Trial-1_C1_cover-letter_EU_en'},
    {id:'D03',name:'Recruitment arrangements',part:'II',country:'IE',language:'en',code:'K1_recruitment-arrangements'}]}))
  assert.deepEqual(plan.documents.map(d=>d.filename),['D1_protocol_EU_en','C1_cover-letter_EU_en','K1_recruitment-arrangements_IE_en'])

  // The user attaches the redacted protocol in the chat: ChatGPT passes it as a file, and the server stores it.
  const attachment={download_url:'https://files.oaiusercontent.com/redirect',file_id:'file_1',file_name:'IZA-01_protocol_v2.0_redacted.pdf',mime_type:'application/pdf'}
  const recorded=await call('ctis_record_resource',{workspace_context,request_id:randomUUID(),project,category:'source',name:'Protocol IZA-01 (redacted)',type:'Protocol',version:'2.0',file:attachment,attach_to_project:true})
  const rec=ok(recorded)
  assert.equal(rec.stored,true,'stored, so every step can search and quote it')
  assert.deepEqual(fetched,['https://files.oaiusercontent.com/redirect','https://files.oaiusercontent.com/protocol'])
  assert.match(rec.next_hint,/provisional code TRIAL-1/);assert.match(rec.next_hint,/update_project/)
  // Changed by design (December 2026): a source that clearly matches a supplied document is taken by the server on its own,
  // as the document's file and, named redacted, as its redacted version too; never held outside.
  assert.deepEqual(rec.supplied_from_sources?.map(x=>[x.document,!!x.redacted]),[['D01',true]])
  const found=ok(await call('ctis_read_sources',{workspace_context,project,query:'non-small cell lung cancer'}))
  assert.ok(JSON.stringify(found).includes('non-small cell'),'the protocol text is searchable')

  // A link that is not ChatGPT's file store is never fetched. The source is still recorded, its original pending.
  const before=fetched.length
  for(const download_url of ['http://files.oaiusercontent.com/x','https://intel-agent-app:10000/admin','https://evil.example/oaiusercontent.com','https://anyone.blob.core.windows.net/f.pdf']){
    const bad=ok(await call('ctis_record_resource',{workspace_context,request_id:randomUUID(),project,category:'source',name:'X',type:'Protocol',file:{download_url,file_id:'f'}}))
    assert.equal(bad.original,'pending');assert.doesNotMatch(bad.next_hint,/Sources page/)
  }
  assert.equal(fetched.length,before)
  const named=ok(await call('ctis_record_resource',{workspace_context,request_id:randomUUID(),project,category:'source',name:'X',type:'Protocol',file:'protocol.pdf'}))
  assert.equal(named.original,'pending','a name is not a file');assert.match(named.original_reason,/not its name/)

  // A failed attachment and a stale workspace_context leave an entry in the activity log: the tool, the check that failed,
  // the file's name and host, never its link. A rolled-back call left nothing before.
  const expired=ok(await call('ctis_record_resource',{workspace_context,request_id:randomUUID(),project,category:'source',name:'Protocol',type:'Protocol',
    file:{download_url:'https://files.oaiusercontent.com/expired',file_id:'f2',file_name:'BCX-protocol.pdf',mime_type:'application/pdf'}}))
  assert.equal(expired.original,'pending');assert.match(expired.original_reason,/could not be downloaded \(403\)/)
  // A read with an older workspace_context runs and hands back this conversation's (the comments are never lost to it);
  // a save with one still opens the workspace first.
  const staleRead=ok(await call('ctis_read_project',{workspace_context:'3ev29ow998Od6FM7rLATTjNE',project}))
  assert.equal(staleRead.workspace_context,workspace_context);assert.match(staleRead.workspace_context_note,/earlier view/)
  const stale=await call('ctis_reply',{workspace_context:'3ev29ow998Od6FM7rLATTjNE',request_id:randomUUID(),project,deliverable:'D02-DR',thread:1,text:'Noted.'})
  assert.ok(stale.isError)
  assert.match(stale.content[0].text,/open_ctis now \(arguments \{"project":"[0-9a-f-]{36}","deliverable":"D02-DR"\}\), then repeat this call/)
  assert.match(stale.content[0].text,/and the same request_id\. The workspace_context you sent belongs to another view of the workspace.*do not ask the user to click again\. This call has not run\./)
  assert.deepEqual(stale.structuredContent.retry,{tool:'open_ctis',arguments:{project,deliverable:'D02-DR'}})
  const logged=ok(await call('ctis_read_logs',{workspace_context,project})).entries.filter(e=>e.action==='request.failed')
  const download=logged.find(e=>e.details.check==='download')
  assert.ok(download,JSON.stringify(logged.map(e=>e.details)))
  assert.equal(download.source,'ChatGPT');assert.equal(download.target,'ctis_record_resource')
  assert.deepEqual({stage:download.details.stage,status:download.details.status,http:download.details.http,host:download.details.host,file_name:download.details.file_name},
    {stage:'attachment',status:400,http:403,host:'files.oaiusercontent.com',file_name:'BCX-protocol.pdf'})
  assert.ok(!JSON.stringify(logged).includes('/expired'),'the download link is never logged')
  assert.ok(logged.some(e=>e.details.check==='host'&&e.details.host==='evil.example'),'a link off ChatGPT\'s file store is logged with its host')
  assert.ok(logged.some(e=>e.details.check==='reference'),'a file name passed in place of the attachment')
  const context=logged.find(e=>e.details.stage==='context')
  assert.deepEqual([context.target,context.details.context,context.details.status],['ctis_reply','other',409])
  for(const source of ['web','ChatGPT workspace'])
    await assert.rejects(store(user,{op:'failure.record',project,input:{tool:'x',stage:'request',status:400}},source),/Only an assistant/,'people and the view cannot write these entries')

  // It is the sponsor's redacted version and the only file: the plan shows no redaction left to make.
  const supplied=ok(await call('ctis_supply_document',{workspace_context,request_id:randomUUID(),project,document:'D01',redacted_resource:rec.resource,held_outside:true,sponsor_version:'2.0'}))
  assert.equal(supplied.redacted.file,'IZA-01_protocol_v2.0_redacted.pdf')
  const read=ok(await call('ctis_read_project',{workspace_context,project}))
  assert.equal(read.documents.find(d=>d.id==='D01').redaction.status,'done')

  // Supplied as the full document by mistake: the result says so.
  const wrong=ok(await call('ctis_supply_document',{workspace_context,request_id:randomUUID(),project,document:'D01',file:{...attachment,download_url:'https://files.oaiusercontent.com/protocol'}}))
  assert.match(wrong.next_hint,/named as a redacted version/)

  // The protocol gives the study code: renaming the project changes no filename.
  const renamed=ok(await call('ctis_update_project',{workspace_context,request_id:randomUUID(),project,revision:read.project.revision,code:'IZA-01',name:'IZABRIGHT-Lung01'}))
  assert.ok(renamed.revision>read.project.revision)
  const after=ok(await call('ctis_read_project',{workspace_context,project}))
  assert.equal(after.project.code,'IZA-01')
  assert.deepEqual(after.documents.map(d=>d.filename).sort(),['C1_cover-letter_EU_en','D1_protocol_EU_en','K1_recruitment-arrangements_IE_en'])
})

test('attachments: size limit and file name fallbacks',async()=>{
  const big=async()=>new Response('x',{headers:{'content-length':String(26*1024*1024)}})
  await assert.rejects(fetchAttachment({download_url:'https://files.oaiusercontent.com/a'},big),/25 MB/)
  const named=await fetchAttachment({download_url:'https://files.oaiusercontent.com/a'},async()=>new Response('hello',{headers:{'content-disposition':'attachment; filename="IB v7.docx"'}}))
  assert.equal(named.name,'IB v7.docx');assert.equal(Buffer.from(named.content_base64,'base64').toString(),'hello')
  const typed=await fetchAttachment({download_url:'https://files.oaiusercontent.com/a',mime_type:'application/pdf'},async()=>new Response('%PDF'))
  assert.equal(typed.name,'attachment.pdf')
})
