// Round 8 (December 2026): the public pages match Outsource's and Pipeline's in structure and styling, and use
// Outsource's short URLs (ctis.trialagents.com/<section>) everywhere they are linked.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8')
const page='integration/shared-web/app/ctis-info/[section]/page.tsx'

test('public pages use short URLs and the shared sections',async()=>{
  const s=await read(page)
  assert.match(s,/const base = 'https:\/\/ctis\.trialagents\.com\/';/)
  assert.doesNotMatch(s,/href=["{'][^"]*\/ctis-info\//)
  for(const id of ['about','connectors','support','privacy','terms'])assert.match(s,new RegExp('\\n  '+id+': \\{'))
  for(const h of ['Before you connect','Connect ChatGPT','Connect Claude','Try it in a conversation','Access and troubleshooting',
    'Who handles your information','What we process and why','Who receives information','How long information is kept','Your choices and rights'])assert.ok(s.includes(h+'</h2>'),h)
  assert.match(s,/id="claude"/);assert.match(s,/id="chatgpt"/)
  assert.ok(s.includes('href="https://chatgpt.com/plugins/plugin_asdk_app_6b1882e00ca48191a6ce0adde48d9b89"'))
  assert.match(s,/Draft, Checklist, Source QC and Style/)
})

test('every link to the public pages is a short URL',async()=>{
  for(const f of ['app/web/main.js','mcp/http.mjs','plugins/chatgpt/plugin.json','plugins/claude/.claude-plugin/plugin.json','plugins/claude/README.md'])
    assert.doesNotMatch(await read(f),/ctis-info/,f)
  const http=await read('mcp/http.mjs')
  assert.match(http,/resource_policy_uri:origin\+'\/privacy'/);assert.match(http,/resource_tos_uri:origin\+'\/terms'/)
})

test('the page styles are the same as Outsource and Pipeline (shared information.module.css)',async()=>{
  const css=await read('integration/shared-web/app/ctis-info/[section]/information.module.css')
  for(const c of ['.page','.article','.publisher','.copy','.links'])assert.ok(css.includes(c),c)
})
