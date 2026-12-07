// PERF-4: how long opening a document took, measured in the view: from the click to the bridge's reply, the document
// drawn, the Word file rendered (docx_ms) and the review panel ready, with the size of the answer and whether it came from the reader's cache. Inside
// Claude and ChatGPT the numbers travel with the view's next request and are logged on the server's ctis:'mcp' line;
// window.ctisTimings keeps the last opening for scripts/measure-preview.mjs.
export const timingKeys=['deliverable','bridge_ms','document_ms','docx_ms','sidebar_ms','payload_bytes','cache_hit','failed']
let current=null,pending=null
export function startOpening(deliverable){current={deliverable,t0:performance.now()}}
export function mark(name,value){
  if(!current)return
  current[name]=value===undefined?Math.round(performance.now()-current.t0):value
}
export function finishOpening(){
  if(!current)return
  const {t0,...done}=current;current=null
  pending=done;window.ctisTimings=done
}
export function takeTimings(){const p=pending;pending=null;return p}
