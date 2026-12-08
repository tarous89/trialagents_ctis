// Round 12 (December 2026): ChatGPT leaves out the RFC 8707 resource when the plugin names its OAuth URLs, and the shared
// /oauth/authorize refused the request. CTIS's own endpoints, as Outsource's, add the CTIS ChatGPT resource when missing.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8')

test('the CTIS authorize endpoint sets a missing resource and hands over to /oauth/authorize',async()=>{
  const s=await read('integration/shared-web/app/oauth/ctis/authorize/route.ts')
  assert.match(s,/new URL\("\/oauth\/authorize", oauthIssuer\(\)\)/)
  assert.match(s,/if \(!target\.searchParams\.get\("resource"\)\?\.trim\(\)\) target\.searchParams\.set\("resource", ctisResource\(true\)\)/)
  assert.match(s,/NextResponse\.redirect\(target, 302\)/)
})

test('the CTIS token endpoint sets a missing resource and exchanges as /oauth/token',async()=>{
  const s=await read('integration/shared-web/app/oauth/ctis/token/route.ts')
  assert.match(s,/form\.set\("resource", ctisResource\(true\)\)/)
  assert.match(s,/exchangeAuthorizationCode\(form\)/);assert.match(s,/exchangeRefreshToken\(form\)/)
})

test('mcp.json points ChatGPT at the CTIS endpoints',async()=>{
  const auth=JSON.parse(await read('plugins/chatgpt/mcp.json')).mcpServers['trialagents-ctis'].extensions['com.openai'].auth
  assert.equal(auth.authorizationUrl,'https://intel.trialagents.com/oauth/ctis/authorize')
  assert.equal(auth.tokenUrl,'https://intel.trialagents.com/oauth/ctis/token')
})
