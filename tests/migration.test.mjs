// VER-7: a database with 0.1.22 data opens after the migration with the same approvals, files and threads, and each
// document's versions grouped into runs. tests/fixtures/ctis-0.1.22 was made with the 0.1.22 code (branch
// claude/scope-0-2-0): its schema.sql, and every table but the catalog after app/server/examples.mjs plus a Style run past
// open findings (Ignore and continue), a Style revision, an approval, a restore, a new draft after an approval, and an open
// revision request.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {PGlite} from '@electric-sql/pglite'
import {ctis} from '../app/server/store.mjs'
import {publishCatalog} from '../app/server/catalog.mjs'
import {loadCoreCatalogDir} from '../app/server/catalog-files.mjs'
import {migrateRuns,assignRuns} from '../app/server/runs.mjs'
import {people} from '../app/server/examples.mjs'

const fixture=new URL('./fixtures/ctis-0.1.22/',import.meta.url)

async function load022(){
  const pg=new PGlite()
  await pg.exec(await readFile(new URL('schema.sql',fixture),'utf8'))
  const {data,tables,ex101}=JSON.parse(await readFile(new URL('data.json',fixture),'utf8'))
  const value=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===1&&'bytea' in v?'\\x'+Buffer.from(v.bytea,'base64').toString('hex'):v
  for(const t of tables)for(const row of data[t]){
    const r=Object.fromEntries(Object.entries(row).map(([k,v])=>[k,value(v)]))
    await pg.query(`INSERT INTO ctis.${t} OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_record(null::ctis.${t},$1::json)`,[JSON.stringify(r)])
  }
  return {pg,ex101}
}

test('assignRuns: chains from each final version; a shared earlier step stays in its first run; the rest joins a later final or one unfinished run',()=>{
  const v=(step,n,basis,at)=>({step,n,run:null,basis:basis&&{step:basis[0],n:basis[1]},at:'2026-01-0'+at})
  const runs=assignRuns([v('DR',1,null,1),v('QC',1,['DR',1],2),v('ST',1,['QC',1],3),v('ST',2,['QC',1],4),v('DR',2,null,5),v('QC',2,['DR',2],6)],['DR','QC','ST'])
  assert.deepEqual(Object.fromEntries(runs),{'ST|1':1,'QC|1':1,'DR|1':1,'ST|2':2,'DR|2':3,'QC|2':3})
  // An earlier attempt of a step inside a finished run belongs to that run.
  const retried=assignRuns([v('DR',1,null,1),v('QC',1,['DR',1],2),v('QC',2,['DR',1],3),v('ST',1,['QC',2],4)],['DR','QC','ST'])
  assert.deepEqual(Object.fromEntries(retried),{'ST|1':1,'QC|2':1,'DR|1':1,'QC|1':1})
})

test('VER-7: 0.1.22 data opens after the migration with the same approvals, files and threads, grouped into runs',async t=>{
  const {pg,ex101}=await load022();t.after(()=>pg.close())
  const rows=async(sql,p)=>(await pg.query(sql,p)).rows
  const before={
    approvals:await rows('SELECT a.document_id,a.step_id,a.version_n,v.file_id FROM ctis.approval a JOIN ctis.version v USING(project_id,document_id) WHERE v.step_id=a.step_id AND v.n=a.version_n ORDER BY a.id'),
    threads:await rows('SELECT id,status,document_id,step_id,number FROM ctis.thread ORDER BY id'),
    files:await rows('SELECT id,sha256 FROM ctis.file ORDER BY id'),
    versions:await rows('SELECT project_id,document_id,step_id,n,file_id FROM ctis.version ORDER BY 1,2,3,4')
  }
  const schema=await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8')
  await pg.exec(schema);await pg.exec(schema)
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  const first=await db.transaction(q=>migrateRuns(q))
  assert.equal(first.versions,before.versions.length,'every version gets its run')
  assert.deepEqual(await db.transaction(q=>migrateRuns(q)),{projects:0,versions:0},'safe to run again')
  assert.equal((await rows('SELECT count(*)::int AS n FROM ctis.version WHERE run IS NULL'))[0].n,0)
  assert.equal((await rows('SELECT count(*)::int AS n FROM ctis.thread WHERE run IS NULL'))[0].n,0,'threads move with the run of their version')

  // Nothing else changed: approvals point at the same versions and files; threads, files and versions are all there.
  assert.deepEqual(await rows('SELECT a.document_id,a.step_id,a.version_n,v.file_id FROM ctis.approval a JOIN ctis.version v USING(project_id,document_id) WHERE v.step_id=a.step_id AND v.n=a.version_n ORDER BY a.id'),before.approvals)
  assert.deepEqual(await rows('SELECT id,status,document_id,step_id,number FROM ctis.thread ORDER BY id'),before.threads)
  assert.deepEqual(await rows('SELECT id,sha256 FROM ctis.file ORDER BY id'),before.files)
  assert.deepEqual(await rows('SELECT project_id,document_id,step_id,n,file_id FROM ctis.version ORDER BY 1,2,3,4'),before.versions)

  // The runs of EX-101.
  const runs=Object.fromEntries((await rows("SELECT document_id,string_agg(step_id||n||':'||run,' ' ORDER BY created_at,step_id,n) AS r FROM ctis.version WHERE project_id=$1 GROUP BY 1",[ex101])).map(x=>[x.document_id,x.r]))
  assert.equal(runs.D04,'DR1:1 QC1:1 ST1:1 ST2:2 ST3:3','Style v1 ends run 1; the Style revision and the restore are runs of their own')
  assert.equal(runs.D01,'DR1:1 QC1:1 DR2:2','a draft after the final version is an unfinished run')
  assert.equal(runs.D02,'DR1:1 CL1:1','the supplied file and its Checklist are one run')

  // The new code opens it.
  await publishCatalog(db,await loadCoreCatalogDir(fileURLToPath(new URL('../catalog',import.meta.url))))
  const store=ctis(db),alex=people.alex
  const plan=await store(alex,{op:'project.read',project:ex101,input:{}})
  const doc=id=>plan.documents.find(d=>d.id===id)
  assert.deepEqual([doc('D02').final.status,doc('D02').redaction.status],['approved','done'],'the supplied protocol stays approved and its redaction done')
  assert.equal(doc('D03').final.status,'held_outside')
  assert.equal(doc('D06').final.status,'to_be_supplied')
  assert.deepEqual([doc('D04').final.status,doc('D04').final.run],['ready_for_review',3],'the restored Style v1 is v3, ready for review')
  assert.deepEqual([doc('D01').final.status,doc('D01').final.version,doc('D01').final.run],['paused',1,1],'v1 is shown while run 2 waits to be continued')
  assert.ok(plan.documents.every(d=>d.cells.every(c=>!['waiting','action_required'].includes(c.status))),'no Waiting or Action required (BOARD-1)')
  assert.equal(plan.next.deliverable,'D01-QC','the unfinished run is continued first')
  // Files are still served.
  const file=await store(alex,{op:'version.file',project:ex101,input:{deliverable:'D02-DR'}})
  assert.ok(file.content_base64.length>100)
  // Threads are read from the same deliverables.
  const qc=await store(alex,{op:'deliverable.read',project:ex101,input:{deliverable:'D04-QC'}})
  assert.ok(qc.threads.some(x=>x.kind==='comment'&&x.actor_name==='Sofia Ruiz'))
  const history=await store(alex,{op:'document.history',project:ex101,input:{document:'D04'}})
  assert.deepEqual(history.runs.map(r=>r.version),['v3','v2','v1'])
  assert.deepEqual(history.runs.at(-1).checkpoints.map(c=>c.label),['v1·draft','v1·source-qc','v1·style'])
})

test('scripts/migrate-runs.mjs: a dry run reports the runs and changes nothing; --apply keeps them',async t=>{
  const {pg}=await load022();t.after(()=>pg.close())
  await pg.exec(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8'))
  const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
  const {migrate}=await import('../scripts/migrate-runs.mjs')
  const dry=await migrate(db)
  assert.equal(dry.applied,false);assert.ok(dry.versions>0);assert.deepEqual(dry.without_run,{versions:0,threads:0})
  assert.ok(dry.documents.some(d=>d.document_id==='D04'&&/ST n3 → v3/.test(d.checkpoints)))
  assert.ok(dry.approvals.every(a=>a.run!=null&&a.file_id!==undefined))
  assert.ok((await pg.query('SELECT count(*)::int AS n FROM ctis.version WHERE run IS NULL')).rows[0].n>0,'rolled back')
  const applied=await migrate(db,{apply:true})
  assert.equal(applied.versions,dry.versions)
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM ctis.version WHERE run IS NULL')).rows[0].n,0)
})
