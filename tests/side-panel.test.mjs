// December 2026 testing round: a status is a label (clicking it opens nothing; the file name opens the document), an
// approved version's main action is Download, and the side panels share one text scale whose tabs never wrap.
import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {startDev} from '../scripts/dev.mjs'

let dev,browser,page,errors=[]
before(async()=>{
  dev=await startDev({port:4651,quiet:true})
  browser=await chromium.launch()
  // About the width of the panel next to the chat.
  page=await browser.newPage({viewport:{width:1000,height:820}})
  page.on('pageerror',e=>errors.push(e.message))
})
after(async()=>{await browser?.close();await dev?.close()})

test('a status opens nothing; the file name opens the document; once approved, Download is the main button',{timeout:90000},async()=>{
  const alex=dev.people.alex
  const created=await dev.run(alex,{op:'project.create',requestId:randomUUID(),input:{code:'SP-1',name:'Side panel study',countries:['IE']}},'Claude')
  const project=created.project.id
  await dev.run(alex,{op:'plan.save',project,revision:created.project.revision,requestId:randomUUID(),input:{steps:[{type:'draft'},{type:'style'}],
    documents:[{id:'D01',name:'Cover letter',part:'II',country:'IE',language:'en',code:'K1_cover-letter'}]}},'Claude')
  const w=(op,input,source='Claude')=>dev.run(alex,{op,project,input,requestId:randomUUID()},source)
  await w('version.save',{deliverable:'D01-DR',base:0,content:{title:'',sections:[{id:'S01',heading:'Study',blocks:[{type:'paragraph',text:'The study enrols 120 adults.'}]}]}})
  await w('version.save',{deliverable:'D01-ST',base:0})
  await w('approval.create',{deliverable:'D01-ST',n:1},'web')

  await page.goto(dev.url+'/?project='+project)
  const row=page.locator('#matrix tr:has-text("Cover letter")');await row.waitFor()
  // A step's status is a label: clicking it opens nothing.
  await row.locator('.stepcell .state').first().click()
  await page.waitForTimeout(400)
  assert.equal(await page.locator('#overlay[open]').count(),0,'a step status opens nothing')
  // Changed by design (December 2026, second round): a cell holding a document is clickable as a whole, its status
  // included, and hovering it underlines the document's name.
  assert.equal(await row.locator('.finalcol').evaluate(e=>getComputedStyle(e).cursor),'pointer')
  await row.locator('.finalcol').hover()
  assert.match(await row.locator('.finalcol .fnopen .fnametxt').evaluate(e=>getComputedStyle(e).textDecorationLine),/underline/)
  // The approved version opens; Download is the main action at the bottom, Revise secondary.
  await row.locator('.finalcol .finalstate').click()
  await page.waitForSelector('#overlay .readerBottom')
  assert.match(await page.locator('.readerBottom .primary').innerText(),/Download/)
  assert.equal(await page.locator('.readerBottom [data-revise].primary').count(),0,'Revise is secondary')
  assert.equal(await page.locator('.readerToolbar a[href*="download"],.readerToolbar [data-history-panel],.readerToolbar [data-compare]').count(),0,'Download moves to the bottom; no History or Changes since')

  // The side panel: one text scale (14px body, 12.5px small), tabs on one line each.
  const tabs=page.locator('#review-sidebar .sidetabs [data-side-tab]')
  for(const h of await tabs.evaluateAll(b=>b.map(x=>x.getBoundingClientRect().height)))assert.ok(h<36,'a tab label never wraps ('+h+'px)')
  assert.equal(await page.locator('#review-sidebar').evaluate(e=>getComputedStyle(e).fontSize),'14px')
  assert.equal(await tabs.first().evaluate(e=>getComputedStyle(e).fontSize),'13.5px')
  await page.click('[data-doc-sources]');await page.waitForSelector('#drawer .drawerh')
  assert.equal(await page.locator('#drawer .line>h2').evaluate(e=>getComputedStyle(e).fontSize),'17px')
  assert.equal(await page.locator('#drawer .reslist li').first().evaluate(e=>getComputedStyle(e).fontSize),'14px')
  assert.deepEqual(errors,[])
})
