// Release 3 acceptance in the browser (docs/scope-single-final-deliverable.md §12): the document view renders the stored
// Word file, and every section of it can be found by its id (VIEW-1, VER-4).
import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {startDev} from '../scripts/dev.mjs'

let dev,browser,page,errors=[]
before(async()=>{
  dev=await startDev({port:4641,quiet:true})
  browser=await chromium.launch()
  page=await browser.newPage({viewport:{width:1400,height:900}})
  page.on('pageerror',e=>errors.push(e.message))
})
after(async()=>{await browser?.close();await dev?.close()})
const alex=()=>dev.people.alex
const store=(op,input,source='web')=>dev.run(alex(),{op,project:dev.ids.ex101,input,...(/save|create|request|resolve|reply|approval/.test(op)?{requestId:randomUUID()}:{})},source)

test('VIEW-1, VER-4: the rendered view holds every section of the stored .docx in order, each found by its id',{timeout:60000},async()=>{
  // The Style step of #4 makes the Word file from the Source QC text.
  await store('version.save',{deliverable:'D04-ST',base:0},'Claude')
  const read=await store('deliverable.read',{deliverable:'D04-ST',file:true})
  assert.equal(read.version.file.mime,'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  const sections=read.version.content.sections
  await page.goto(dev.url+'/?project='+dev.ids.ex101+'&deliverable=D04-ST')
  await page.waitForSelector('#overlay [data-docx] .docxrender section.docx')
  const ids=await page.$$eval('#overlay [data-docx] span[id^="_ctis_"]',els=>els.map(e=>e.id))
  assert.deepEqual(ids,sections.map(s=>'_ctis_'+s.id),'one bookmark per section, in the order of the file')
  for(const s of sections)assert.ok(await page.evaluate(id=>!!document.getElementById(id),'_ctis_'+s.id),s.id+' resolves to an element')
  // The headings follow in the same order in the rendered text.
  const text=await page.locator('#overlay [data-docx]').innerText()
  let at=-1
  for(const s of sections.filter(x=>x.heading)){const i=text.indexOf(s.heading);assert.ok(i>at,s.heading+' in order');at=i}
  // VIEW-3: [[...]] is highlighted in the rendered file; VIEW-2: the page count says pages are approximate.
  assert.ok(await page.locator("#overlay [data-docx] .missingInfo").count()>=1)
  assert.match(await page.locator('[data-pagecount]').innerText(),/about \d+ pages?/)
  assert.match(await page.locator('[data-pagecount]').getAttribute('data-tip'),/approximate/)
  // A comment anchored to a section shows its number at that section in the rendered file.
  const thread=read.threads.find(t=>t.status==='open'&&t.anchor?.section)
  assert.ok(thread,'the comments of every step of the version are listed');assert.equal(thread.deliverable,'D04-QC')
  assert.equal(await page.locator('#overlay [data-docx] .docxmarkers [data-focus-thread="'+thread.deliverable+'#'+thread.number+'"]').count(),1)
  assert.deepEqual(errors,[])
})

// A document made for this test: Draft, Checklist, Source QC, Style; one placeholder, assistant comments with what they
// assumed, a checklist item that needs input, facts from a source.
async function makeDocument(){
  const para=text=>[{type:'paragraph',text}]
  const content={title:'',sections:[
    {id:'S01',heading:'Study',blocks:para('The study enrols 120 adults aged 18 to 65 at three sites.')},
    {id:'S02',heading:'Contact',blocks:para('Contact [[Site contact]] at the coordinating site.')},
    {id:'S03',heading:'Sites',blocks:para('Dublin, Cork and Galway.')}]}
  const created=await dev.run(alex(),{op:'project.create',requestId:randomUUID(),input:{code:'R3-UI',name:'Release 3 view',countries:['IE']}},'Claude')
  const project=created.project.id
  await dev.run(alex(),{op:'plan.save',project,revision:created.project.revision,requestId:randomUUID(),input:{steps:[{type:'draft'},{type:'checklist'},{type:'qc'},{type:'style'}],
    documents:[{id:'D01',name:'Cover letter',part:'II',country:'IE',language:'en',code:'K1_cover-letter'}]}},'Claude')
  const w=(op,input,source='Claude')=>dev.run(alex(),{op,project,input,requestId:randomUUID()},source)
  await w('version.save',{deliverable:'D01-DR',base:0,content,findings:[
    {category:'decision',section:'S02',text:'Which site contact goes on the letter?',key:'site-contact',assumed:'The coordinating site’s study nurse'},
    {category:'decision',severity:'flagged',section:'S03',text:'Add the site addresses later.',key:'addresses'}]})
  await w('version.save',{deliverable:'D01-CL',base:0,checks:[{id:'P01',result:'passed'},{id:'P02',result:'finding',section:'S01',note:'The age range is not in the protocol synopsis.'}],
    findings:[{category:'missing',section:'S01',text:'Confirm the age range.',key:'check-P02'}]})
  await w('version.save',{deliverable:'D01-QC',base:0,claims:[{section:'S01',text:'120 adults',kind:'source',source:{name:'Protocol',version:'1.0',locator:'Section 4',quote:'120 adults will be enrolled'}},
    {section:'S03',text:'Dublin, Cork and Galway',kind:'standard'}]})
  await w('version.save',{deliverable:'D01-ST',base:0})
  return {project,w}
}

test('VIEW-4, VIEW-5, VIEW-6, COM-1, COM-4, REV-1, REV-2: the final version: top bar, tabs, the approve confirmation, Revise until nothing is new',{timeout:90000},async()=>{
  const {project,w}=await makeDocument()
  const read=await dev.run(alex(),{op:'deliverable.read',project,input:{deliverable:'D01-ST'}},'web')
  const open=read.threads.filter(t=>t.status==='open'),blocking=open.filter(t=>t.severity!=='flagged').length
  await page.goto(dev.url+'/?project='+project+'&deliverable=D01-ST')
  await page.waitForSelector('#overlay [data-docx] .docxrender section.docx')
  // VIEW-4: Download, Approve and Revise in the top bar; nothing in the bottom line.
  for(const sel of ['a:has-text("Download")','[data-approve]','[data-revise]'])assert.equal(await page.locator('#overlay .readerToolbar '+sel).count(),1,sel)
  assert.equal(await page.locator('#overlay .readerBottom button').count(),0)
  assert.match(await page.locator('[data-revise]').innerText(),new RegExp('Revise and continue\\s*'+read.revise.unanswered+' unanswered'),'REV-2: the assistant comments without an answer')
  // VIEW-5: Comments, Checklist and Source QC; Comments lists every step's comments, with what the assistant assumed (COM-1).
  assert.deepEqual(await page.locator('#review-sidebar .sidetabs [data-side-tab]').evaluateAll(b=>b.map(x=>x.dataset.sideTab)),['comments','checklist','qc'])
  assert.equal(await page.locator('#review-sidebar .threadcard').count(),open.length)
  assert.ok(open.some(t=>t.deliverable==='D01-DR')&&open.some(t=>t.deliverable==='D01-CL'),'every step’s comments')
  assert.match(await page.locator('#review-sidebar .threadcard:has-text("site contact")').innerText(),/Assumed: The coordinating site’s study nurse/)
  await page.click('[data-comment-filter="blocking"]');assert.equal(await page.locator('#review-sidebar .threadcard').count(),blocking,'flagged ones are not blocking')
  await page.click('[data-comment-filter="open"]')
  // COM-4: the Checklist tab asks nothing: no reply or resolve there; an unmet item links to its comment.
  await page.click('[data-side-tab="checklist"]');await page.waitForSelector('.checklisttab')
  assert.equal(await page.locator('#review-sidebar [data-reply],#review-sidebar [data-resolve],#review-sidebar textarea').count(),0)
  assert.match(await page.locator('.checkrow[data-check-row="P02"]').innerText(),/Input required.*age range/s)
  await page.click('.checkrow[data-check-row="P02"] [data-focus-thread]')
  await page.waitForSelector('#review-sidebar .threadcard.selected:has-text("Confirm the age range")')
  assert.equal(await page.locator('[data-side-tab="comments"]').getAttribute('aria-selected'),'true')
  // VIEW-6, PERF-1: Source QC reads the facts when it opens and shows the text preview with the facts underlined.
  await page.click('[data-side-tab="qc"]');await page.waitForSelector('#review-sidebar .factlist')
  assert.equal(await page.locator('#overlay [data-docx]').count(),0,'the text preview')
  assert.deepEqual(await page.locator('#overlay .fact').evaluateAll(f=>[...new Set(f.map(x=>x.dataset.claim))]),['0','1'])
  assert.match(await page.locator('.factrow >> nth=0').innerText(),/120 adults.*Protocol · Section 4.*120 adults will be enrolled/s)
  await page.click('[data-side-tab="comments"]');await page.waitForSelector('#overlay [data-docx] .docxrender')
  // REV-1: Approve asks first, naming the blocking comments and the placeholder.
  await page.click('[data-approve]');await page.waitForSelector('[data-approve-dialog]')
  assert.match(await page.locator('[data-approve-dialog]').innerText(),new RegExp(read.approve.blocking+' blocking comments are still open.*1 placeholder','s'))
  await page.click('[data-approve-dialog] [data-back-reader]');await page.waitForSelector('#overlay [data-docx]')
  // REV-2: after a request is done, Revise is disabled until something new is added.
  await w('revision.request',{deliverable:'D01-ST',n:1},'web')
  await w('version.save',{deliverable:'D01-DR',base:1,changes:{sections:[{id:'S02',heading:'Contact',blocks:[{type:'paragraph',text:'Contact the study nurse at the coordinating site.'}]}]},
    addressed:[{deliverable:'D01-DR',thread:1,reply:'Named the study nurse.'}]})
  for(const s of ['CL','QC','ST'])await w('version.save',{deliverable:'D01-'+s,base:1})
  await page.goto(dev.url+'/?project='+project+'&deliverable=D01-ST')
  await page.waitForSelector('#overlay [data-docx] .docxrender')
  assert.ok(await page.locator('[data-revise]').isDisabled(),'nothing new since the request')
  assert.match(await page.locator('[data-revise]').getAttribute('title'),/Nothing new/)
  // VIEW-4: the version picker and Changes since v1 (REV-8).
  assert.deepEqual(await page.locator('[data-version-pick] option').allInnerTexts(),['v2 (latest)','v1'])
  await page.click('[data-compare]');await page.waitForSelector('.comparepanel')
  assert.match(await page.locator('.comparepanel').innerText(),/Changes since v1.*Changed\s*Contact.*2 sections unchanged/s)
  // A reply makes it new again.
  await page.locator('#review-sidebar .threadcard [data-reply]').first().click()
  await page.locator('[data-reply-form] textarea').first().fill('Use the study nurse.');await page.locator('[data-reply-form] textarea').first().press('Enter')
  await page.waitForFunction(()=>!document.querySelector('[data-revise]').disabled)
  // The picker opens v1, read-only for approval and revision.
  await page.selectOption('[data-version-pick]','1');await page.waitForFunction(()=>/v1/.test(document.querySelector('.readertitle').textContent))
  assert.equal(await page.locator('[data-approve],[data-revise]').count(),0)
  assert.deepEqual(errors,[])
})
