// TrialAgents CTIS inside the shared web service: one store for the browser app, the MCP endpoint and Stripe.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {getSql} from '@/db';
import {stripeRequest,stripeMode} from '@/app/lib/stripe';
import {authenticatedUser} from '@/app/lib/auth';
import {introspectAccessToken} from '@/app/lib/oauth-server';
import {ctisResource,oauthIssuer,OAUTH_SCOPE} from '@/app/lib/oauth-config';
import {ctis} from './app/server/store.mjs';
import {postgresStore} from './app/server/pg.mjs';
import {ctisApi} from './app/server/api.mjs';
import {stripeBilling} from './app/server/billing.mjs';
import {ctisHttp,protectedResource} from './mcp/http.mjs';

type Query=(s:string,p?:unknown[])=>Promise<unknown[]>;
// JSON goes to and comes from Postgres as text, whatever the shared client's serializers are (app/server/pg.mjs).
// Created on first use: the build loads these routes without a database.
let store:ReturnType<typeof postgresStore>|undefined;
export const db={transaction:<T>(fn:(q:Query)=>Promise<T>)=>(store??=postgresStore(getSql())).transaction(fn)};
const billing=stripeBilling({stripeRequest,stripeMode,priceId:(mode:string)=>(mode==='test'?process.env.CTIS_TEAM_PRICE_TEST:process.env.CTIS_TEAM_PRICE_LIVE)||null});
export const runCtis=ctis(db,{billing});
export const ctisWebhook=(event:unknown)=>billing.webhook(db,event);

// Browser: the TrialAgents session cookie on ctis.trialagents.com.
export const ctisBrowserApi=ctisApi({run:runCtis,currentUser:(request:Request)=>authenticatedUser(request as never),origin:'https://ctis.trialagents.com'});

// Claude and ChatGPT: an access token issued for that assistant's CTIS resource, with the MCP scope.
async function authorize(token:string,audience:string){
  const info=await introspectAccessToken(token);
  if(!info.active||!info.sub||!String(info.scope).split(' ').includes(OAUTH_SCOPE)||info.resource!==audience)return null;
  const [row]=await getSql()`SELECT id,email,first_name AS "firstName",last_name AS "lastName" FROM users WHERE id=${info.sub}`;
  return row??null;
}
const widget=(assistant:'claude'|'chatgpt')=>()=>readFile(path.join(process.cwd(),'public/ctis-assets/ctis-'+assistant+'.html'),'utf8');
export const ctisClaudeMcp=ctisHttp({authorize,run:runCtis,readWidget:widget('claude'),audience:ctisResource()});
// ChatGPT: the same handler, tools and store, with its own audience and view (https://mcp.trialagents.com/ctis/chatgpt).
export const ctisChatGPTMcp=ctisHttp({authorize,run:runCtis,readWidget:widget('chatgpt'),audience:ctisResource(true)});
// The authorization server is the shared service's MCP OAuth issuer (<issuer>/oauth/intel), as for Intel's Claude
// connector. The bare host's metadata belongs to another connector and refuses Claude's redirect URI.
export const ctisClaudeResourceMetadata=()=>protectedResource(oauthIssuer()+'/oauth/intel',ctisResource());
export const ctisChatGPTResourceMetadata=()=>protectedResource(oauthIssuer()+'/oauth/intel',ctisResource(true));
