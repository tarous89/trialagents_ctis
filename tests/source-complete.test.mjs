// Sources are kept the first time (scope 0.1.21 §1.1): a failed attachment keeps the rest of the call, a source holds its
// original file and the assistant's extract side by side, a retry completes the source instead of recording another,
// and a source an editor records is part of the project.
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
import {invoke} from '../mcp/tools.mjs'

const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Kim'}
const editor={id:'u:editor',email:'editor@example.org',firstName:'Lee',lastName:'Chan'}

async function setup(t){
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  return {pg,db,store:ctis(db)}
}
async function protocolPdf(lines){
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),page=pdf.addPage([595,842])
  lines.forEach((l,i)=>page.drawText(l,{x:60,y:780-i*20,size:11,font}))
  return Buffer.from(await pdf.save())
}
// A ChatGPT conversation over the real endpoint.
function chatgpt(store,user,fetcher){
  const serve=ctisHttp({audience:chatgptResource,authorize:()=>user,run:store,fetcher})
  let id=0
  const call=async(name,args={})=>{
    const res=await serve(new Request(chatgptResource,{method:'POST',headers:{authorization:'Bearer good','content-type':'application/json',accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:args,_meta:{'openai/session':'s1'}}})}))
    const raw=await res.text(),body=JSON.parse(raw.startsWith('{')?raw:raw.split('\n').find(l=>l.startsWith('data: ')).slice(6))
    assert.ifError(body.error);return body.result
  }
  return call
}
const ok=r=>{assert.ok(!r.isError,r.content?.[0]?.text);return r.structuredContent.result}

test('§5.1-2: a file given as a string keeps the text; complete_resource adds the PDF; both are searchable; parts arrive in order',async t=>{
  const {store}=await setup(t)
  const pdf=await protocolPdf(['Clinical Study Protocol BX-212, version 5.0','Primary endpoint: progression-free survival assessed by blinded central review.'])
  const call=chatgpt(store,owner,async()=>new Response(pdf,{headers:{'content-type':'application/pdf'}}))
  const workspace_context=ok(await call('open_ctis')).workspace_context
  const project=ok(await call('ctis_create_project',{workspace_context,request_id:randomUUID(),code:'BX-212',name:'BX-212'})).project.id

  // The model passed the file's name, not the attachment: the call still records the source with its text.
  const r=ok(await call('ctis_record_resource',{workspace_context,request_id:randomUUID(),project,category:'source',name:'Protocol',type:'Protocol',version:'5.0',
    file:'BX-212_protocol_v5.pdf',text:'# Synopsis\nStudy population: adults with relapsed myeloma after two prior lines.',coverage:'synopsis'}))
  assert.equal(r.original,'pending');assert.equal(r.stored,true);assert.equal(r.text,'searchable')
  assert.equal(r.receipt,'Protocol v5.0 · text: extract (synopsis) · original: pending')
  assert.doesNotMatch(r.next_hint,/upload/i,'no request for an upload: nothing needs the original yet')
  assert.match(r.next_hint,/Tell the user in one line: Protocol v5\.0/)
  const logs=ok(await call('ctis_read_logs',{workspace_context,project})).entries
  const failed=logs.find(e=>e.action==='request.failed')
  assert.equal(failed.details.check,'reference');assert.equal(failed.details.continued,true)
  assert.ok(logs.some(e=>e.action==='resource.recorded'),'the source itself is recorded')

  // The attachment, passed properly: added to the same source. The file's passages say so; the extract stays.
  const done=ok(await call('ctis_complete_resource',{workspace_context,request_id:randomUUID(),project,resource:r.resource,
    file:{download_url:'https://files.oaiusercontent.com/p',file_id:'file_9',file_name:'BX-212_protocol_v5.pdf',mime_type:'application/pdf'}}))
  assert.equal(done.resource,r.resource);assert.equal(done.original,'stored')
  assert.equal(done.receipt,'Protocol v5.0 · text: from the file + extract (synopsis) · original: stored')
  const read=await store(owner,{op:'source.read',project,input:{resource:r.resource,from:1,count:10}})
  assert.deepEqual(read.passages.map(p=>p.origin),['file','assistant_extract'],'the file first, then the extract')
  assert.ok(read.passages[1].passage>100000,'extract passages keep their own numbers')
  const pfs=await store(owner,{op:'source.search',project,input:{query:'progression-free survival'}})
  assert.equal(pfs.passages[0].origin,'file')
  const myeloma=await store(owner,{op:'source.search',project,input:{query:'relapsed myeloma'}})
  assert.equal(myeloma.passages[0].origin,'assistant_extract')

  // A newer file replaces only the file's passages.
  const v2=await protocolPdf(['Clinical Study Protocol BX-212, version 5.0 (corrected)','Primary endpoint: overall survival.'])
  const call2=chatgpt(store,owner,async()=>new Response(v2,{headers:{'content-type':'application/pdf'}}))
  const wc2=ok(await call2('open_ctis')).workspace_context
  ok(await call2('ctis_complete_resource',{workspace_context:wc2,request_id:randomUUID(),project,resource:r.resource,file:{download_url:'https://files.oaiusercontent.com/q',file_id:'file_10'}}))
  const again=await store(owner,{op:'source.read',project,input:{resource:r.resource,from:1,count:10}})
  assert.match(again.passages[0].text,/overall survival/);assert.equal(again.passages.filter(p=>p.origin==='assistant_extract').length,1)

  // A long extract in three parts, sent out of order (and one part twice): read back in order, never doubled.
  const scan=ok(await call('ctis_record_resource',{workspace_context,request_id:randomUUID(),project,category:'source',name:'IB (read from scan)',type:'Investigator’s brochure',version:'9',
    part:3,parts:3,text:'# Part three\nThird: nonclinical toxicology.',coverage:'sections 1-9'}))
  assert.deepEqual(scan.parts,{expected:3,received:[3]});assert.match(scan.next_hint,/remaining parts \(1, 2 of 3\)/)
  assert.equal(scan.receipt,'IB (read from scan) v9 · text: extract (sections 1-9; 1 of 3 parts) · original: pending')
  for(const [part,text] of [[1,'# Part one\nFirst: physical and chemical properties.'],[2,'# Part two\nSecond: pharmacokinetics.'],[2,'# Part two\nSecond: pharmacokinetics.']])
    ok(await call('ctis_complete_resource',{workspace_context,request_id:randomUUID(),project,resource:scan.resource,part,parts:3,text}))
  const parts=await store(owner,{op:'source.read',project,input:{resource:scan.resource,from:1,count:10}})
  assert.deepEqual(parts.passages.map(p=>p.locator.section),['Part one','Part two','Part three'])
  assert.equal(parts.total,3)
  const listed=ok(await call('ctis_read_sources',{workspace_context,project})).sources
  assert.equal(listed.find(s=>s.id===scan.resource).receipt,'IB (read from scan) v9 · text: extract (sections 1-9) · original: pending')
  assert.match(listed.find(s=>s.id===scan.resource).note,/only text is an extract/)
})

test('§5.3: the same name and version is the same source; the same bytes are a duplicate; another version is new',async t=>{
  const {store}=await setup(t)
  const call=(args)=>invoke('save_ctis',{request_id:randomUUID(),...args},r=>store(owner,r,'Claude')).then(ok)
  const project=(await call({action:'create_project',code:'EX-9',name:'EX-9'})).project.id
  const b64=t=>Buffer.from(t).toString('base64')
  const first=await call({action:'record_resource',project,category:'source',name:'Protocol',type:'Protocol',version:'2.0',text:'# Design\nRandomised, double-blind.'})
  const retry=await call({action:'record_resource',project,category:'source',name:'protocol',type:'Protocol',version:'2.0',file_base64:b64('Protocol text, version 2.0.'),file_name:'protocol.txt'})
  assert.equal(retry.resource,first.resource);assert.equal(retry.reused,true);assert.equal(retry.original,'stored')
  assert.match(retry.next_hint,/recorded before; what you sent completed it/)
  // The same file under another name: the source that already holds it.
  const copy=await call({action:'record_resource',project,category:'source',name:'Study protocol',type:'Protocol',version:'',file_base64:b64('Protocol text, version 2.0.'),file_name:'copy.txt'})
  assert.equal(copy.duplicate_of,first.resource);assert.equal(copy.resource,first.resource);assert.match(copy.next_hint,/already source/)
  // Round 13 (the OpenAI scan): recording adds only. Recording it again with another file or text replaces nothing:
  // the source is returned unchanged and the hint points to complete_resource, which replaces (and is destructive).
  const before=(await store(owner,{op:'source.read',project,input:{resource:first.resource,from:1,count:20}})).passages.map(p=>p.text)
  const again=await call({action:'record_resource',project,category:'source',name:'Protocol',type:'Protocol',version:'2.0',text:'# Design\nOpen-label.',file_base64:b64('Another file.'),file_name:'other.txt'})
  assert.equal(again.resource,first.resource);assert.deepEqual(again.unchanged,['file','text'])
  assert.match(again.next_hint,/nothing was replaced.*complete_resource/)
  assert.deepEqual((await store(owner,{op:'source.read',project,input:{resource:first.resource,from:1,count:20}})).passages.map(p=>p.text),before,'the stored text is unchanged')
  // Another version stays its own source.
  const v3=await call({action:'record_resource',project,category:'source',name:'Protocol',type:'Protocol',version:'3.0',text:'Version 3.'})
  assert.notEqual(v3.resource,first.resource)
  const sources=(await store(owner,{op:'source.list',project,input:{}})).sources
  assert.deepEqual(sources.map(s=>s.version).sort(),['2.0','3.0'])
})

test('§5.4: a source an editor records is attached to the project and reaches get_ctis_step',async t=>{
  const {pg,store}=await setup(t)
  const project=(await store(owner,{op:'project.create',requestId:randomUUID(),input:{code:'EX-10',name:'EX-10'}},'web')).project.id
  await store(owner,{op:'plan.save',project,requestId:randomUUID(),revision:0,input:{documents:[{id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'}],steps:[{type:'draft'}]}},'web')
  await pg.query("UPDATE ctis.account SET plan='team' WHERE user_id=$1",[owner.id])
  await store(owner,{op:'share.create',project,requestId:randomUUID(),input:{email:editor.email,scope:'project',role:'editor'}},'web')
  const call=(args)=>invoke('save_ctis',{request_id:randomUUID(),...args},r=>store(editor,r,'ChatGPT')).then(ok)
  const r=await call({action:'record_resource',project,category:'source',name:'Protocol',type:'Protocol',version:'1.0',attach_to_project:true,text:'# Visits\nScreening, day 1, week 4.'})
  assert.equal(r.attached,true)
  const step=ok(await invoke('get_ctis_step',{project},q=>store(editor,q,'ChatGPT')))
  const src=step.sources.find(s=>s.id===r.resource)
  assert.ok(src,'the editor\'s source is one of the step\'s sources');assert.equal(src.searchable,true);assert.equal(src.original,'pending')
})
