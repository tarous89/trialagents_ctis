// Streamable HTTP MCP endpoint, as in Pipeline: one handler per assistant audience, the same tools and store.
import {createHash,createHmac} from 'node:crypto'
import {Server,createMcpHandler} from '@modelcontextprotocol/server'
import {toolList,invoke,invokeWorkspaceRequest,instructions,origin,claudeWidgetUri,legacyWidgetUris,workspaceRequestTool} from './tools.mjs'

export const claudeResource='https://mcp.trialagents.com/ctis/claude'
export const chatgptResource='https://mcp.trialagents.com/ctis/chatgpt'
const mime='text/html;profile=mcp-app'
// Claude shows the bundled workspace and frames nothing, so it declares no connect or frame origins. Its domain is
// Claude's own sandbox host for this server URL: <first 32 hex of sha256(server URL)>.claudemcpcontent.com. This is
// what Pipeline's Claude route sends in production (its shared handler says pipeline.trialagents.com, and the route
// rewrites it to this form before Claude sees it). Any other value, or none, and Claude does not display the view.
export const claudeDomain=audience=>createHash('sha256').update(audience).digest('hex').slice(0,32)+'.claudemcpcontent.com'
const widgetMetaFor=audience=>({ui:{domain:claudeDomain(audience),csp:{connectDomains:[],resourceDomains:[]}}})
const assistantFor=audience=>new URL(audience).pathname==='/ctis/chatgpt'?'ChatGPT':'Claude'
export const metadataPath=audience=>'/.well-known/oauth-protected-resource'+new URL(audience).pathname

export function protectedResource(issuer='https://intel.trialagents.com/oauth/intel',audience=claudeResource){
  return Response.json({
    resource:audience,authorization_servers:[issuer],scopes_supported:['mcp:tools'],bearer_methods_supported:['header'],
    resource_documentation:origin+'/ctis-info/connectors',resource_policy_uri:origin+'/ctis-info/privacy',resource_tos_uri:origin+'/ctis-info/terms'
  },{headers:{'Cache-Control':'no-store'}})
}

// authorize(token, audience) -> user {id, email, firstName, lastName} or null
// run(user, request, source) -> the store's execute; readWidget() -> the bundled workspace (dist/ctis-claude.html)
export function ctisHttp({authorize,run,readWidget,audience=claudeResource,version='0.1.0'}){
  const assistant=assistantFor(audience),widgetMeta=widgetMetaFor(audience)
  return async request=>{
    if(new URL(request.url).pathname!==new URL(audience).pathname)return new Response(null,{status:404})
    const token=/^Bearer (\S+)$/i.exec(request.headers.get('authorization')??'')?.[1]
    let user
    try{if(token)user=await authorize(token,audience)}catch{return Response.json({error:'Authorization temporarily unavailable'},{status:503})}
    if(!user)return Response.json({error:'Connect TrialAgents CTIS'},{status:401,headers:{
      'WWW-Authenticate':'Bearer resource_metadata="'+new URL(metadataPath(audience),audience).href+'", scope="mcp:tools"','Cache-Control':'no-store'}})
    const handler=createMcpHandler(()=>{
      const server=new Server({name:'TrialAgents CTIS',version},{capabilities:{tools:{},resources:{}},instructions})
      server.setRequestHandler('tools/list',()=>({tools:toolList}))
      server.setRequestHandler('tools/call',({params})=>{
        if(params.name===workspaceRequestTool)return invokeWorkspaceRequest(params.arguments,r=>run(user,r,assistant+' workspace'))
        // As in Pipeline: workspace_context ties later calls to a workspace shown in this conversation (open_ctis or a save).
        // It cannot be guessed, so a new conversation must open the workspace first.
        const session=params._meta?.['openai/session']
        const context=createHmac('sha256',token).update(JSON.stringify(['ctis-presentation-v1',user.id,typeof session==='string'?session:null])).digest('base64url').slice(0,24)
        return invoke(params.name,params.arguments,r=>run(user,r,assistant),context)
      })
      server.setRequestHandler('resources/list',()=>({resources:[{uri:claudeWidgetUri,name:'TrialAgents CTIS workspace',mimeType:mime,_meta:widgetMeta}]}))
      server.setRequestHandler('resources/read',async({params})=>{
        if(![claudeWidgetUri,...legacyWidgetUris].includes(params.uri)||!readWidget)throw new Error('Unknown TrialAgents CTIS resource')
        return {contents:[{uri:params.uri,mimeType:mime,text:await readWidget(),_meta:widgetMeta}]}
      })
      return server
    },{legacy:'stateless',maxRequestBodySize:12_000_000}) // uploads from the workspace view: up to 8 MB files
    const response=await handler.fetch(request)
    response.headers.set('Cache-Control','private, no-store')
    return response
  }
}
