// December 2026: every step says who does it. A step done by a person is never run by the assistant: it is To do on the
// final version until a person marks it done in the workspace. A new person's step goes at the end. A custom step the
// assistant runs shows the sidebar it chose (checklist from labelled checks, Source QC facts, or comments). The document
// has a Versions panel with each version's date and approval, from which an earlier one is restored.
import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {startDev} from '../scripts/dev.mjs'

let dev,browser,page,errors=[]
before(async()=>{
  dev=await startDev({port:4653,quiet:true})
  browser=await chromium.launch()
  page=await browser.newPage({viewport:{width:1400,height:900}})
  page.on('pageerror',e=>errors.push(e.message))
})
after(async()=>{await browser?.close();await dev?.close()})
const err=(status,re)=>e=>{assert.equal(e.status,status,e.message);if(re)assert.match(e.message,re);return true}
const sec=t=>({title:'',sections:[{id:'S01',heading:'Study',blocks:[{type:'paragraph',text:t}]}]})

test('a step done by a person: at the end, never run, To do on the final version, marked done by a person',{timeout:120000},async()=>{
  const alex=dev.people.alex
  const created=await dev.run(alex,{op:'project.create',requestId:randomUUID(),input:{code:'PS-1',name:'Person steps',countries:['IE']}},'Claude')
  const project=created.project.id
  const save=(steps,revision)=>dev.run(alex,{op:'plan.save',project,revision,requestId:randomUUID(),input:{steps,
    documents:[{id:'D01',name:'Cover letter',part:'II',country:'IE',language:'en',code:'K1_cover-letter'}]}},'Claude')
  // Only a custom, team review or internal guidelines step can be done by a person.
  await assert.rejects(save([{type:'draft',performer:'person'}],created.project.revision),err(400,/done by a person/))
  const plan=await save([{type:'draft'},{type:'custom',name:'PI sign-off',performer:'person'},{type:'custom',name:'Medical review',view:'checklist'},{type:'style'}],created.project.revision)
  assert.deepEqual(plan.steps.map(s=>[s.name,s.performer]),[['Draft','assistant'],['Medical review','assistant'],['Style','assistant'],['PI sign-off','person']],'a new person step goes at the end')
  const pi=plan.steps.find(s=>s.performer==='person').id,mr=plan.steps.find(s=>s.name==='Medical review').id
  assert.equal(plan.steps.find(s=>s.id===mr).review_view,'checklist')
  const w=(op,input,source='Claude')=>dev.run(alex,{op,project,input,requestId:randomUUID()},source)
  const cellOf=async()=>(await w('project.read',{})).documents[0].cells.find(c=>c.step===pi)
  assert.equal((await cellOf()).status,'not_started')
  // The assistant runs Draft, Medical review and Style; never the person's step.
  await w('version.save',{deliverable:'D01-DR',base:0,content:sec('The study enrols 120 adults.')})
  assert.equal((await w('next.step',{})).step,mr)
  await assert.rejects(w('step.signoff',{document:'D01',step:pi},'web'),err(409,/final version is ready/))
  await w('version.save',{deliverable:'D01-'+mr,base:0,checks:[{id:'M1',label:'Dose matches the protocol',result:'passed'},{id:'M2',label:'Risks listed',result:'finding',note:'Add the hepatic risk'}]})
  await w('version.save',{deliverable:'D01-ST',base:0})
  const next=await w('next.step',{})
  assert.ok(next.stop,'the run is complete without the person step');assert.deepEqual(next.summary.readyForReview,['D01'])
  const todo=await cellOf();assert.equal(todo.status,'to_do');assert.equal(todo.person,true);assert.equal(todo.run,1)
  // Only a person marks it done, in TrialAgents CTIS.
  await assert.rejects(w('step.signoff',{document:'D01',step:pi}),err(403,/Only a person/))
  await assert.rejects(w('step.signoff',{document:'D01',step:'DR'},'web'),err(409,/not a step done by a person/))
  const read=await w('deliverable.read',{deliverable:'D01-ST',facts:false,resources:false})
  assert.deepEqual(read.person_steps.map(p=>[p.step,p.name,p.done,p.can_mark]),[[pi,'PI sign-off',null,true]])
  // The custom step's checklist joins the Checklist tab, with its labels.
  const custom=read.checklists.find(c=>c.deliverable==='D01-'+mr)
  assert.deepEqual(custom.items.map(i=>[i.id,i.text,i.result]),[['M1','Dose matches the protocol','passed'],['M2','Risks listed','finding']])
  assert.equal(read.run_steps.find(x=>x.step===mr).view,'checklist')
  await w('step.signoff',{document:'D01',step:pi,note:'Signed on paper'},'web')
  const done=await cellOf();assert.equal(done.status,'done');assert.equal(done.by,'Alex Morgan');assert.equal(done.note,'Signed on paper')
  await w('step.signoff',{document:'D01',step:pi,done:false},'web')
  assert.equal((await cellOf()).status,'to_do','marked not done again')

  // In the document: Mark PI sign-off done, then the done tag; the plan cell follows.
  await page.goto(dev.url+'/?project='+project+'&deliverable=D01-ST')
  await page.waitForSelector('#overlay .readerBottom [data-signoff]')
  assert.match(await page.locator('.readerBottom [data-signoff]').innerText(),/Mark PI sign-off done/)
  await page.click('.readerBottom [data-signoff]')
  await page.waitForFunction(()=>/PI sign-off done/.test(document.querySelector('#overlay .readerBottom')?.innerText??''))
  assert.equal((await cellOf()).status,'done')
  // Revise is the label of the revision button.
  assert.match(await page.locator('[data-revise]').innerText(),/^\s*Revise\b/)
  assert.deepEqual(errors,[])
})

test('Edit plan steps: Done by is required; a person step is added at the end; custom steps keep their sidebar',{timeout:90000},async()=>{
  const alex=dev.people.alex
  const created=await dev.run(alex,{op:'project.create',requestId:randomUUID(),input:{code:'PS-2',name:'Steps dialog',countries:['IE']}},'Claude')
  const project=created.project.id
  await dev.run(alex,{op:'plan.save',project,revision:created.project.revision,requestId:randomUUID(),input:{steps:[{type:'draft'},{type:'custom',name:'Medical review',view:'qc'},{type:'style'}],
    documents:[{id:'D01',name:'Cover letter',part:'II',country:'IE',language:'en',code:'K1_cover-letter'}]}},'Claude')
  await page.goto(dev.url+'/?project='+project)
  await page.click('[data-edit-steps]')
  await page.selectOption('#addstep','draft').catch(()=>{})
  // A standard step cannot be done by a person.
  await page.selectOption('#addstep','checklist');assert.ok(await page.locator('#addwho-person').isDisabled())
  await page.selectOption('#addstep','custom');assert.ok(!(await page.locator('#addwho-person').isDisabled()))
  await page.fill('#addname','PI signature');await page.click('[data-step-add]')
  assert.equal(await page.locator('#steplist .stepline').count(),3,'nothing is added before Done by is chosen')
  await page.check('#addwho-person');await page.click('[data-step-add]')
  const lines=await page.locator('#steplist .stepline .name').allInnerTexts()
  assert.deepEqual(lines.map(l=>l.replace(/\s+/g,' ').trim()),['Draft Assistant','Medical review Assistant','Style Assistant','PI signature Person'])
  await page.click('[data-steps-save]');await page.waitForFunction(()=>/PI signature/i.test(document.querySelector('#matrix thead')?.innerText??''))
  const plan=await dev.run(alex,{op:'project.read',project,input:{}},'web')
  assert.deepEqual(plan.steps.map(s=>[s.name,s.performer,s.review_view??null]),[['Draft','assistant',null],['Medical review','assistant','qc'],['Style','assistant',null],['PI signature','person',null]])
  assert.deepEqual(errors,[])
})
