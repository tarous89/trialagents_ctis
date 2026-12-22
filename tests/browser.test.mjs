// The browser app in Chromium against the dev server (real API, store and catalog, fictional example data).
import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import {chromium} from 'playwright-core'
import {startDev} from '../scripts/dev.mjs'

let dev,browser,page,errors=[]
before(async()=>{
  dev=await startDev({port:4612,quiet:true})
  browser=await chromium.launch()
  page=await browser.newPage({viewport:{width:1360,height:900}})
  page.on('pageerror',e=>errors.push(e.message))
})
after(async()=>{await browser?.close();await dev?.close()})
const open=async(path='/')=>{await page.goto(dev.url+path);await page.waitForSelector('#page h1')}
const text=sel=>page.locator(sel).innerText()

test('Projects: own and shared projects; new projects start in an assistant',async()=>{
  await open()
  assert.match(await text('#page'),/CTIS initial application EX-101/)
  assert.match(await text('#page'),/Shared with you[\s\S]*BX-212[\s\S]*Maria Keller[\s\S]*Can comment/)
  await page.click('[data-new-project]')
  assert.match(await text('#overlay'),/Start a project in your assistant/)
  assert.equal(await page.locator('#overlay a.btn').count(),2)
  const listing='https://chatgpt.com/plugins/plugin_asdk_app_6b1882e00ca48191a6ce0adde48d9b89'
  for(const selector of ['#overlay a.btn','#assistant-actions a']){
    assert.equal(await page.locator(selector).filter({hasText:'ChatGPT'}).getAttribute('href'),listing)
    assert.equal(await page.locator(selector).filter({hasText:'Claude'}).getAttribute('href'),'https://ctis.trialagents.com/connectors#claude')
  }
  await page.keyboard.press('Escape')
  assert.match(await page.locator('#assistant-actions').innerText(),/Open in Claude[\s\S]*Open in ChatGPT/)
})

test('Plan: Part I and each country, statuses, final column, filters',async()=>{
  await open('/?project='+dev.ids.ex101)
  const body=await text('#matrix')
  assert.match(body,/Part I[\s\S]*Protocol synopsis[\s\S]*Approved v1/)
  // Changed by design (BOARD-1, BOARD-2): step cells show Not started, Running or Done vN; the live run is on a progress
  // line above the board; nothing shows Waiting or Action required.
  assert.match(body,/Part II · Germany[\s\S]*Running/)
  assert.doesNotMatch(body,/Waiting|Action required/)
  assert.match(await text('.progressline'),/^Running: #\d+ .+ — .+ \(step \d of \d\)/)
  assert.match(body,/Part II · Spain/)
  // Supplied Part I documents and the Redacted documents column. Changed by design (December 2026 style): a sponsor
  // document's steps say Not applicable, with a tooltip; its final column shows the sponsor's file by name, or Not available.
  // Changed by design (December 2026, round 10): the label is Must be supplied, and the tooltip says it can't be generated.
  assert.match(body,/Protocol[\s\S]*Must be supplied[\s\S]*Approved v1[\s\S]*EX-101 protocol v3\.0\.pdf[\s\S]*Redacted v1/)
  assert.doesNotMatch(body,/Provided by sponsor|To be supplied/)
  assert.match(await page.locator('#matrix tr:has-text("Protocol") [data-sponsor-cell] >> nth=0').getAttribute('data-tip'),/can’t be generated and must be supplied by the sponsor or a third party\. Upload it under Sources or give it to Claude or ChatGPT\./)
  // BOARD-5: a supplied document has one merged cell over the steps.
  assert.match(body,/Held outside/);assert.doesNotMatch(body,/Awaiting file/);assert.match(body,/Not available/)
  assert.match(await page.locator('#matrix tr:has-text("IMPD") .finalcol .tipcell').getAttribute('data-tip'),/has not supplied this document yet/)
  assert.equal(await page.locator('#matrix tr:has-text("IMPD") td.merged').getAttribute('colspan'),'4')
assert.match(body,/Redaction of the final document needed/)
  assert.match(await text('#matrix thead'),/Submission notes/i)
  assert.ok(await page.locator('[data-redact]').count()>=1,'approved synopsis offers Redact')
  await page.selectOption('[data-filter="country"]','ES')
  await page.waitForFunction(()=>document.querySelectorAll('#matrix .docline').length===1)
  assert.match(await text('#matrix'),/Spain/)
  await page.click('[data-clear-filters]')
  await page.waitForFunction(()=>document.querySelectorAll('#matrix .docline').length===7)
})

// Changed by design (BOARD-3, VER-2, RUN-2, VER-1): a row opens the document's latest version, checkpoints open from
// History, Ignore and continue is gone, and Revise asks for a new run on the final version.
test('Deliverable: threads, comment, resolve; checkpoints from History; Revise and continue records the request on the final version',async()=>{
  await open('/?project='+dev.ids.ex101+'&deliverable=D04-QC')
  await page.waitForSelector('#review-sidebar .threadcard')
  assert.equal(await page.locator('.threadcard').count(),3)
  // A checkpoint of a run in progress: read-only, nothing to revise or approve yet.
  assert.equal(await page.locator('[data-revise],[data-approve],[data-continue]').count(),0)
  assert.match(await text('.readerBottom'),/Checkpoint v1·source-qc · read-only/)
  await page.click('[data-new-thread]');await page.fill('#thread-text','Check the reimbursement wording against the manual.')
  await page.click('#threadform button.primary')
  await page.waitForFunction(()=>document.querySelectorAll('.threadcard').length===4)
  // REV-3 (§12): thread keys carry the deliverable, because the final step lists the comments of every step.
  await page.click('[data-thread="D04-QC#4"] [data-resolve="D04-QC#4"]')
  await page.waitForFunction(()=>document.querySelectorAll('.threadcard').length===3)
  // Source QC: one Review list; verified facts are a count with a filter; each fact is underlined and shows its source.
  assert.deepEqual(await page.locator('.fact').evaluateAll(f=>[...new Set(f.map(x=>x.dataset.claim))]),['1','0'],'Source QC underlines each fact, across bold text too')
  assert.equal(await page.locator('[data-panel]').count(),0,'no tabs: one Review panel')
  await page.click('[data-review-filter="facts"]')
  assert.match(await text('#review-sidebar .stepsummary'),/2 facts.*1 from EX-101 study protocol.*1 standard wording/s)
  await page.hover('.fact.k-source');await page.waitForSelector('#facttip:not([hidden])')
  assert.match(await text('#facttip'),/From a source.*Schedule of activities.*The follow-up visit takes place at week 12/s)
  await page.click('.fact.k-source');await page.waitForSelector('#review-sidebar .factcard')
  assert.match(await text('#review-sidebar .factcard'),/Woche 12.*EX-101 study protocol · v3\.0 · Schedule of activities.*The follow-up visit takes place at week 12/s)
  await page.click('[data-review-filter="all"]');await page.waitForSelector('#review-sidebar .threadcard')
  // Changed by design (December 2026): the view has a version list only, no History or Changes since buttons.
  // A checkpoint still opens by its link: the Draft shows no sources.
  assert.equal(await page.locator('[data-history-panel],[data-compare]').count(),0,'no History, no Changes since')
  await page.goto(dev.url+'/?project='+dev.ids.ex101+'&deliverable=D04-DR');await page.waitForFunction(()=>/D04-DR/.test(document.querySelector('#overlay .titlecode')?.textContent))
  await page.waitForSelector('#review-sidebar h3')
  assert.equal(await page.locator('.fact, [data-review-filter="facts"], .claimtag').count(),0)
  await page.click('[data-close-reader]');await page.waitForFunction(()=>!location.search.includes('deliverable'))
  // BOARD-3: a step cell is only a status; the row opens the latest version (the synopsis: its final Source QC).
  assert.equal(await page.locator('#matrix [data-step-cell] button, #matrix button[data-cell^="D01-DR"]').count(),0)
  await page.click('#matrix tr[data-row="D01-QC"] td.numcell');await page.waitForSelector('#review-sidebar h3')
  assert.match(await text('.readertitle'),/Source QC · English · v1/)
  // A Checklist checkpoint lists every item with its label: Input required first, Not applicable under a quiet Other.
  await page.goto(dev.url+'/?project='+dev.ids.ex101+'&deliverable=D01-CL');await page.waitForSelector('#review-sidebar .reviewfilters')
  assert.match(await text('#review-sidebar .reviewfilters'),/Input required\s*1.*Passed\s*3.*Other\s*1/s)
  // The checklist item and the finding raised with it (key check-C02) are one thread.
  assert.match(await text('#review-sidebar .threadcard:has-text("primary endpoint")'),/Critical.*C02.*primary endpoint/s)
  assert.equal(await page.locator('[data-check-item="C02"]').count(),0)
  const status=await text('.readertitle')
  await page.click('[data-review-filter="passed"]');assert.equal(await page.locator('.reviewitem').count(),3)
  // Replying to a passed item opens its thread, flagged: the step's status does not change.
  // The reply box opens from the item's Reply button (scope 0.1.22 §4).
  const passed=page.locator('.reviewitem.r-passed >> nth=0'),id=await passed.getAttribute('data-check-item')
  assert.equal(await passed.locator('textarea').count(),0,'no reply box until Reply is pressed')
  await passed.locator('[data-reply]').click()
  await passed.locator('textarea').fill('Please keep this wording in the next version.');await passed.locator('textarea').press('Enter')
  await page.click('[data-review-filter="flagged"]');await page.waitForSelector('#review-sidebar .threadcard:has-text("keep this wording")')
  assert.match(await text('#review-sidebar .threadcard:has-text("keep this wording")'),new RegExp('Minor.*'+id.replace('.','\\.'),'s'))
  assert.equal(await text('.readertitle'),status)
  await page.click('[data-close-reader]');await page.waitForFunction(()=>!location.search.includes('deliverable'))
  // Revise and continue on the approved final version: in the browser the request is kept on the server and the next
  // run in Claude or ChatGPT picks it up first; it is a new run (v2) from the first step.
  await page.click('#matrix tr[data-row="D01-QC"] td.numcell');await page.waitForSelector('[data-revise]')
  assert.match(await page.locator('[data-revise]').getAttribute('title'),/Ask Claude or ChatGPT for version 2 .*then continue the plan/)
  assert.ok(!(await page.locator('[data-approve]').count()),'already approved')
  await page.click('[data-revise]')
  await page.waitForFunction(()=>!location.search.includes('deliverable')&&!document.querySelector('#review-sidebar'))
  await page.waitForSelector('#matrix tr[data-row="D01-QC"]:has-text("Revision requested")')
  assert.match(await text('#matrix tr[data-row="D01-QC"] .finalcol'),/Revision requested[\s\S]*Revision of v1 requested/)
})

test('Edit steps adds a column; Download all holds the approved final document',async()=>{
  await open('/?project='+dev.ids.ex101)
  const res=await page.request.get(dev.url+'/api/ctis/export?project='+dev.ids.ex101)
  assert.equal(res.status(),200)
  const zip=await JSZip.loadAsync(await res.body())
  assert.ok(zip.file('manifest.json'));assert.ok(Object.keys(zip.files).some(n=>n.startsWith('D1_protocol-synopsis_EU_en_v1')))
  assert.ok(zip.file('D1_protocol_EU_en_v1.pdf')&&zip.file('D1_protocol_EU_en_redacted_v1.pdf'),'the final and the redacted protocol')
  // Changed by design (December 2026): adding a step asks who does it (no default); a step done by a person goes at the end.
  await page.click('[data-edit-steps]');await page.selectOption('#addstep','team');await page.click('[data-step-add]')
  assert.equal(await page.locator('#steplist .stepline').count(),4,'a step is not added before Done by is chosen')
  await page.check('#addwho-assistant');await page.click('[data-step-add]');await page.click('[data-steps-save]')
  await page.waitForFunction(()=>/team review/i.test(document.querySelector('#matrix thead').innerText))
  const heads=await page.locator('#matrix thead th').allInnerTexts()
  assert.deepEqual(heads.slice(0,3).map(h=>h.trim().toLowerCase()),['#','document','language'],'the number column comes first')
  assert.deepEqual(heads.slice(3,8).map(h=>h.trim().toLowerCase()),['draft','checklist','source qc','team review','style'],'a new step goes before Style')
  assert.match(await page.locator('#matrix .docline .numcell >> nth=0').innerText(),/^#\d+$/,'documents are numbered #1, #2, …')
  // Changed by design (BOARD-5): no step runs on the supplied protocol, so its approval and redaction stay.
  const protocol=await page.locator('#matrix .docline >> nth=0').innerText()
  // Changed by design (December 2026, round 10): Must be supplied replaces Not applicable.
  assert.match(protocol,/Must be supplied[\s\S]*Approved v1[\s\S]*Redacted v1/);assert.doesNotMatch(protocol,/Waiting/)
  // The synopsis now has a step its finished run did not reach: the run is unfinished and shows Paused (RUN-7). Changed by
  // design (December 2026 style): no Continue button and no banner; the yellow Paused tag says where it stopped and to
  // ask the assistant to resume.
  const synopsis=page.locator('#matrix tr:has-text("Protocol synopsis")')
  assert.match(await synopsis.locator('.finalcol').innerText(),/Paused/)
  assert.equal(await page.locator('[data-continue-run]').count(),0)
  assert.equal(await page.locator('.progressline[data-progress="paused"],.progressline[data-progress="failed"]').count(),0,'no banner for a paused run')
  assert.match(await synopsis.locator('.finalstate.paused').getAttribute('data-tip'),/^Stopped at .+\. Ask Claude or ChatGPT to resume: it picks the run up there\.$/)
  assert.equal(await synopsis.locator('.finalstate.paused').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 241, 191)','Paused is yellow')
})

test('Sources: upload a file and correct details',async()=>{
  await open('/?tab=sources')
  await page.click('button.link:has-text("EX-101 study protocol")')
  await page.setInputFiles('[data-upload]',{name:'protocol.txt',mimeType:'text/plain',buffer:Buffer.from('# Eligibility\nAdults aged 18 years or older.\n# Visits\nFollow-up at week 12.')})
  await page.waitForSelector('#page a.filelink:has-text("protocol.txt")')
  await page.click('[data-res] >> nth=0')
  await page.fill('#resourceform input[name=version]','3.1');await page.click('#resourceform button.primary')
  await page.waitForSelector('#page small.sub:has-text("v3.1")')
})

test('Sharing: a commenter sees only the shared document and cannot run steps',async()=>{
  await open('/?as=sofia')
  assert.match(await text('#page'),/Shared with you[\s\S]*EX-101/)
  await page.click('[data-project="'+dev.ids.ex101+'"]');await page.waitForSelector('#matrix')
  assert.equal(await page.locator('#matrix .docline').count(),1)
  assert.equal(await page.locator('[data-edit-steps]').count(),0)
  await page.click('[data-cell="D04-QC"]');await page.waitForSelector('.threadcard')
  assert.equal(await page.locator('[data-continue-run],[data-revise]').count(),0);assert.equal(await page.locator('[data-invite]').count(),0)
  await page.click('[data-close-reader]')
  await page.goto(dev.url+'/?as=alex');await page.waitForSelector('#page h1')
})

test('Settings: Logs show who did what and through which client; duplicate starts without deliverables',async()=>{
  await open('/?tab=settings&section=Logs')
  const logs=await text('table.logs')
  assert.match(logs,/Sofia Ruiz\s+Browser\s+Commented/);assert.match(logs,/Alex Morgan\s+Claude\s+Saved a version/)
  await open('/')
  await page.click('[data-duplicate-project="'+dev.ids.ex101+'"]');await page.fill('#duplicateform input[name=code]','EX-101-SM1');await page.click('#duplicateform button.primary')
  await page.waitForSelector('#matrix')
  assert.match(await text('#planpage h1'),/substantial modification/)
  assert.equal(await page.locator('#matrix .state.done').count(),0)
})

test('Settings: Personal embeds the TrialAgents account page; Billing offers the Team plan; notification switches save',async()=>{
  await open('/?tab=settings&section=Personal')
  await page.frameLocator('#account-holder iframe').locator('text=Personal details').waitFor()
  assert.match(await page.frameLocator('#account-holder iframe').locator('.ctis-account').innerText(),/alex\.morgan@example\.com/)
  await page.click('[data-settings-section="Billing"]')
  assert.match(await text('.settings-sections'),/Active[\s\S]*TrialAgents CTIS Team · Monthly subscription[\s\S]*€49 per month/,'Alex has the Team plan')
  await open('/?as=sofia');await page.click('[data-tab="settings"]');await page.click('[data-settings-section="Billing"]')
  assert.match(await text('.settings-sections'),/Review submissions as a team[\s\S]*€49/,'the free plan sees the offer')
  assert.ok(await page.locator('[data-upgrade]').isDisabled(),'no Stripe on the dev server');assert.match(await text('.settings-sections'),/not available on this server/)
  await page.goto(dev.url+'/?as=alex');await page.waitForSelector('#page h1');await page.click('[data-tab="settings"]')
  await page.click('[data-settings-section="Notifications"]');await page.waitForSelector('#prefsform')
  // Changed by design (COM-5): one switch, for mentions.
  assert.deepEqual(await page.locator('#prefsform input[type=checkbox]').evaluateAll(x=>x.map(i=>i.name)),['comment'])
  assert.match(await text('#prefsform'),/Mentions/)
  await page.uncheck('#prefsform input[name=comment]');await page.click('#prefsform button.primary')
  await page.waitForSelector('#prefsform output:has-text("Saved")')
  await page.click('[data-settings-section="Logs"]');await page.click('[data-settings-section="Notifications"]');await page.waitForSelector('#prefsform')
  assert.equal(await page.locator('#prefsform input[name=comment]').isChecked(),false)
})

test('Style step: a document made with the default layout shows the Word file\'s font and colours; other steps keep the workspace look',async()=>{
  const {randomUUID}=await import('node:crypto')
  const {documentStyle}=await import('../app/shared/document-style.mjs')
  const save=(deliverable,input)=>dev.run(dev.people.alex,{op:'version.save',project:dev.ids.ex101,requestId:randomUUID(),input:{deliverable,base:0,...input}},'Claude')
  const content=(await dev.run(dev.people.alex,{op:'deliverable.read',project:dev.ids.ex101,input:{deliverable:'D07-DR'}})).version.content
  // Run every step before Style that has not run (an earlier test adds a step column).
  const cells=(await dev.run(dev.people.alex,{op:'project.read',project:dev.ids.ex101,input:{}})).documents.find(d=>d.id==='D07').cells
  for(const c of cells.slice(0,cells.findIndex(c=>c.step==='ST')))if(c.status!=='not_applicable'&&!c.version)await save('D07-'+c.step,{content})
  await save('D07-ST',{content,fill:{title:content.title,subtitle:'Todos los participantes',footer:'Hoja - v1.0'}})
  const rgb=hex=>'rgb('+[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)).join(', ')+')'
  // Changed by design (VIEW-1): the Style version shows its Word file itself, rendered in the view, so the font and colours
  // are the file's; the Source QC step keeps the text preview in the workspace look.
  const look=text=>page.evaluate(text=>{const w=document.createTreeWalker(document.querySelector('#overlay [data-docx] .docxrender'),NodeFilter.SHOW_TEXT)
    for(let n=w.nextNode();n;n=w.nextNode())if(n.data.startsWith(text)&&!n.parentElement.closest('style')){const el=n.parentElement,cs=getComputedStyle(el),p=getComputedStyle(el.closest('p'))
      return {font:cs.fontFamily,color:cs.color,fill:p.backgroundColor}}
    return null},text)
  await open('/?project='+dev.ids.ex101+'&deliverable=D07-ST');await page.waitForSelector('#overlay [data-docx] .docxrender section.docx')
  const title=await look(content.title),band=await look(content.sections[0].heading),sub=await look('Todos los participantes')
  assert.match(title.font,/^Arial/);assert.equal(title.color,rgb(documentStyle.title.color));assert.equal(title.fill,rgb(documentStyle.title.fill))
  assert.equal(band.fill,rgb(documentStyle.band.fill));assert.equal(sub.color,rgb(documentStyle.subtitle.color))
  await open('/?project='+dev.ids.ex101+'&deliverable=D07-QC');await page.waitForSelector('#overlay .paper h2')
  assert.equal(await page.locator('#overlay [data-docx]').count(),0,'the Source QC step keeps the text preview')
  assert.equal(await page.locator('#overlay .paper').evaluate(p=>p.classList.contains('docStyle')),false,'in the workspace look')
})

test('no page errors',()=>assert.deepEqual(errors,[]))
