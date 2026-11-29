// MCP endpoint for ChatGPT: https://mcp.trialagents.com/ctis/chatgpt, forwarded here by the MCP service.
// The same handler as /ctis/claude (app/ctis/claude/route.ts), with ChatGPT's audience and view.
import {ctisChatGPTMcp} from '@/app/lib/ctis/adapter';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const off=()=>new Response(null,{status:404});
const handle=(request:Request)=>process.env.CTIS_MCP_ENABLED!=='false'?ctisChatGPTMcp(request):off();
export const GET=handle,POST=handle,DELETE=handle;
