// OAuth protected resource metadata for the CTIS ChatGPT endpoint (RFC 9728).
import {ctisChatGPTResourceMetadata} from '@/app/lib/ctis/adapter';
export const runtime='nodejs';
export async function GET(){return process.env.CTIS_MCP_ENABLED!=='false'?ctisChatGPTResourceMetadata():new Response(null,{status:404})}
