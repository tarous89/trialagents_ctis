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
