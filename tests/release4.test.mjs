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
