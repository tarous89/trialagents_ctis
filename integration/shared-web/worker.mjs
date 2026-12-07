// TrialAgents CTIS background work in the shared service: apply the schema, group older versions into runs, publish the
// catalog, deliver email.
// Intel's scripts/service-workers.mjs runs it as a worker thread beside the Pipeline and Outsource loops (one process
// for the three, to fit the shared 512 MiB service); it restarts 15 s after it exits.
import {readFile} from 'node:fs/promises'
import {Worker,workerData} from 'node:worker_threads'
import {fileURLToPath} from 'node:url'
import postgres from 'postgres'
import {deliverMail,renderMail} from '../app/lib/ctis/app/server/mail.mjs'
import {publishCatalogDir} from '../app/lib/ctis/app/server/catalog-files.mjs'
import {postgresStore} from '../app/lib/ctis/app/server/pg.mjs'
import {migrateRuns} from '../app/lib/ctis/app/server/runs.mjs'

const sql=postgres(process.env.DATABASE_URL,{max:1})
// JSON is sent and read as text (pg.mjs); without it the catalog was stored double-encoded.
const db=postgresStore(sql)
const lib=new URL('../app/lib/ctis/',import.meta.url)
// Schema and catalog run in a short-lived thread of their own: reading a changed catalog takes about 140 MB, which
// V8 would otherwise keep for the life of the email loop; a thread's memory is returned when it ends.
if(workerData?.ctisStart){
  try{
    await sql.begin(async tx=>{
      await tx`SELECT pg_advisory_xact_lock(hashtext('ctis.schema.v1'))`
      await tx.unsafe(await readFile(new URL('app/server/schema.sql',lib),'utf8')).simple()
    })
    // VER-7: versions saved before runs get theirs (only rows whose run is NULL; nothing to do once done).
    const runs=await db.transaction(async q=>{await q("SELECT pg_advisory_xact_lock(hashtext('ctis.schema.v1'))");return migrateRuns(q)})
    if(runs.versions)console.log('ctis_runs_migrated',runs.projects,'projects',runs.versions,'versions')
    // Reads and parses catalog/ only when its files (or the code that parses them) changed since the latest release.
    const release=await publishCatalogDir(db,fileURLToPath(new URL('catalog',lib)),{sha:process.env.RENDER_GIT_COMMIT??''})
    console.log('ctis_catalog_release',release.release,release.published?'published':release.read?'unchanged':'unchanged_not_read')
  }catch(e){console.error('ctis_start_failed',e.message);await sql.end();process.exit(1)}
  await sql.end();process.exit(0)
}
const started=await new Promise(resolve=>{
  const start=new Worker(new URL(import.meta.url),{workerData:{ctisStart:true}})
  start.once('error',e=>{console.error('ctis_start_failed',e?.message);resolve(false)})
  start.once('exit',code=>resolve(code===0))
})
if(!started){await sql.end();process.exit(1)}
const from=process.env.CTIS_MAIL_FROM||'TrialAgents CTIS <no-reply@trialagents.com>'
while(true){
  try{await deliverMail(db,async job=>{
    // Plain text and HTML of the same message (mail.mjs renderMail).
    const {subject,text,html}=renderMail(job)
    const res=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'ctis/'+job.id},
      body:JSON.stringify({from,to:[job.recipient],subject,text,html}),signal:AbortSignal.timeout(10000)})
    if(!res.ok)throw new Error('Mail unavailable')
  })}catch{console.error('ctis_mail_retry_scheduled')}
  await new Promise(r=>setTimeout(r,15000))
}
