// Assistant host (Claude and ChatGPT): the workspace is bundled into the MCP App view. Claude does not let the view call
// ctis.trialagents.com, so data travels through the app-only ctis_workspace_request tool on the same MCP connection.
// ChatGPT runs the same view over the same MCP Apps bridge; the build sets CTIS_HOST to name the assistant.
// This module must be imported before main.js.
import {App} from '@modelcontextprotocol/ext-apps'
import {nav} from './nav.js'
import {takeTimings} from './timing.js'

export const appOrigin='https://ctis.trialagents.com'
// As Intel's workspace: the view offers only the panel next to the chat (fullscreen), so Claude opens it there.
const app=new App({name:'TrialAgents CTIS',version:'0.2.0'},{tools:{},availableDisplayModes:['fullscreen']},{autoResize:false})
let target=null,mounted=false,gotTarget,workspaceContext=null
// Answers the tool result already carried (open_ctis sends the plan and the document in _meta): used once, while fresh,
// so opening a document right after the assistant wrote it needs no round trip through the assistant.
const prefetched=new Map(),prefetchKey=(op,project,input)=>JSON.stringify([op,project??null,input??{}])
// Where to start: the tool result that opened this view. It arrives just after the handshake; wait for it briefly (from
// the moment the connection is made, however long that took) so the first screen is the plan or document it points to,
// never the project list in between.
const firstTarget=new Promise(r=>{gotTarget=r})
// As Intel's workspace: once the content is on screen, ask Claude (once) for the panel next to the chat. If Claude
// declines, the view stays inline at a fixed height.
let displayRequested=false,displayPending=false
async function showNextToChat(ctx){
  if(ctx?.displayMode==='fullscreen'){displayRequested=true;return}
  if(!mounted||displayRequested||displayPending||!ctx?.availableDisplayModes?.includes('fullscreen'))return
  displayRequested=true;displayPending=true
  try{await app.requestDisplayMode({mode:'fullscreen'})}catch{/* stays inline */}finally{displayPending=false}
}
function fit(ctx){
  const d=ctx?.containerDimensions
  if(!d?.height&&ctx?.displayMode!=='fullscreen')void app.sendSizeChanged({height:Math.min(d?.maxHeight||760,760)}).catch(()=>{})
}
// AUTH-7: the connection to the assistant can fail (the handshake times out or is refused, or the bridge drops later).
// The view connects again by itself: at the start a few times, later whenever a request finds it closed. App.connect
// closes the transport when the handshake fails, so the same App connects again.
const CONNECT_TIMEOUT=10_000,REQUEST_TIMEOUT=60_000,START_DELAYS=[1000,3000,6000]
let connection=null,connectedOnce=false
const wait=ms=>new Promise(r=>setTimeout(r,ms))
function connect(){
  const attempt=app.connect(undefined,{timeout:CONNECT_TIMEOUT}).then(()=>{
    const ctx=app.getHostContext();fit(ctx);void showNextToChat(ctx)
    if(!connectedOnce){connectedOnce=true;setTimeout(()=>gotTarget(null),2500)}
  })
  connection=attempt;attempt.catch(()=>{if(connection===attempt)connection=null})
  return attempt
}
app.onclose=()=>{connection=null}
async function connected(){
  if(connection)try{return await connection}catch{/* connect again below */}
  return connect()
}
// The first connection, with a few more attempts if the host does not answer at once.
async function start(){
  for(let i=0;;i++){
    try{return await connected()}
    catch(e){if(i>=START_DELAYS.length)throw e;await wait(START_DELAYS[i])}
  }
}
const ready=start()
ready.catch(()=>{})
// A failure that says nothing about the request itself: no answer, a dropped bridge, or the server's own transient error.
const transient=e=>!e?.status||e.status>=500
async function callTool(name,request){
  const r=await app.callServerTool({name,arguments:{request}},{timeout:REQUEST_TIMEOUT})
  if(r.isError)throw Object.assign(new Error(r.content?.find(c=>c.type==='text')?.text||'TrialAgents CTIS request failed'),{status:r.structuredContent?.status,details:r.structuredContent?.details,tool:true})
  return r.structuredContent?.result
}

window.ctisHost={
  name:process.env.CTIS_HOST==='chatgpt'?'ChatGPT':'Claude',
  ready,
  // The tool result that opened this view says where to start.
  initial:async()=>{await firstTarget;return target},
  // Called by main.js once the first screen is rendered.
  mounted(){mounted=true;void showNextToChat(app.getHostContext())},
  // The conversation's workspace_context, for messages the view sends to the assistant.
  get workspaceContext(){return workspaceContext},
  async request(request){
    if(!request.requestId){
      const key=prefetchKey(request.op,request.project,request.input),hit=prefetched.get(key)
      prefetched.delete(key)
      if(hit&&Date.now()-hit.at<60_000)return hit.result
    }
    // Reads go through the read-only tool (no approval prompt in hosts that ask before changes); changes carry a request ID.
    const name=request.requestId?'ctis_workspace_request':'ctis_workspace_read'
    // PERF-4: the last opening's timings ride along with the next request, for the server's log line.
    const timings=takeTimings();if(timings)request={...request,timings}
    try{await connected();return await callTool(name,request)}
    catch(e){
      // AUTH-7: a failed read is tried once more, on a new connection if the bridge failed. A change is not: its
      // request ID would replay it safely, but the view shows the error and the person decides.
      if(request.requestId||!transient(e))throw e
      if(!e.tool){connection=null;await app.close().catch(()=>{})}
      await wait(300)
      await connected()
      return await callTool(name,request)
    }
  },
  // Connect again after every attempt failed (the Retry on the connection error).
  async reconnect(){connection=null;await app.close().catch(()=>{});await connected()},
  async openLink(url){
    const u=new URL(url,appOrigin)
    if(!['https:','mailto:'].includes(u.protocol))throw new Error('Invalid link')
    const r=await app.openLink({url:u.href});if(r?.isError)throw new Error('The link could not be opened.')
  },
  async sendMessage(text){
    const r=await app.sendMessage({role:'user',content:[{type:'text',text}]});if(r?.isError)throw new Error('The message could not be sent.')
  },
  async download({name,mime,content_base64}){
    const r=await app.downloadFile({contents:[{type:'resource',resource:{uri:'file:///'+encodeURIComponent(name),mimeType:mime,blob:content_base64}}]})
    if(r?.isError)throw new Error('The download was cancelled.')
  }
}
let lastResult=null
app.ontoolresult=result=>{
  // A host can send the same tool result again after the view connects again (AUTH-7): the view stays where it is.
  const seen=JSON.stringify(result.structuredContent??null)
  if(seen===lastResult&&target)return
  lastResult=seen
  // open_ctis returns the view itself; every save_ctis result says where to open in "open".
  const r=result.structuredContent?.result,next=r?.open??(r?.view?r:null)
  if(r?.workspace_context)workspaceContext=r.workspace_context
  for(const p of result._meta?.['trialagents/prefetch']??[])prefetched.set(prefetchKey(p.op,p.project,p.input),{result:p.result,at:Date.now()})
  // The assistant is at work: the workspace looks for its next saves often for a while (main.js, watch).
  window.dispatchEvent(new Event('ctis:expect'))
  if(!next?.view)return
  const first=!target
  target={view:next.view,project:next.project??null,deliverable:next.deliverable??null}
  gotTarget(target)
  // The first result is picked up by main.js's start; later ones (a save shown in the same view) navigate.
  // Round 11: a step save that does not finish its run points at the plan only. If the user has a document of that
  // plan open, it stays open (the watch refreshes the plan behind it and the open document).
  const keepOpen=!target.deliverable&&nav.state?.view==='plan'&&nav.state.project===target.project&&!!nav.state.deliverable
  if(!first&&nav.state&&!keepOpen)void nav.go(target.view,{project:target.project,deliverable:target.deliverable,fresh:true})
}
app.onhostcontextchanged=ctx=>{fit(ctx);void showNextToChat(ctx)}
app.onteardown=async()=>({})
