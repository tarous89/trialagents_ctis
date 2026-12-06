// Assistant host (Claude and ChatGPT): the workspace is bundled into the MCP App view. Claude does not let the view call
// ctis.trialagents.com, so data travels through the app-only ctis_workspace_request tool on the same MCP connection.
// ChatGPT runs the same view over the same MCP Apps bridge; the build sets CTIS_HOST to name the assistant.
// This module must be imported before main.js.
import {App} from '@modelcontextprotocol/ext-apps'
import {nav} from './nav.js'

export const appOrigin='https://ctis.trialagents.com'
// As Intel's workspace: the view offers only the panel next to the chat (fullscreen), so Claude opens it there.
const app=new App({name:'TrialAgents CTIS',version:'0.2.0'},{tools:{},availableDisplayModes:['fullscreen']},{autoResize:false})
let target=null,mounted=false,gotTarget,workspaceContext=null
// Answers the tool result already carried (open_ctis sends the plan and the document in _meta): used once, while fresh,
// so opening a document right after the assistant wrote it needs no round trip through the assistant.
const prefetched=new Map(),prefetchKey=(op,project,input)=>JSON.stringify([op,project??null,input??{}])
// Where to start: the tool result that opened this view. It arrives just after the handshake; wait for it briefly so
// the first screen is the plan it points to, never the project list in between.
const firstTarget=new Promise(r=>{gotTarget=r;setTimeout(()=>r(null),2500)})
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
const ready=app.connect().then(()=>{const ctx=app.getHostContext();fit(ctx);void showNextToChat(ctx)})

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
    await ready
    // Reads go through the read-only tool (no approval prompt in hosts that ask before changes); changes carry a request ID.
    const r=await app.callServerTool({name:request.requestId?'ctis_workspace_request':'ctis_workspace_read',arguments:{request}})
    if(r.isError)throw Object.assign(new Error(r.content?.find(c=>c.type==='text')?.text||'TrialAgents CTIS request failed'),{status:r.structuredContent?.status,details:r.structuredContent?.details})
    return r.structuredContent?.result
  },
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
app.ontoolresult=result=>{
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
  if(!first&&nav.state)void nav.go(target.view,{project:target.project,deliverable:target.deliverable,fresh:true})
}
app.onhostcontextchanged=ctx=>{fit(ctx);void showNextToChat(ctx)}
app.onteardown=async()=>({})
