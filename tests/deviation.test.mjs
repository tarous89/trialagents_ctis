// Checklist results kept apart from the document, references of the same population, language check, and the
// deviation statement where the content template is a required national template (docs/TECHNICAL.md §12).
import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {buildCatalog,publishCatalog} from '../app/server/catalog.mjs'
import {readCoreCatalogDir} from '../app/server/catalog-files.mjs'

const pg=new PGlite()
const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
const run=ctis(db)
const owner={id:'u:owner',email:'owner@example.org',firstName:'Alex',lastName:'Morgan'}
let project,revision
const w=(op,input={},extra={})=>({op,project,input,requestId:randomUUID(),revision,...extra})
const r=(op,input={})=>({op,project,input})
const err=(status,re)=>e=>e.status===status&&(!re||re.test(e.message))
const doc=text=>({title:'',sections:[{id:'S01',heading:'Ablauf',blocks:[{type:'paragraph',text}]}]})
const md=(h,b='')=>'---\n'+h.trim()+'\n---\n'+b

before(async()=>{
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const core=await readCoreCatalogDir(new URL('../catalog',import.meta.url).pathname)
  const built=await buildCatalog([...core,
    {path:'planning/DE.md',text:md(`id: DE
name: Germany
part: II
country: DE
version: '1.0'
effective: '2026-01-01'
use_when: Germany.
documents:
- code: L1_SIS-ICF
  name: SIS and ICF
  variants: [adults]
  required: always
  languages: [de]
  per: population`)},
    {path:'planning/BE.md',text:md(`id: BE
name: Belgium
part: II
country: BE
version: '1.0'
effective: '2026-01-01'
use_when: Belgium.
documents:
- code: L1_SIS-ICF
  name: SIS and ICF
  variants: [adults]
  required: always
  languages: [fr, nl]
  per: population`)},
    {path:'content/L1_SIS-ICF_adults_DE.md',text:md(`id: L1_SIS-ICF_adults_DE
name: AKEK model text, adults
code: L1_SIS-ICF
variant: adults
part: II
countries: [DE]
version: '09/2026'
effective: '2026-01-01'
use_when: Adults in Germany.
national_template:
  name: AKEK Mustertext Erwachsene
  version: 22.09.2026
  authority: Arbeitskreis Medizinischer Ethik-Kommissionen
  rule: Richtlinie ICF §3(5)`,'## S01 · Ablauf\nFill: study\n\n## Checklist\n- C01 Ablauf beschrieben.\n')}])
  assert.deepEqual(built.errors,[]);await publishCatalog(db,built)
})
after(()=>pg.close())

test('plan: a reference of another population is refused; languages the country lists are checked',async()=>{
  project=(await run(owner,{op:'project.create',requestId:randomUUID(),input:{code:'DV-1',name:'DV-1',countries:['DE','BE']}},'Claude')).project.id;revision=0
  const planning={populations:[{id:'adults',label:'Adults'},{id:'elderly',label:'Elderly'}]}
  const d=(id,country,language,population,extra={})=>({id,name:'SIS '+country+' '+population,part:'II',country,language,code:'L1_SIS-ICF',variant:'adults',filename:'DV_'+id,population,...extra})
  await assert.rejects(run(owner,w('plan.save',{planning,steps:[{type:'draft'},{type:'checklist'}],documents:[d('D01','DE','de','adults'),d('D02','BE','fr','elderly',{based_on:'D01'})]}),'Claude'),err(400,/same population/))
  const saved=await run(owner,w('plan.save',{planning,steps:[{type:'draft'},{type:'checklist'}],documents:[d('D01','DE','de','adults'),d('D02','BE','fr','adults',{based_on:'D01'})]}),'Claude')
  revision=saved.project.revision
  assert.deepEqual(saved.language_check,[{country:'BE',code:'L1_SIS-ICF',variant:'adults',population:'adults',planned:['fr'],listed:['fr','nl'],missing:['nl']}])
  assert.equal(saved.documents.find(x=>x.id==='D01').deviation.status,'after_final','a national template needs a deviation statement')
  assert.equal(saved.documents.find(x=>x.id==='D02').deviation,null)
})

test('the Checklist saves the corrected document and keeps its results apart; the deviation statement follows the final document',async()=>{
  await run(owner,w('version.save',{deliverable:'D01-DR',base:0,content:doc('Sie kommen 4-mal.')}),'Claude')
  await run(owner,w('version.save',{deliverable:'D01-CL',base:0,content:doc('Sie kommen 5-mal.'),checks:[{id:'C01',result:'fixed',note:'Visit count corrected to the protocol (5).'},{id:'P02',result:'passed'}]}),'Claude')
  const read=await run(owner,r('deliverable.read',{deliverable:'D01-CL'}))
  assert.deepEqual(read.version.checks.map(c=>c.id+':'+c.result),['C01:fixed','P02:passed'])
  assert.doesNotMatch(JSON.stringify(read.version.content),/C01|CHECKLIST/)
  await assert.rejects(run(owner,r('deviation.context',{document:'D01'})),err(409,/Approve the final document/))
  await run(owner,w('approval.create',{deliverable:'D01-CL',n:1}),'web')
  let plan=await run(owner,r('project.read'));assert.equal(plan.documents.find(x=>x.id==='D01').deviation.status,'ready')
  const ctx=await run(owner,r('deviation.context',{document:'D01'}))
  assert.equal(ctx.national_template.name,'AKEK Mustertext Erwachsene');assert.match(JSON.stringify(ctx.content),/5-mal/)
  await assert.rejects(run(owner,r('deviation.context',{document:'D02'})),err(409,/national template/))
  const s=await run(owner,w('deviation.save',{document:'D01',deviations:[{section:'S01',template_text:'[Ablauf]',change:'Telefonvisite ergänzt',reason:'Protokoll 6.2'}]}),'Claude')
  assert.equal(s.deviations,1);assert.equal(s.file,'DV_D01_deviations_v1.docx','a Word file in the default layout')
  plan=await run(owner,r('project.read'));assert.deepEqual(plan.documents.find(x=>x.id==='D01').deviation,{status:'done',n:1,version:1})
  const f=await run(owner,r('deviation.file',{document:'D01'}));assert.ok(f.content_base64.length>100)
  const pkg=await run(owner,r('export.package'));assert.ok(pkg.files.some(x=>/_deviations_v1/.test(x.name)))
})

test('TrialAgents AI raises findings only where a person must act; general comments are refused',async()=>{
  await assert.rejects(run(owner,w('version.save',{deliverable:'D02-DR',base:0,content:doc('Texte.'),findings:[{category:'comment',text:'Wording could be smoother.'}]}),'Claude'),err(400,/only for what a person must act on/))
  const ok=await run(owner,w('version.save',{deliverable:'D02-DR',base:0,content:doc('Texte.'),note:'Corrected the visit count.',findings:[{category:'missing',text:'Site phone number for the contact section is in no source: please supply it.',section:'S01'}]}),'Claude')
  assert.equal(ok.findings.length,1)
})
