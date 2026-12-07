// Steps show what the user reviews in them: Checklist results per item, Source QC evidence per fact. The server fills a
// fact's source name, version, location and quoted sentence from the stored passage, and checks its words are in the text.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCatalogDir} from '../app/server/catalog-files.mjs' // with content templates: their checklists
import {bestSentence} from '../app/server/evidence.mjs'

test('checklist results and source evidence',async t=>{
  const pg=new PGlite();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  await publishCatalog(db,await loadCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const run=ctis(db),me={id:'u:alex',email:'alex@example.org',firstName:'Alex',lastName:'Kim'}
  const w=(op,input,extra={})=>run(me,{op,input,requestId:randomUUID(),...extra},'ChatGPT')
  const project=(await w('project.create',{code:'IZA-01',name:'IZA-01',countries:['IE']})).project.id
  const src=await w('resource.record',{category:'source',name:'Protocol IZA-01',type:'Protocol',version:'2.0',
    text:'# Title page\nProtocol CA2440010, version 1.0, 15 May 2025. EU CT number 2025-521908-22.\n# Treatments\nThe comparator is cisplatin or carboplatin plus pemetrexed every 3 weeks for four cycles. Maintenance pemetrexed follows.'},{project})
  const saved=await w('plan.save',{documents:[{id:'D01',name:'Cover letter',part:'I',country:'EU',language:'en',code:'B1_cover-letter'}],
    steps:[{type:'draft'},{type:'checklist'},{type:'qc'},{type:'style'}]},{project,revision:0})
  assert.deepEqual(saved.steps.map(s=>s.type),['draft','checklist','qc','style'])
  const letter={title:'Cover letter',sections:[{id:'S02',heading:'Subject',blocks:[{type:'paragraph',text:'Initial application, EU CT **2025-521908-22**, protocol CA2440010 v1.0.'}]},
    {id:'S05',heading:'Medicinal products',blocks:[{type:'paragraph',text:'Comparator: cisplatin or carboplatin plus pemetrexed every 3 weeks.'}]}]}
  await w('version.save',{deliverable:'D01-DR',base:0,content:letter},{project})

  // Checklist: a result per item; the workspace gets the template's items with their results. It sends only the sections
  // it changed (RUN-13); the server builds the checkpoint from the Draft.
  // Changed by design (RUN-3, VER-3): a step saves once per run, so a second Checklist save in the same run (the earlier
  // "revision keeps results" case) is refused; a new run has its own checklist.
  const cl1=await w('version.save',{deliverable:'D01-CL',base:0,changes:{sections:[{id:'S05',heading:'Medicinal products',blocks:[{type:'paragraph',text:'Comparator: cisplatin or carboplatin plus pemetrexed every 3 weeks. Reference safety information: IB section 7.'}]}]},
    checks:[{id:'C01',result:'source_qc'},{id:'C03',result:'fixed',note:'Added the AxMP list.',section:'S05'},{id:'C04',result:'finding'}],
    findings:[{category:'missing',text:'Where is the AxMP dossier?',section:'S05'}]},{project})
  assert.equal(cl1.n,1)
  const cl=(await run(me,{op:'deliverable.read',project,input:{deliverable:'D01-CL'}})).version
  assert.deepEqual(cl.checklist.map(x=>[x.id,x.result]),[['C01','source_qc'],['C02','not_checked'],['C03','fixed'],['C04','finding'],['C05','not_checked'],['C06','not_checked'],['C07','not_checked']])
  assert.match(cl.checklist[0].text,/EU CT number/);assert.equal(cl.checklist[2].section,'S05')
  assert.deepEqual(cl.content.sections.map(x=>x.id),['S02','S05']);assert.match(cl.content.sections[1].blocks[0].text,/IB section 7/)
  await assert.rejects(w('version.save',{deliverable:'D01-CL',base:1,checks:[{id:'C04',result:'passed',section:'S05'}]},{project}),e=>e.status===409&&/already saved in this run/.test(e.message))

  // Source QC: the assistant names the words and the passage; the server adds the rest.
  const found=await run(me,{op:'source.search',project,input:{query:'comparator cisplatin'}})
  const passage=found.passages[0].passage
  const qc=await w('version.save',{deliverable:'D01-QC',base:0,claims:[
    {section:'S05',text:'every 3 weeks',kind:'source',source:{resource:src.resource,passage}},
    {section:'S02',text:'EU CT 2025-521908-22',kind:'source',source:{resource:src.resource,quote:'EU CT number 2025-521908-22.'}},
    {section:'S02',text:'version 7.0',kind:'source',source:{resource:src.resource,passage:999}}]},{project})
  assert.deepEqual(qc.claims_not_in_text,[{section:'S02',text:'version 7.0'}])
  assert.deepEqual(qc.claims_passage_missing,[{section:'S02',text:'version 7.0',passage:999}])
  const [a,b]=(await run(me,{op:'deliverable.read',project,input:{deliverable:'D01-QC'}})).version.claims
  assert.equal(a.located,true);assert.equal(a.source.name,'Protocol IZA-01');assert.equal(a.source.version,'2.0');assert.equal(a.source.locator,'Treatments')
  assert.equal(a.source.quote,'The comparator is cisplatin or carboplatin plus pemetrexed every 3 weeks for four cycles.');assert.equal(a.source.quoted_by,'server');assert.equal(a.source.checked,true)
  assert.equal(b.located,true,'bold marks do not hide the words');assert.equal(b.source.checked,true);assert.equal(b.source.locator,'Title page');assert.ok(Number.isInteger(b.source.passage))
})

test('the best sentence counts numbers twice',()=>{
  assert.equal(bestSentence('Visits are monthly. Treatment lasts 24 weeks. Follow-up is by telephone.','24 weeks of treatment'),'Treatment lasts 24 weeks.')
})
