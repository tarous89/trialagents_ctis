import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cell,documentStatuses,finalStatus,nextStep,canApprove,orderedDocuments,runInfo,NOT_STARTED,RUNNING,DONE,NOT_APPLICABLE,APPROVED,READY_FOR_REVIEW,
  PAUSED,FAILED,REVISION_RUNNING,REVISION_REQUESTED,TO_BE_SUPPLIED,SUPPLIED,NEEDS_SOURCE,NOT_REQUIRED,PAUSE_MS} from '../app/server/status.mjs'

// Rewritten for runs (scope-single-final-deliverable, BOARD-1, RUN-2, VER-1, VER-6): a document's step versions are
// grouped into runs, nothing stops a run, and the final column shows the latest complete run.
const steps=[{id:'DR',position:0},{id:'CL',position:1},{id:'QC',position:2},{id:'ST',position:3}]
const now=Date.parse('2026-12-01T12:00:00Z')
// runs: {D01:[['DR','CL','QC','ST'],['DR']]} -> run 1 has all four steps, run 2 only DR.
function board({documents,na=[],runs={},issues={},approvals={},paused=[],revisions=[],runState={}}={}){
  const versions=new Map(),current=new Map()
  for(const [doc,list] of Object.entries(runs)){
    const n={},out=[]
    list.forEach((stepsOfRun,i)=>{for(const s of stepsOfRun){n[s]=(n[s]??0)+1;out.push({step:s,n:n[s],run:i+1});current.set(cell(doc,s),{n:n[s],run:i+1})}})
    versions.set(doc,out)
  }
  return {
    documents:documents??[{id:'D01',part:'I',country:'EU',position:0},{id:'D04',part:'II',country:'DE',position:1},{id:'D07',part:'II',country:'ES',position:2}],
    steps:steps.map(s=>({...s,paused:paused.includes(s.id)})),countries:['DE','ES'],
    na:new Set(na),current,versions,issues:new Map(Object.entries(issues)),flagged:new Map(),
    approvals:new Map(Object.entries(approvals)),revisions,runState:new Map(Object.entries(runState)),redactions:new Map(),now
  }
}
const all=['DR','CL','QC','ST']
const st=(b,doc)=>documentStatuses(b,doc).map(x=>x.status)
const at=ms=>new Date(now-ms).toISOString()

test('steps of a run are done up to the furthest saved step; a fresh run state shows the step running',()=>{
  assert.deepEqual(st(board(),'D01'),[NOT_STARTED,NOT_STARTED,NOT_STARTED,NOT_STARTED])
  assert.deepEqual(st(board({runs:{D01:[['DR','CL']]}}),'D01'),[DONE,DONE,NOT_STARTED,NOT_STARTED])
  const b=board({runs:{D01:[['DR','CL']]},runState:{D01:{run:1,step_id:'QC',at:at(60000)}}})
  assert.deepEqual(st(b,'D01'),[DONE,DONE,RUNNING,NOT_STARTED])
  assert.equal(finalStatus(b,'D01').status,RUNNING)
})

test('RUN-2: open blocking comments do not stop a run; the document is ready for review with their count',()=>{
  const b=board({runs:{D01:[all],D04:[['DR']]},issues:{[cell('D01','CL')]:2}})
  assert.deepEqual(st(b,'D01'),[DONE,DONE,DONE,DONE])
  const f=finalStatus(b,'D01')
  assert.equal(f.status,READY_FOR_REVIEW);assert.equal(f.blocking,2);assert.equal(f.run,1)
  // A document with blocking findings at Draft is still continued.
  const mid=board({runs:{D01:[['DR']]},issues:{[cell('D01','DR')]:1}})
  assert.equal(nextStep(mid).deliverable,'D01-CL')
})

test('RUN-7: a run without a save for 10 minutes is paused; three refusals make it failed',()=>{
  const stale=board({runs:{D01:[['DR']]},runState:{D01:{run:1,step_id:'CL',at:at(PAUSE_MS+1000)}}})
  assert.equal(finalStatus(stale,'D01').status,PAUSED)
  const none=board({runs:{D01:[['DR']]}})
  assert.equal(finalStatus(none,'D01').status,PAUSED)
  const failed=board({runs:{D01:[['DR']]},runState:{D01:{run:1,step_id:'CL',at:at(1000),failed:true,refused:3,reason:'bad'}}})
  assert.deepEqual([finalStatus(failed,'D01').status,finalStatus(failed,'D01').reason],[FAILED,'bad'])
  // A failed run is not resumed by the loop until Continue clears it; it is listed in the stop summary.
  const n=nextStep(board({documents:[{id:'D01',part:'I',country:'EU',position:0}],runs:{D01:[['DR']]},runState:{D01:{run:1,step_id:'CL',at:at(1000),failed:true,reason:'bad'}}}))
  assert.equal(n.stop,true);assert.deepEqual(n.summary.failed,[{document:'D01',deliverable:'D01-CL',reason:'bad'}])
})

test('VER-1, BOARD-4: a revision is a new run; the final column shows Revision running and keeps the previous version',()=>{
  const b=board({runs:{D01:[all,['DR','CL']]},runState:{D01:{run:2,step_id:'QC',at:at(1000)}}})
  const info=runInfo(b,'D01')
  assert.deepEqual([info.latest,info.complete,info.inProgress,info.next],[2,1,true,'QC'])
  const f=finalStatus(b,'D01')
  assert.equal(f.status,REVISION_RUNNING);assert.equal(f.run,1);assert.equal(f.version,1);assert.deepEqual(f.running.run,2)
  // Step cells show the running run.
  assert.deepEqual(documentStatuses(b,'D01').map(x=>[x.status,x.run]),[[DONE,2],[DONE,2],[RUNNING,null],[NOT_STARTED,null]])
})

test('VER-6: no cascade; within a document "source changed" no longer occurs',()=>{
  const b=board({runs:{D01:[all,['DR']]}})
  assert.ok(documentStatuses(b,'D01').every(s=>!s.sourceChanged))
})

test('paused and not applicable steps are skipped; the last applicable step is the final document',()=>{
  const b=board({runs:{D04:[['DR','CL','QC']]},na:[cell('D04','ST')]})
  assert.deepEqual(st(b,'D04'),[DONE,DONE,DONE,NOT_APPLICABLE])
  const f=finalStatus(b,'D04')
  assert.deepEqual([f.status,f.step,f.version,f.run],[READY_FOR_REVIEW,'QC',1,1])
  const p=board({runs:{D01:[['DR','QC']]},paused:['CL','ST']})
  assert.deepEqual(st(p,'D01'),[DONE,NOT_APPLICABLE,DONE,NOT_APPLICABLE])
})

test('approval binds to the final version; open blocking comments do not prevent it; a newer version keeps the approval shown',()=>{
  const b=board({runs:{D01:[all]},issues:{[cell('D01','ST')]:1}})
  assert.equal(canApprove(b,'D01','QC',1),'Only the final version of a document can be approved')
  assert.equal(canApprove(b,'D01','ST',2),'Only the current version can be approved')
  assert.equal(canApprove(b,'D01','ST',1),null)
  const running=board({runs:{D01:[all,['DR']]},approvals:{D01:[{step:'ST',n:1}]},runState:{D01:{run:2,step_id:'CL',at:at(1000)}}})
  assert.match(canApprove(running,'D01','ST',1),/being made/)
  assert.equal(finalStatus(board({runs:{D01:[all]},approvals:{D01:[{step:'ST',n:1}]}}),'D01').status,APPROVED)
})

test('BOARD-1, BOARD-5, BOARD-6: supplied documents never wait; to be supplied, supplied; not required',()=>{
  const documents=[{id:'D02',part:'I',country:'EU',position:0,supplied:true},{id:'D05',part:'II',country:'DE',position:1,based_on:'D02'},{id:'D06',part:'I',country:'EU',position:2,not_required:'Not needed for this trial'}]
  const b=board({documents})
  assert.deepEqual(st(b,'D02'),[NOT_STARTED,NOT_APPLICABLE,NOT_APPLICABLE,NOT_APPLICABLE])
  assert.equal(finalStatus(b,'D02').status,TO_BE_SUPPLIED)
  assert.deepEqual(finalStatus(b,'D06'),{status:NOT_REQUIRED,reason:'Not needed for this trial',step:null})
  // RUN-12: a document whose required source is still to be supplied does not start.
  assert.deepEqual(finalStatus(b,'D05'),{status:NEEDS_SOURCE,step:'ST',source:'D02'})
  const n=nextStep(b)
  assert.equal(n.stop,true);assert.deepEqual(n.summary.needsSource,[{document:'D05',source:'D02'}]);assert.deepEqual(n.summary.toBeSupplied,['D02'])
  const supplied=board({documents,runs:{D02:[['DR']]}})
  assert.equal(finalStatus(supplied,'D02').status,SUPPLIED)
  assert.equal(nextStep(supplied).deliverable,'D05-DR')
})

test('order is Part I first, then countries in project order, then position',()=>{
  const b=board({documents:[{id:'D09',part:'II',country:'ES',position:0},{id:'D02',part:'II',country:'DE',position:5},{id:'D05',part:'I',country:'EU',position:9},{id:'D03',part:'II',country:'FR',position:1}]})
  assert.deepEqual(orderedDocuments(b).map(d=>d.id),['D05','D02','D09','D03'])
})

test('RUN-1, RUN-5: one document at a time; the loop resumes after the latest checkpoint',()=>{
  assert.deepEqual(nextStep(board()),{deliverable:'D01-DR',document:'D01',step:'DR',run:1})
  assert.deepEqual(nextStep(board({runs:{D01:[['DR','CL']]}})),{deliverable:'D01-QC',document:'D01',step:'QC',run:1})
  // A later document mid-run finishes before the next new one starts.
  assert.equal(nextStep(board({runs:{D01:[all],D07:[['DR']]}})).deliverable,'D07-CL')
})

test('RUN-17: a revision comes before the next new document, but not between two steps of a document mid-run',()=>{
  const revisions=[{document:'D01',step:'ST',n:1,run:1}]
  assert.deepEqual(nextStep(board({runs:{D01:[all]},revisions})),{deliverable:'D01-DR',document:'D01',step:'DR',revise:true,run:2})
  assert.equal(finalStatus(board({runs:{D01:[all]},revisions}),'D01').status,REVISION_REQUESTED)
  const mid=board({runs:{D01:[all],D04:[['DR','CL']]},revisions})
  assert.equal(nextStep(mid).deliverable,'D04-QC')
})

test('the loop stops when every document is finished, with what a person can do',()=>{
  const b=board({runs:{D01:[all],D04:[all],D07:[all]},issues:{[cell('D04','QC')]:1},approvals:{D07:[{step:'ST',n:1}]}})
  assert.deepEqual(nextStep(b),{stop:true,summary:{approved:['D07'],readyForReview:['D01','D04'],revisionRequested:[],failed:[],needsSource:[],toBeSupplied:[],toRedact:[],outdated:[]}})
})
