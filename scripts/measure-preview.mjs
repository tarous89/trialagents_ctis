// Preview speed on a 40-document project (scope 0.1.21 §2.2): server time per op, and in Chromium the time from a click
// on a plan cell to the document drawn and to the review panel ready, first open and reopen, with the view's own timings
// (PERF-4: bridge reply, document drawn, review panel ready, payload size, cache hit). Local dev server on an
// in-memory database: the numbers compare versions of the code; production adds network and database latency.
// Each view request can be delayed to stand in for the assistant's bridge or the network (LATENCY=400, in ms).
// node scripts/measure-preview.mjs   LATENCY=400 node scripts/measure-preview.mjs
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {startDev} from './dev.mjs'

const dev=await startDev({port:4630,quiet:true}),alex=dev.people.alex,run=dev.run
const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)]
const time=async(n,fn)=>{const out=[];for(let i=0;i<n;i++){const t=performance.now();await fn();out.push(performance.now()-t)};return Math.round(median(out)*10)/10}

// A 40-document project: Part II documents for 8 countries, Draft and Checklist run, a few comments each.
const project=(await run(alex,{op:'project.create',requestId:randomUUID(),input:{code:'SPD-40',name:'Speed 40',countries:['DE','FR','ES','IT','NL','BE','AT','PL']}},'web')).project.id
const countries=['DE','FR','ES','IT','NL','BE','AT','PL'],codes=['L1_SIS-ICF','K1_recruitment-arrangements','N1_site-suitability','M1_subject-info-leaflet','O1_insurance-certificate']
const documents=countries.flatMap((c,i)=>codes.map((code,j)=>({id:'D'+String(i*5+j+1).padStart(2,'0'),name:code+' '+c,part:'II',country:c,language:c.toLowerCase()==='at'?'de':c==='BE'?'fr':c.toLowerCase(),code})))
const plan=await run(alex,{op:'plan.save',project,requestId:randomUUID(),revision:0,input:{documents,steps:[{type:'draft'},{type:'checklist'}]}},'web')
const ids=plan.documents.map(d=>d.id)
const content={title:'Document',sections:Array.from({length:20},(_,k)=>({id:'S'+String(k+1).padStart(2,'0'),heading:'Section '+(k+1),blocks:[{type:'paragraph',text:'Paragraph '.repeat(60)}]}))}
for(const id of ids){
  await run(alex,{op:'version.save',project,requestId:randomUUID(),input:{deliverable:id+'-DR',base:0,content,findings:[{category:'missing',severity:'flagged',text:'Add the site contact.',section:'S02'}]}},'Claude')
  await run(alex,{op:'comment.create',project,requestId:randomUUID(),input:{deliverable:id+'-DR',version:1,text:'Shorter, please.',anchor:{section:'S03'}}},'web')
}
const target=ids[17]+'-DR'
const server={
  'project.read':await time(15,()=>run(alex,{op:'project.read',project,input:{}},'web')),
  'deliverable.read':await time(15,()=>run(alex,{op:'deliverable.read',project,input:{deliverable:target}},'web')),
  'step.context':await time(15,()=>run(alex,{op:'step.context',project,input:{deliverable:target}},'Claude'))
}

const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:1360,height:900}}),latency=Number(process.env.LATENCY)||0
if(latency)await page.route(u=>new URL(u).pathname.startsWith('/api/ctis'),async r=>{await new Promise(x=>setTimeout(x,latency));await r.continue()})
await page.goto(dev.url+'/?project='+project);await page.waitForSelector('#matrix')
// Timed in the page: from the click (capturing listener) to the moment each element appears (MutationObserver).
await page.evaluate(()=>{
  const marks=window.__marks={}
  document.addEventListener('click',e=>{if(e.target.closest('[data-cell]')){for(const k in marks)delete marks[k];marks.click=performance.now()}},true)
  new MutationObserver(()=>{
    if(marks.click==null)return
    const seen=(k,sel)=>{if(marks[k]==null&&document.querySelector(sel))marks[k]=performance.now()-marks.click}
    seen('reader','#overlay[open] .readingSurface');seen('document','#overlay[open] .paper h2');seen('review','#overlay[open] #review-sidebar .reviewfilters')
  }).observe(document,{subtree:true,childList:true,attributes:true})
})
const view={}
for(const round of ['first open','reopen']){
  await page.click('[data-cell="'+target+'"]')
  await page.waitForFunction(()=>window.__marks.review!=null)
  const m=await page.evaluate(()=>window.__marks),r=x=>Math.round(x)
  // PERF-4: the view's own timings of this opening (app/web/timing.js), as the assistant hosts log them.
  const own=await page.evaluate(()=>window.ctisTimings)
  view[round]={'reader open (ms)':r(m.reader),'document drawn (ms)':r(m.document),'review panel ready (ms)':r(m.review),'view timings':own}
  await page.click('[data-close-reader]');await page.waitForFunction(()=>!location.search.includes('deliverable'))
}
await browser.close();await dev.close()
console.log(JSON.stringify({documents:ids.length,'view latency per request (ms)':latency,'server median (ms)':server,view},null,1))
