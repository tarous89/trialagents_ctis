// December 2026, second testing round: a document is Outdated only by a document it used (its reference, or a fact sheet
// its Checklist says it used); the document's sidebar keeps its tabs and filters in place; the Source QC tab shows the
// facts without the source counts or the preview note; an approved document downloads at once.
import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {startDev} from '../scripts/dev.mjs'

let dev,browser,page,errors=[]
before(async()=>{
  dev=await startDev({port:4655,quiet:true})
  browser=await chromium.launch()
  page=await browser.newPage({viewport:{width:1300,height:700},acceptDownloads:true})
  page.on('pageerror',e=>errors.push(e.message))
})
after(async()=>{await browser?.close();await dev?.close()})
const content=(text,n=1)=>({title:'',sections:Array.from({length:n},(_,i)=>({id:'S'+String(i+1).padStart(2,'0'),heading:'Section '+(i+1),blocks:[{type:'paragraph',text:text+' '+(i+1)+'.'}]}))})
const facts={names:[],dates:[],visit_schedule:[],contacts:[],compensation:[],insurance:[]}

async function project(code,documents,steps){
  const alex=dev.people.alex
  const created=await dev.run(alex,{op:'project.create',requestId:randomUUID(),input:{code,name:code+' study',countries:['IE']}},'Claude')
  const id=created.project.id
  await dev.run(alex,{op:'plan.save',project:id,revision:created.project.revision,requestId:randomUUID(),input:{steps,documents}},'Claude')
  const w=(op,input,source='Claude')=>dev.run(alex,{op,project:id,input,requestId:randomUUID()},source)
  return {id,w,read:()=>dev.run(alex,{op:'project.read',project:id,input:{}},'web')}
}

test('Outdated: only by a fact sheet the Checklist used, or the reference it was adapted from',async()=>{
  const {w,read}=await project('OU-1',[
    {id:'D01',name:'Protocol synopsis',part:'I',country:'EU',language:'en',code:'D1_protocol-synopsis'},
    {id:'D02',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'},
    {id:'D03',name:'Participant information',part:'II',country:'IE',language:'en',code:'L1_SIS-ICF'}],
    [{type:'draft'},{type:'checklist'},{type:'qc'},{type:'style'}])
  const runAll=async(doc,base,compared)=>{
    await w('version.save',{deliverable:doc+'-DR',base,...(base?{changes:{sections:[{id:'S01',heading:'Section 1',blocks:[{type:'paragraph',text:'Changed.'}]}]}}:{content:content(doc)})})
    for(const s of ['CL','QC','ST'])await w('version.save',{deliverable:doc+'-'+s,base,...(s==='QC'?{facts}:{}),...(s==='CL'&&compared?{compared}:{})})
  }
  await runAll('D01',0)
  // The cover letter was offered the synopsis's fact sheet but did not use it; the information sheet used it.
  await runAll('D02',0)
  await runAll('D03',0,['D01'])
  // The synopsis gets a new version.
  await w('approval.create',{deliverable:'D01-ST',n:1},'web')
  await w('revision.request',{deliverable:'D01-ST',n:1},'web')
  await runAll('D01',1)
  const plan=await read(),row=id=>plan.documents.find(d=>d.id===id)
  assert.equal(row('D02').final.outdated,undefined,'not outdated by a fact sheet it did not use')
  assert.deepEqual(row('D03').final.outdated?.map(o=>[o.document,o.compared,o.now]),[['D01',1,2]])
})

test('the sidebar keeps its tabs and filters in place; Source QC shows only the facts; approving downloads the file',{timeout:120000},async()=>{
  const {id,w}=await project('SB-1',[{id:'D01',name:'Cover letter',part:'II',country:'IE',language:'en',code:'K1_cover-letter'}],[{type:'draft'},{type:'qc'},{type:'style'}])
  const findings=Array.from({length:12},(_,i)=>({category:'missing',text:'Please give detail number '+(i+1)+' for this section of the letter.',severity:'flagged',section:'S01'}))
  await w('version.save',{deliverable:'D01-DR',base:0,content:content('The study enrols adults',6),findings})
  await w('version.save',{deliverable:'D01-QC',base:0,claims:[{section:'S01',text:'The study enrols adults 1.',kind:'standard'}],facts})
  await w('version.save',{deliverable:'D01-ST',base:0})
  await page.goto(dev.url+'/?project='+id+'&deliverable=D01-ST')
  await page.waitForSelector('#review-sidebar .sidehead [data-comment-filter]')
  const sidebar=page.locator('#review-sidebar'),head=page.locator('#review-sidebar .sidehead')
  const top=async()=>(await head.boundingBox()).y
  const before=await top()
  await sidebar.evaluate(e=>e.scrollTop=e.scrollHeight)
  await page.waitForTimeout(150)
  assert.ok(await sidebar.evaluate(e=>e.scrollTop>100),'the list scrolls')
  assert.ok(Math.abs(await top()-before)<2,'the tabs and filters stay in place')
  assert.ok(await head.locator('[data-side-tab="comments"]').isVisible()&&await head.locator('[data-comment-filter="open"]').isVisible())
  // Source QC: the facts and their filters, with no source counts and no preview note.
  await page.click('[data-side-tab="qc"]');await page.waitForSelector('#review-sidebar .factlist')
  assert.equal(await page.locator('#review-sidebar .previewnote').count(),0)
  assert.doesNotMatch(await sidebar.innerText(),/\d+ facts?\b|text preview of this version|Back to the Word file/)
  assert.equal(await head.locator('[data-fact-filter="all"]').count(),1,'the fact filters are in the fixed part')
  await page.click('[data-side-tab="comments"]')
  // Approving the final version downloads it.
  const download=page.waitForEvent('download')
  await page.click('.readerBottom [data-approve]')
  if(await page.locator('[data-approve-confirm]').count())await page.click('[data-approve-confirm]')
  const file=await download
  assert.match(file.suggestedFilename(),/^K1_cover-letter.*\.docx$/);assert.doesNotMatch(file.suggestedFilename(),/DRAFT/i)
  assert.deepEqual(errors,[])
})
