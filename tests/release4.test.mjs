// Release 4 acceptance (docs/scope-single-final-deliverable.md §9, §12): more of Part I. Every Part I document of the
// catalogue has a source rule and the plan stores it (P1-1); every Part I row is Supplied, To be supplied, generated or
// Not required with a reason (P1-2); a supplied file replaces a generated generate_if_missing document (P1-3).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile,cp,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog,sourceRules} from '../app/server/catalog.mjs'
import {loadCatalogDir} from '../app/server/catalog-files.mjs'

const run=promisify(execFile)
const catalogDir=fileURLToPath(new URL('../catalog',import.meta.url))
const checkScript=fileURLToPath(new URL('../scripts/check-catalog.mjs',import.meta.url))
// The full catalogue (Part I is country content), built once for the file.
let built=null
const catalogOnce=()=>built??=loadCatalogDir(catalogDir)
const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Morgan'}

export async function setup(t,{code='R4-1',countries=['IE']}={}){
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await catalogOnce())
  const ops=ctis(db)
  const created=await ops(owner,{op:'project.create',requestId:randomUUID(),input:{code,name:code,countries}},'Claude')
  const project=created.project.id
  const w=(op,input,source='Claude')=>ops(owner,{op,project,input,requestId:randomUUID()},source)
  const r=(op,input={},source='web')=>ops(owner,{op,project,input},source)
  const savePlan=async(documents,steps=[{type:'draft'},{type:'checklist'},{type:'qc'},{type:'style'}],extra={})=>{
    const p=await r('project.read')
    return ops(owner,{op:'plan.save',project,revision:p.project.revision,requestId:randomUUID(),input:{steps,documents,...extra}},'Claude')
  }
  return {ops,project,w,r,savePlan,pg}
}

test('P1-1: check:catalog fails for a Part I document without a source rule',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ctis-catalog-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  await cp(catalogDir,dir,{recursive:true})
  // The shipped catalogue passes.
  const ok=await run(process.execPath,[checkScript,dir])
  assert.match(ok.stdout,/^OK /m)
  // The protocol's source rule removed: the check fails and names the document and the four rules.
  const file=join(dir,'planning','Part-I.md'),text=await readFile(file,'utf8')
  const cut=text.replace(/(- code: D1_protocol\n  name: Protocol\n(?:  .*\n)*?)  source_rule: supplied\n/,'$1')
  assert.notEqual(cut,text)
  await writeFile(file,cut)
  const bad=await run(process.execPath,[checkScript,dir]).then(()=>null,e=>e)
  assert.ok(bad,'check:catalog must fail')
  assert.equal(bad.code,1)
  assert.match(bad.stderr,/Part-I\.md: documents\.\d+\.source_rule is missing for D1_protocol \(Protocol\): every Part I document needs a source rule \(supplied, generate, generate_if_missing, check_applicability\)/)
})

test('P1-1: every Part I document of the catalogue has a source rule, and the plan stores it next to supplied',async t=>{
  const {savePlan,r}=await setup(t)
  const cat=await r('catalog.planning',{countries:['IE']},'Claude')
  const partI=cat.checklists.find(x=>x.id==='Part-I')
  assert.ok(partI.documents.length>=20)
  for(const d of partI.documents)assert.ok(sourceRules.includes(d.source_rule),d.code+' '+d.name+' has no source rule')
  const byCode={};for(const d of partI.documents)byCode[d.code]??=d.source_rule
  // Examples from the scope (§9).
  assert.equal(byCode.D1_protocol,'supplied')
  assert.equal(byCode.E1_IB,'supplied')
  assert.equal(byCode['D3_DSMB-charter'],'supplied')
  assert.equal(byCode['B1_cover-letter'],'generate')
  assert.equal(byCode['D1_protocol-synopsis'],'generate')
  assert.equal(byCode['D4_patient-facing-document'],'generate_if_missing')
  assert.equal(byCode['F2_QP-GMP-declaration'],'check_applicability')
  assert.equal(byCode.I2_PIP,'check_applicability')

  // The plan does not give it: it is taken from the Part I checklist (the variant's own row first). Given, it is kept.
  await savePlan([
    {id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'},
    {id:'D02',name:'Protocol',part:'I',country:'EU',language:'en',code:'D1_protocol',supplied:true},
    {id:'D03',name:'Protocol in Greek',part:'I',country:'GR',language:'el',code:'D1_protocol',variant:'GR',based_on:'D02'},
    {id:'D04',name:'Questionnaire',part:'I',country:'EU',language:'en',code:'D4_patient-facing-document',variant:'questionnaire',source_rule:'generate_if_missing'},
    {id:'D05',name:'Recruitment arrangements',part:'II',country:'IE',language:'en',code:'K1_recruitment-arrangements'}])
  const plan=await r('project.read')
  const rule=Object.fromEntries(plan.documents.map(d=>[d.id,d.source_rule]))
  assert.deepEqual(rule,{D01:'generate',D02:'supplied',D03:'generate_if_missing',D04:'generate_if_missing',D05:null})
  assert.equal(plan.documents.find(d=>d.id==='D02').supplied,true)
})

// A plan built from the catalogue's Part I rows the way the planning guide says: each row by its source rule.
const languageOf={GR:'el',BG:'bg',HR:'hr',HU:'hu',SK:'sk',SI:'sl',AT:'de',BE:'fr',CY:'el',CZ:'cs',DK:'da',EE:'et',FI:'fi',FR:'fr',DE:'de',IS:'is',IT:'it',LV:'lv',LT:'lt',LU:'fr',NL:'nl',NO:'no',PL:'pl',PT:'pt',RO:'ro',ES:'es',SE:'sv'}
export function partIPlan(rows,{notRequired=()=>null,supply=()=>false}={}){
  return rows.map((x,i)=>{
    const variant=x.variants[0]??'',national=/^[A-Z]{2}$/.test(variant)
    const d={id:'D'+String(i+1).padStart(2,'0'),name:x.name,part:'I',country:national?variant:'EU',language:national?languageOf[variant]??'en':'en',code:x.code,variant}
    const sponsor=x.source_rule==='supplied'||x.source_rule==='check_applicability'
    const reason=notRequired(x)
    return {...d,supplied:sponsor||(x.source_rule==='generate_if_missing'&&supply(x)),...(reason?{not_required:reason}:{})}
  })
}

test('P1-2: a plan built from the catalogue has no Part I row outside the four states',async t=>{
  const {savePlan,r,w}=await setup(t,{code:'R4-2',countries:['GR']})
  const cat=await r('catalog.planning',{countries:['GR']},'Claude')
  const rows=cat.checklists.find(x=>x.id==='Part-I').documents
  // The protocol shows no manufacturing outside the Union: the QP declaration is not required. Labels are supplied.
  const documents=partIPlan(rows,{notRequired:x=>x.code==='F2_QP-GMP-declaration'?'The product is manufactured in the Union (protocol section 6.1).':null,
    supply:x=>x.code==='J2_label-AxMP'})
  await savePlan(documents)
  const protocol=documents.find(d=>d.code==='D1_protocol'&&!d.variant)
  await w('document.supply',{document:protocol.id,file:{name:'protocol.txt',mime:'text/plain',content_base64:Buffer.from('Protocol ABC-1, version 2.0. Primary endpoint: HbA1c at week 26.').toString('base64')}},'web')

  const plan=await r('project.read'),partI=plan.documents.filter(d=>d.part==='I')
  assert.equal(partI.length,rows.length)
  const states=['supplied','to_be_supplied','generated','not_required']
  for(const d of partI){
    assert.ok(states.includes(d.source),d.id+' '+d.name+' is '+d.source)
    assert.ok(d.source_rule,d.id+' has its source rule')
    if(d.source==='not_required')assert.ok(d.not_required?.trim(),d.id+' is not required with a reason')
    if(d.source==='generated')assert.ok(['generate','generate_if_missing'].includes(d.source_rule),d.id+' is drafted only if its rule allows it')
    if(['supplied','to_be_supplied'].includes(d.source))assert.notEqual(d.source_rule,'generate',d.id+' is supplied only if its rule allows it')
    // The final column agrees with the state.
    const fin={supplied:['supplied','held_outside','approved'],to_be_supplied:['to_be_supplied'],not_required:['not_required']}[d.source]
    if(fin)assert.ok(fin.includes(d.final.status),d.id+' final '+d.final.status)
    else assert.ok(!['to_be_supplied','supplied','held_outside','not_required'].includes(d.final.status),d.id+' final '+d.final.status)
  }
  const by=code=>partI.find(d=>d.code===code&&!d.variant)
  assert.equal(by('D1_protocol').source,'supplied')
  assert.equal(by('E1_IB').source,'to_be_supplied')
  assert.deepEqual([by('F2_QP-GMP-declaration').source,by('F2_QP-GMP-declaration').not_required],['not_required','The product is manufactured in the Union (protocol section 6.1).'])
  assert.equal(by('B1_cover-letter').source,'generated')
  assert.equal(by('J2_label-AxMP').source,'to_be_supplied')
  assert.equal(by('J1_label-IMP').source,'generated')

  // The plan refuses a row that would fall outside: a sponsor document to be drafted, or a generated one marked supplied.
  const refuse=async(change,re)=>{
    const err=await savePlan(documents.map(d=>d.id===change.id?{...d,...change}:d)).then(()=>null,e=>e)
    assert.ok(err,'refused');assert.match(err.message,re)
  }
  await refuse({id:protocol.id,supplied:false},/D\d+ \(D1_protocol\) has source rule supplied: only the sponsor provides it and it is never drafted\. Save it with supplied: true/)
  const pip=documents.find(d=>d.code==='I2_PIP')
  await refuse({id:pip.id,supplied:false,not_required:'No PIP.'},/has source rule check_applicability: .*supplied: true/)
  const letter=documents.find(d=>d.code==='B1_cover-letter'&&!d.variant)
  await refuse({id:letter.id,supplied:true},/has source rule generate: it is always drafted from its sources\. Save it with supplied: false\./)
})

test('P1-3: supplying a file for a generated generate_if_missing document moves its versions to History and marks dependents Outdated',async t=>{
  const {savePlan,r,w}=await setup(t,{code:'R4-3',countries:['GR']})
  await savePlan([
    {id:'D01',name:'Labelling of the IMP',part:'I',country:'EU',language:'en',code:'J1_label-IMP'},
    {id:'D02',name:'Labelling of the IMP in Greek',part:'I',country:'GR',language:'el',code:'J1_label-IMP',variant:'GR',based_on:'D01'},
    {id:'D03',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'}])
  let plan=await r('project.read')
  assert.deepEqual(plan.documents.map(d=>[d.id,d.source_rule,d.source]),[['D01','generate_if_missing','generated'],['D02','generate_if_missing','generated'],['D03','generate','generated']])
  const content=text=>({title:'',sections:[{id:'S01',heading:'Label',blocks:[{type:'paragraph',text}]}]})
  const facts={names:[],dates:[],visit_schedule:[],contacts:[],compensation:[],insurance:[]}
  // Changed by design (December 2026): a Checklist names the fact sheets it used (compared); only those make the document
  // Outdated. The cover letter's Checklist used the label's facts.
  const runAll=async(doc,text,compared)=>{
    await w('version.save',{deliverable:doc+'-DR',base:0,content:content(text)})
    for(const s of ['CL','QC','ST'])await w('version.save',{deliverable:doc+'-'+s,base:0,...(s==='QC'?{facts}:{}),...(s==='CL'&&compared?{compared}:{})})
  }
  // The English label, the Greek label adapted from it, and the cover letter whose Checklist compared the label's facts.
  await runAll('D01','For clinical trial use only. Store below 25 °C.')
  await runAll('D02','Μόνο για χρήση σε κλινική δοκιμή.')
  await runAll('D03','Please find enclosed the application.',['D01'])
  plan=await r('project.read')
  const row=id=>plan.documents.find(d=>d.id===id)
  for(const id of ['D01','D02','D03'])assert.equal(row(id).final.status,'ready_for_review')
  assert.ok(!row('D02').final.outdated&&!row('D03').final.outdated,'nothing outdated yet')

  // A stored source that looks like the label is offered on it (not on the Greek version) as the sponsor's file.
  await w('resource.record',{category:'source',name:'Sponsor IMP label',type:'Label',file:{name:'J1_Label-IMP_EN.txt',mime:'text/plain',content_base64:Buffer.from('Sponsor label.').toString('base64')}})
  plan=await r('project.read')
  assert.equal(row('D01').suggested_source?.replaces,true)
  assert.equal(row('D02').suggested_source,undefined)

  // The sponsor gives its own label: the row becomes Supplied.
  const supplied=await w('document.supply',{document:'D01',file:{name:'IMP label EN.txt',mime:'text/plain',content_base64:Buffer.from('Sponsor label text: for clinical trial use only.').toString('base64')}},'web')
  assert.equal(supplied.deliverable,'D01-DR')
  assert.equal(supplied.replaced_generated,'v1')
  plan=await r('project.read')
  assert.equal(row('D01').supplied,true)
  assert.equal(row('D01').source,'supplied')
  assert.equal(row('D01').final.status,'supplied')
  assert.deepEqual(row('D01').cells.map(c=>c.status),['done','not_applicable','not_applicable','not_applicable'])

  // The generated versions are in History; the current version is the supplied file.
  const h=await r('document.history',{document:'D01'})
  assert.equal(h.current,'v2')
  assert.deepEqual(h.runs.map(x=>[x.version,x.checkpoints.map(c=>c.label)]),[['v2',['v2·draft']],['v1',['v1·draft','v1·checklist','v1·source-qc','v1·style']]])
  assert.equal(h.runs[0].supplied,true)
  assert.equal(h.runs[1].replaced_by_supplied,true)
  const old=await r('deliverable.read',{deliverable:'D01-ST',n:1})
  assert.equal(old.version.content.sections[0].blocks[0].text,'For clinical trial use only. Store below 25 °C.')

  // Dependents show Outdated: the Greek label adapted from it, and the cover letter that compared its facts.
  assert.deepEqual(row('D02').final.outdated?.map(o=>[o.document,o.compared,o.now,o.supplied]),[['D01',1,2,true]])
  assert.deepEqual(row('D03').final.outdated?.map(o=>[o.document,o.compared,o.now,o.supplied]),[['D01',1,2,true]])
  // Nothing more runs on D01; the run's summary names the outdated documents.
  assert.equal(plan.next.stop,true)
  assert.deepEqual(plan.next.summary.outdated,['D02','D03'])

  // A plan saved from an older reading cannot turn the supplied document back into a drafted one.
  const p=await r('project.read')
  const stale=p.documents.map(({id,name,part,country,language,code,variant,based_on})=>({id,name,part,country,language,code,variant,...(based_on?{based_on}:{}),supplied:false}))
  await assert.rejects(savePlan(stale),e=>/D01 \(J1_label-IMP\) has a supplied file \(v2\)/.test(e.message))
  // A supplied file is refused for a document that is always drafted.
  await assert.rejects(w('document.supply',{document:'D03',file:{name:'letter.txt',mime:'text/plain',content_base64:Buffer.from('x').toString('base64')}},'web'),
    e=>e.status===409&&/D03 is always drafted \(source rule generate\)/.test(e.message))
})

test('P1-4: the cover letter Draft is given every Not required reason and names each one',async t=>{
  const {savePlan,r,w}=await setup(t,{code:'R4-4',countries:['IE']})
  await savePlan([
    {id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'},
    {id:'D02',name:'Data safety monitoring committee charter',part:'I',country:'EU',language:'en',code:'D3_DSMB-charter',supplied:true,not_required:'The trial has no data safety monitoring committee (protocol section 9.4).'},
    {id:'D03',name:'QP declaration on GMP',part:'I',country:'EU',language:'en',code:'F2_QP-GMP-declaration',supplied:true,not_required:'The product is manufactured in the Union.'},
    {id:'D04',name:'Recruitment arrangements',part:'II',country:'IE',language:'en',code:'K1_recruitment-arrangements',not_required:'Participants are recruited from the sites’ own clinics only.'}])
  const ctx=await r('step.context',{deliverable:'D01-DR'},'Claude')
  assert.deepEqual(ctx.not_required.map(x=>[x.document,x.code,x.reason]),[
    ['D02','D3_DSMB-charter','The trial has no data safety monitoring committee (protocol section 9.4).'],
    ['D03','F2_QP-GMP-declaration','The product is manufactured in the Union.'],
    ['D04','K1_recruitment-arrangements','Participants are recruited from the sites’ own clinics only.']])
  // The content template asks for it; the Draft guide says how.
  const tpl=ctx.content_template
  assert.match(tpl.text,/## S08 · Documents not submitted/)
  assert.ok(tpl.checklist.some(c=>c.id==='C07'))
  assert.ok(ctx.instructions.some(i=>/not_required/.test(i.text)))

  // A Draft that leaves one out gets a comment that does not block; the run goes on.
  const para=text=>[{type:'paragraph',text}]
  const v1=await w('version.save',{deliverable:'D01-DR',base:0,content:{title:'Cover letter',sections:[
    {id:'S02',heading:'Subject',blocks:para('Initial application for trial ABC-1.')},
    {id:'S08',heading:'Documents not submitted',blocks:[{type:'list',items:[
      'D3 Data safety monitoring committee charter: not submitted, because the trial has no data safety monitoring committee (protocol section 9.4).',
      'F2 QP declaration on GMP: not submitted, because the product is manufactured in the Union.']}]}]}})
  assert.equal(v1.next.deliverable,'D01-CL')
  const dr=await r('deliverable.read',{deliverable:'D01-DR'})
  const missing=dr.threads.filter(x=>x.key?.startsWith('not-required-'))
  assert.deepEqual(missing.map(x=>[x.key,x.severity,x.anchor?.section??x.section]),[['not-required-D04','flagged','S08']])
  assert.match(missing[0].text,/D04 Recruitment arrangements \(K1_recruitment-arrangements\) as not required: Participants are recruited/)
})

test('P1-5: a licensed instrument is named with a blocking comment asking for its text; a single-item scale in the protocol is drafted in full',async t=>{
  const {savePlan,r,w}=await setup(t,{code:'R4-5',countries:['IE']})
  await savePlan([
    {id:'D01',name:'EQ-5D-5L questionnaire',part:'I',country:'EU',language:'en',code:'D4_patient-facing-document',variant:'questionnaire'},
    {id:'D02',name:'Pain numeric rating scale',part:'I',country:'EU',language:'en',code:'D4_patient-facing-document',variant:'scale'},
    {id:'D03',name:'SF-36 questionnaire',part:'I',country:'EU',language:'en',code:'D4_patient-facing-document',variant:'questionnaire'}])
  // The Draft has the D4 content template and the Draft guide, both with the licensed-instrument rule.
  const ctx=await r('step.context',{deliverable:'D01-DR'},'Claude')
  assert.equal(ctx.content_template.id,'D4_patient-facing-document')
  assert.match(ctx.content_template.text,/\*\*Licensed instruments\.\*\* .*Never write, reconstruct or translate the wording of a licensed instrument/s)
  assert.match(ctx.content_template.text,/\*\*Single-item scales in the protocol\.\*\* .*can be drafted in full/s)
  assert.ok(ctx.instructions.some(i=>i.id==='draft'&&/\*\*Licensed instruments\*\*/.test(i.text)&&/key `licensed-text`/.test(i.text)))
  assert.equal(ctx.document.source_rule,'generate_if_missing')

  const para=text=>[{type:'paragraph',text}]
  // Licensed: named with version, language and licence holder; its items are a placeholder; the blocking comment asks for the text.
  const licensed=await w('version.save',{deliverable:'D01-DR',base:0,content:{title:'EQ-5D-5L',sections:[
    {id:'S01',heading:'Instrument',blocks:para('EQ-5D-5L, version 2.1, English (United Kingdom), licence holder: EuroQol Research Foundation. Secondary endpoint: health-related quality of life (protocol section 8.3). Completed by the participant on paper.')},
    {id:'S02',heading:'Instructions',blocks:para('[[Licensed instructions of EQ-5D-5L v2.1 (English, UK)]]')},
    {id:'S03',heading:'Items',blocks:para('[[Licensed text of EQ-5D-5L v2.1 (English, UK) from EuroQol Research Foundation]]')}]},
    findings:[{category:'missing',severity:'input_required',section:'S03',key:'licensed-text',text:'Give the licensed EQ-5D-5L v2.1 text in English (UK) from the EuroQol Research Foundation.'}]})
  assert.equal(licensed.next.deliverable,'D01-CL','nothing stops the run')
  let dr=await r('deliverable.read',{deliverable:'D01-DR'})
  assert.deepEqual(dr.threads.filter(x=>x.status==='open').map(x=>[x.key,x.severity]),[['licensed-text','input_required']])

  // The same placeholder without the assistant's comment: the server adds the blocking comment.
  await w('version.save',{deliverable:'D03-DR',base:0,content:{title:'SF-36',sections:[
    {id:'S01',heading:'Instrument',blocks:para('SF-36 version 2, English (US), licence holder: QualityMetric.')},
    {id:'S03',heading:'Items',blocks:para('[[Licensed text of SF-36 v2 (English, US) from QualityMetric]]')}]}})
  dr=await r('deliverable.read',{deliverable:'D03-DR'})
  const added=dr.threads.find(x=>x.key==='licensed-text')
  assert.equal(added.severity,'input_required')
  assert.match(added.text,/^Give the licensed text of SF-36 v2 \(English, US\) from QualityMetric from the licence holder/)

  // A single-item scale whose wording is in the protocol: drafted in full, no comment.
  await w('version.save',{deliverable:'D02-DR',base:0,content:{title:'Pain numeric rating scale',sections:[
    {id:'S01',heading:'Instrument',blocks:para('Numeric rating scale of average pain, single item, not licensed; wording from protocol section 8.2. Completed by the participant in the e-diary.')},
    {id:'S03',heading:'Item',blocks:para('On a scale from 0 to 10, where 0 is "no pain" and 10 is "worst pain imaginable", how would you rate your average pain over the last 24 hours?')}]}})
  dr=await r('deliverable.read',{deliverable:'D02-DR'})
  assert.equal(dr.threads.filter(x=>x.status==='open').length,0)

  // The licensed file then replaces the draft (P1-3).
  await w('version.save',{deliverable:'D01-CL',base:0})
  const sup=await w('document.supply',{document:'D01',file:{name:'EQ-5D-5L_UK-English.txt',mime:'text/plain',content_base64:Buffer.from('Licensed text').toString('base64')}},'web')
  assert.equal(sup.replaced_generated,'v1')
  const plan=await r('project.read')
  assert.equal(plan.documents.find(d=>d.id==='D01').source,'supplied')
})

test('P1-1, P1-3: a plan saved before the release takes its source rules from the catalogue until it is saved again',async t=>{
  const {savePlan,r,w,pg}=await setup(t,{code:'R4-6',countries:['IE']})
  await savePlan([{id:'D01',name:'Labelling of the IMP',part:'I',country:'EU',language:'en',code:'J1_label-IMP'}])
  await pg.query('UPDATE ctis.document SET source_rule=NULL')
  const plan=await r('project.read')
  assert.equal(plan.documents[0].source_rule,'generate_if_missing')
  assert.equal((await r('step.context',{deliverable:'D01-DR'},'Claude')).document.source_rule,'generate_if_missing')
  await w('version.save',{deliverable:'D01-DR',base:0,content:{title:'',sections:[{id:'S01',heading:'Label',blocks:[{type:'paragraph',text:'For clinical trial use only.'}]}]}})
  const sup=await w('document.supply',{document:'D01',held_outside:true},'web')
  assert.equal(sup.replaced_generated,'v1')
})
