// VER-7: group versions saved before runs into runs, and report what changed. The worker does the same after schema.sql
// on every start (integration/shared-web/worker.mjs); this script is for checking it on a copy of production data first.
//
//   DATABASE_URL=postgres://… node scripts/migrate-runs.mjs            # dry run: migrate inside a transaction, report, roll back
//   DATABASE_URL=postgres://… node scripts/migrate-runs.mjs --apply    # keep the result
//
// Needs the `postgres` package (the shared web service has it). Never point it at production without --dry-run first.
import {readFile} from 'node:fs/promises'
import {migrateRuns} from '../app/server/runs.mjs'

// What a person checks after the migration: per document, its runs (vN) and their checkpoints, the approvals with the
// run they point at, and anything left without a run.
export async function report(q){
  const docs=await q(`SELECT v.project_id,p.name AS project,v.document_id,count(*)::int AS versions,count(DISTINCT v.run)::int AS runs,
      string_agg(v.step_id||' n'||v.n||' → v'||coalesce(v.run::text,'?'),', ' ORDER BY v.created_at,v.step_id,v.n) AS checkpoints
    FROM ctis.version v JOIN ctis.project p ON p.id=v.project_id GROUP BY 1,2,3 ORDER BY 2,3`)
  const approvals=await q(`SELECT a.project_id,a.document_id,a.step_id,a.version_n,v.run,v.file_id FROM ctis.approval a
    LEFT JOIN ctis.version v ON v.project_id=a.project_id AND v.document_id=a.document_id AND v.step_id=a.step_id AND v.n=a.version_n ORDER BY a.id`)
  const [left]=await q(`SELECT (SELECT count(*) FROM ctis.version WHERE run IS NULL)::int AS versions,(SELECT count(*) FROM ctis.thread WHERE run IS NULL)::int AS threads`)
  return {documents:docs,approvals,without_run:left}
}

export async function migrate(db,{apply=false}={}){
  let out
  try{
    await db.transaction(async q=>{
      await q("SELECT pg_advisory_xact_lock(hashtext('ctis.schema.v1'))")
      const migrated=await migrateRuns(q)
      out={applied:apply,...migrated,...await report(q)}
      if(!apply)throw Object.assign(new Error('dry run'),{dryRun:true})
    })
  }catch(e){if(!e.dryRun)throw e}
  return out
}

if(import.meta.url===`file://${process.argv[1]}`){
  const {default:postgres}=await import('postgres')
  const {postgresStore}=await import('../app/server/pg.mjs')
  const sql=postgres(process.env.DATABASE_URL,{max:1})
  try{
    const apply=process.argv.includes('--apply')
    // The schema first (additive and safe to rerun), as the worker does.
    if(apply)await sql.begin(async tx=>{await tx`SELECT pg_advisory_xact_lock(hashtext('ctis.schema.v1'))`;await tx.unsafe(await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8')).simple()})
    console.log(JSON.stringify(await migrate(postgresStore(sql),{apply}),null,1))
  }finally{await sql.end()}
}
