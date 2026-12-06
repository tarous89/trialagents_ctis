import {cell} from './status.mjs'

// Load everything the status rules need for one project, in a fixed number of queries.
export async function loadBoard(q,project){
  const id=project.id
  const [documents,steps,na,current,issues,continued,approvals,redactions,files,deviations,revisions]=await Promise.all([
    q('SELECT id,name,part,country,language,variant,code,filename,position,catalog,population,based_on,supplied,redact FROM ctis.document WHERE project_id=$1 AND removed_at IS NULL ORDER BY position',[id]),
    q('SELECT id,type,name,instruction,position,paused FROM ctis.step WHERE project_id=$1 AND removed_at IS NULL ORDER BY position',[id]),
    q('SELECT document_id,step_id FROM ctis.cell_na WHERE project_id=$1',[id]),
    q('SELECT DISTINCT ON (document_id,step_id) document_id,step_id,n,basis,reference,supplied,created_at,source FROM ctis.version WHERE project_id=$1 ORDER BY document_id,step_id,n DESC',[id]),
    // Only Input required items (and people's comments) hold a step; flagged ones are counted for display.
    q("SELECT document_id,step_id,count(*) FILTER (WHERE severity='input_required')::int AS open,count(*) FILTER (WHERE severity='flagged')::int AS flagged FROM ctis.thread WHERE project_id=$1 AND status='open' GROUP BY 1,2",[id]),
    q('SELECT document_id,step_id,version_n FROM ctis.continued WHERE project_id=$1',[id]),
    q('SELECT document_id,step_id,version_n FROM ctis.approval WHERE project_id=$1 ORDER BY id',[id]),
    q(`SELECT DISTINCT ON (r.document_id) r.document_id,r.n,r.step_id,r.version_n,r.method,f.name AS file_name,f.mime AS file_mime
      FROM ctis.redaction r LEFT JOIN ctis.file f ON f.id=r.file_id WHERE r.project_id=$1 ORDER BY r.document_id,r.n DESC`,[id]),
    // The kind of file each version has (PDF or Word), for final document names.
    q('SELECT v.document_id,v.step_id,v.n,f.mime FROM ctis.version v JOIN ctis.file f ON f.id=v.file_id WHERE v.project_id=$1',[id]),
    q('SELECT DISTINCT ON (document_id) document_id,n,step_id,version_n FROM ctis.deviation WHERE project_id=$1 ORDER BY document_id,n DESC',[id]),
    // Revisions the user asked for from the view, oldest first: the run picks them up before anything else.
    q("SELECT document_id,step_id,version_n,requested_name,created_at FROM ctis.revision_request WHERE project_id=$1 AND status='requested' ORDER BY id",[id])
  ])
  const approvalMap=new Map()
  for(const a of approvals){if(!approvalMap.has(a.document_id))approvalMap.set(a.document_id,[]);approvalMap.get(a.document_id).push({step:a.step_id,n:a.version_n})}
  return {
    documents,steps,countries:project.countries,planning:project.planning??{},
    na:new Set(na.map(r=>cell(r.document_id,r.step_id))),
    current:new Map(current.map(r=>[cell(r.document_id,r.step_id),{n:r.n,basis:r.basis,reference:r.reference,supplied:r.supplied,at:r.created_at,source:r.source}])),
    redactions:new Map(redactions.map(r=>[r.document_id,r])),
    deviations:new Map(deviations.map(r=>[r.document_id,r])),
    files:new Map(files.map(r=>[cell(r.document_id,r.step_id)+'|'+r.n,r.mime])),
    issues:new Map(issues.filter(r=>r.open).map(r=>[cell(r.document_id,r.step_id),r.open])),
    flagged:new Map(issues.filter(r=>r.flagged).map(r=>[cell(r.document_id,r.step_id),r.flagged])),
    continued:new Map(continued.map(r=>[cell(r.document_id,r.step_id),r.version_n])),
    revisions:revisions.map(r=>({document:r.document_id,step:r.step_id,n:r.version_n,by:r.requested_name,at:r.created_at})),
    approvals:approvalMap
  }
}

// The part of a board a grantee may see: only shared documents, and only shared steps of them.
export function visibleBoard(board,a){
  if(a.owner||a.grants.some(g=>g.scope==='project'))return board
  return {...board,documents:board.documents.filter(d=>a.canSeeDocument(d.id))}
}

// Sources and templates for one document: the project list, plus additions, minus removals.
export async function effectiveResources(q,projectId,documentId){
  return q(`SELECT r.id,r.category,r.name,r.type,r.version,r.doc_date,r.file_mode FROM ctis.resource r
    WHERE (r.id IN (SELECT resource_id FROM ctis.project_resource WHERE project_id=$1)
        OR r.id IN (SELECT resource_id FROM ctis.document_resource_override WHERE project_id=$1 AND document_id=$2 AND op='add'))
      AND r.id NOT IN (SELECT resource_id FROM ctis.document_resource_override WHERE project_id=$1 AND document_id=$2 AND op='remove')
    ORDER BY r.category,r.name`,[projectId,documentId])
}
