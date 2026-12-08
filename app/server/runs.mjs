// Runs (docs/scope-single-final-deliverable.md §1 and §4). A run takes one document through all its applicable steps; the
// step versions it saves are its checkpoints and carry its number. The user sees vN, the run number (VER-1).

// VER-7: group a document's existing step versions into runs. Following basis back from each version of the last
// applicable step, oldest first, gives one run each; a version already in an earlier run stays there (a later run that
// re-ran only its last steps shares the earlier steps). A version no chain reaches belongs to the run of the first final
// version saved after it (an earlier attempt within that run), or, if none came after it, to one unfinished run.
// versions: [{step, n, run, basis:{step,n}|null, at}], steps: applicable step ids in plan order.
// Returns Map 'step|n' -> run for every version; runs already stored are kept.
export function assignRuns(versions,steps){
  const key=(s,n)=>s+'|'+n,by=new Map(versions.map(v=>[key(v.step,v.n),v])),out=new Map()
  for(const v of versions)if(v.run!=null)out.set(key(v.step,v.n),v.run)
  let next=Math.max(0,...versions.map(v=>v.run??0))
  const last=steps.at(-1)
  const finals=versions.filter(v=>v.step===last&&v.run==null).sort((a,b)=>a.n-b.n)
  for(const f of finals){
    const run=++next
    for(let v=f,guard=0;v&&guard<100;guard++){
      if(out.has(key(v.step,v.n)))break
      out.set(key(v.step,v.n),run)
      v=v.basis?by.get(key(v.basis.step,v.basis.n)):null
    }
  }
  const time=v=>new Date(v.at??0).getTime()
  const done=versions.filter(v=>v.step===last).sort((a,b)=>time(a)-time(b)||a.n-b.n)
  let unfinished=null
  for(const v of versions.filter(x=>!out.has(key(x.step,x.n))).sort((a,b)=>time(a)-time(b)||a.n-b.n)){
    const after=done.find(f=>time(f)>=time(v))
    if(after)out.set(key(v.step,v.n),out.get(key(after.step,after.n)))
    else out.set(key(v.step,v.n),unfinished??=++next)
  }
  return out
}

// The steps that apply to a document, as status.mjs counts them, from rows of ctis.step and ctis.cell_na.
const applicableIds=(steps,na,documentId)=>steps.filter(s=>!s.paused&&!s.removed_at&&s.performer!=='person'&&!na.has(documentId+'|'+s.id)).map(s=>s.id)

// VER-7: give every version saved before runs existed its run, then the threads and open revision requests theirs.
// Safe to run again: only rows whose run is NULL change. Approvals keep pointing at the same (step, n), so at the same
// file. Run by the worker after schema.sql (integration/shared-web/worker.mjs) and by scripts/migrate-runs.mjs.
export async function migrateRuns(q){
  const projects=await q('SELECT DISTINCT project_id FROM ctis.version WHERE run IS NULL')
  let versions=0
  for(const {project_id:pid} of projects){
    const steps=await q('SELECT id,position,paused,removed_at FROM ctis.step WHERE project_id=$1 ORDER BY position',[pid])
    const na=new Set((await q('SELECT document_id,step_id FROM ctis.cell_na WHERE project_id=$1',[pid])).map(r=>r.document_id+'|'+r.step_id))
    const rows=await q('SELECT document_id,step_id,n,run,basis,created_at FROM ctis.version WHERE project_id=$1 ORDER BY document_id,created_at,n',[pid])
    const byDoc=new Map()
    for(const r of rows){if(!byDoc.has(r.document_id))byDoc.set(r.document_id,[]);byDoc.get(r.document_id).push({step:r.step_id,n:r.n,run:r.run,basis:r.basis,at:r.created_at})}
    for(const [doc,list] of byDoc){
      if(!list.some(v=>v.run==null))continue
      let steps_=applicableIds(steps,na,doc)
      // A step no longer in the plan still has versions: order them by the plan's positions all the same.
      if(!list.some(v=>v.step===steps_.at(-1)))steps_=steps.map(s=>s.id).filter(id=>list.some(v=>v.step===id))
      for(const [k,run] of assignRuns(list,steps_)){
        const [step,n]=k.split('|')
        if(list.find(v=>v.step===step&&v.n===+n).run!=null)continue
        await q('UPDATE ctis.version SET run=$4 WHERE project_id=$1 AND document_id=$2 AND step_id=$3 AND n=$5 AND run IS NULL',[pid,doc,step,run,+n]);versions++
      }
    }
  }
  // Threads move to the document with the run of the version they were on.
  await q(`UPDATE ctis.thread t SET run=v.run FROM ctis.version v WHERE t.run IS NULL AND v.project_id=t.project_id
    AND v.document_id=t.document_id AND v.step_id=t.step_id AND v.n=t.version_n AND v.run IS NOT NULL`)
  await q(`UPDATE ctis.revision_request r SET run=v.run FROM ctis.version v WHERE r.run IS NULL AND v.project_id=r.project_id
    AND v.document_id=r.document_id AND v.step_id=r.step_id AND v.n=r.version_n AND v.run IS NOT NULL`)
  return {projects:projects.length,versions}
}
