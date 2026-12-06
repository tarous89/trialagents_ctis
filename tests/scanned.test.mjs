// Scanned PDFs are not read (no OCR): stored, and the user is asked plainly for a text-based PDF, the Word file, or
// the synopsis pasted into the chat.
import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {PGlite} from '@electric-sql/pglite'
import {PDFDocument,StandardFonts} from 'pdf-lib'
import {ctis} from '../app/server/store.mjs'
import {invoke} from '../mcp/tools.mjs'

const {createCanvas}=createRequire(import.meta.url)('@napi-rs/canvas')
const pg=new PGlite()
const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
const run=ctis(db),owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Morgan'}
before(async()=>{await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))})
after(()=>pg.close())

// textPages pages with a text layer, then scannedPages pages that are only an image.
async function pdf(textPages,scannedPages){
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica)
  for(let i=0;i<textPages;i++)doc.addPage([595,842]).drawText('Protocol IZA-01 page '+(i+1)+': adults with non-small cell lung cancer, primary endpoint objective response rate.',{x:40,y:780,size:9,font})
  const c=createCanvas(400,400);c.getContext('2d').fillRect(50,50,300,20)
  const img=await doc.embedPng(await c.encode('png'))
  for(let i=0;i<scannedPages;i++)doc.addPage([595,842]).drawImage(img,{x:0,y:0,width:595,height:842})
  return Buffer.from(await doc.save()).toString('base64')
}

test('a scanned protocol is stored and said plainly; a few scanned pages are; a signature page is not; pasted text works',async()=>{
  const project=(await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'IZA-01',name:'IZA-01',countries:['IE']}},'ChatGPT')).project.id
  const saved=await run(owner,{op:'plan.save',project,requestId:randomUUID(),revision:0,input:{documents:[{id:'D01',name:'Protocol',part:'I',country:'EU',language:'en',code:'D1_protocol',supplied:true}],steps:[{type:'draft'},{type:'checklist'}]}},'ChatGPT')
  assert.ok(saved.project)
  const call=(name,args)=>invoke(name,args,r=>run(owner,r,'ChatGPT'))
  const record=async(name,content_base64)=>JSON.parse((await call('save_ctis',{action:'record_resource',request_id:randomUUID(),project,category:'source',name,type:'Protocol',version:'2.0',attach_to_project:true,
    file_base64:content_base64,file_name:name+'.pdf'})).content[0].text)

  // Fully scanned: nothing to search; the assistant is told to say so and what to ask for.
  const scan=await record('Protocol scan',await pdf(0,4))
  assert.equal(scan.stored,true);assert.equal(scan.text,'no_text');assert.equal(scan.passages,0)
  assert.match(scan.note,/no machine-readable text/);assert.match(scan.note,/does not read scans/)
  assert.match(scan.note,/text-based PDF/);assert.match(scan.note,/Word \(\.docx\)/);assert.match(scan.note,/paste the synopsis/)
  assert.match(scan.next_hint,/^Tell the user now, in plain words: "Protocol scan.pdf" has no machine-readable text/)
  assert.doesNotMatch(scan.next_hint,/can search and quote it/)
  // Two ways on: a readable file for the best accuracy, or the assistant reads the scan in the chat (never the app).
  assert.match(scan.note,/For the best accuracy/);assert.match(scan.note,/the assistant can read the scan in the chat and record the main study information as text, for the user to check/)

  // Partly scanned (4 of 10 pages): what is readable is searchable, the rest is said.
  const part=await record('Protocol part-scan',await pdf(6,4))
  assert.equal(part.text,'partial');assert.match(part.note,/4 of 10 pages have no machine-readable text/);assert.match(part.note,/need, for the best accuracy ask the user/)
  // One scanned signature page in eleven: nothing to say.
  const signed=await record('Protocol signed',await pdf(10,1))
  assert.equal(signed.text,'searchable');assert.equal(signed.note,null);assert.match(signed.next_hint,/can search and quote it/)

  // Every later read says it too: search, reading one source, the step context and the Sources page.
  const found=await run(owner,{op:'source.search',project,input:{query:'objective response'}})
  assert.ok(found.passages.length)
  assert.deepEqual(found.not_machine_readable.map(x=>[x.name,x.text]).sort(),[['Protocol part-scan','partial'],['Protocol scan','no_text']])
  const one=await run(owner,{op:'source.read',project,input:{resource:scan.resource,from:1,count:5}})
  assert.equal(one.total,0);assert.equal(one.text,'no_text');assert.match(one.note,/Word/)
  const ctx=await run(owner,{op:'step.context',project,input:{deliverable:'D01-DR'}})
  const src=Object.fromEntries(ctx.sources.map(x=>[x.name,x]))
  assert.equal(src['Protocol scan'].searchable,false);assert.equal(src['Protocol scan'].text,'no_text')
  assert.equal(src['Protocol part-scan'].searchable,true);assert.equal(src['Protocol part-scan'].text,'partial')
  assert.equal(src['Protocol signed'].note,undefined)
  const listed=Object.fromEntries((await run(owner,{op:'resource.list',input:{category:'source'}})).resources.map(r=>[r.name,r]))
  assert.equal(listed['Protocol scan'].text.text,'no_text');assert.equal(listed['Protocol signed'].text,undefined)

  // Supplying the scan as the protocol: stored, its version says why it cannot be checked, the result says what to ask.
  const sup=JSON.parse((await call('save_ctis',{action:'supply_document',request_id:randomUUID(),project,document:'D01',resource:scan.resource})).content[0].text)
  assert.equal(sup.text,'no_text');assert.match(sup.next_hint,/^Tell the user now, in plain words: .*Word/)
  const v=await run(owner,{op:'deliverable.read',project,input:{deliverable:'D01-DR'}})
  assert.match(JSON.stringify(v.version.content),/no machine-readable text/)

  // Held outside: no file, so nothing to say about its text.
  const outside=await run(owner,{op:'plan.save',project,requestId:randomUUID(),revision:(await run(owner,{op:'project.read',project,input:{}})).project.revision,input:{documents:[{id:'D01',name:'Protocol',part:'I',country:'EU',language:'en',code:'D1_protocol',supplied:true},{id:'D02',name:'IB',part:'I',country:'EU',language:'en',code:'E1_IB',supplied:true}],steps:[{type:'draft'},{type:'checklist'}]}},'ChatGPT')
  assert.ok(outside.project)
  await run(owner,{op:'document.supply',project,requestId:randomUUID(),input:{document:'D02',held_outside:true,sponsor_version:'7.0'}},'ChatGPT')
  const held=await run(owner,{op:'deliverable.read',project,input:{deliverable:'D02-DR'}})
  assert.doesNotMatch(JSON.stringify(held.version.content),/machine-readable/)
  // The user pastes the synopsis instead: recorded as text, searchable at once, nothing to say.
  const pasted=JSON.parse((await call('save_ctis',{action:'record_resource',request_id:randomUUID(),project,category:'source',name:'Protocol synopsis (pasted)',type:'Protocol',version:'2.0',attach_to_project:true,
    origin:'pasted',text:'# Synopsis\nStudy population: adults with advanced NSCLC, ECOG 0 to 1.\n# Endpoints\nPrimary: objective response rate by RECIST 1.1 at week 24.'})).content[0].text)
  assert.equal(pasted.stored,true);assert.equal(pasted.text,'searchable');assert.equal(pasted.note,null)
  const recist=await run(owner,{op:'source.search',project,input:{query:'RECIST'}})
  assert.equal(recist.passages[0].name,'Protocol synopsis (pasted)');assert.deepEqual(recist.passages[0].locator,{section:'Endpoints'})
})

test('Claude and ChatGPT are told they may read a scan in the chat, after offering a readable file',async()=>{
  const {instructions}=await import('../mcp/tools.mjs')
  const texts={shared:instructions,chatgpt:await readFile(new URL('../mcp/http.mjs',import.meta.url),'utf8'),
    chatgptSkill:await readFile(new URL('../plugins/chatgpt/skills/ctis/SKILL.md',import.meta.url),'utf8'),
    claudeSkill:await readFile(new URL('../plugins/claude/skills/ctis/SKILL.md',import.meta.url),'utf8')}
  for(const [where,t] of Object.entries(texts)){
    assert.match(t,/offer to read the scan in the chat \(your own OCR\)/,where)
    assert.match(t,/Let the user choose: a readable file or pasted text is the most accurate/,where)
    assert.match(t,/\(read from scan\)/,where);assert.match(t,/TrialAgents CTIS itself does not read scans/,where)
  }
})
