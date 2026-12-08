// Round 9 (December 2026): fixes requested before the ChatGPT plugin submission, and the plan header buttons.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8')
const json=async p=>JSON.parse(await read(p))

test('mcp.json declares the three OAuth endpoint URLs with dcr (OpenAI mcp_auth_incomplete)',async()=>{
  const auth=(await json('plugins/chatgpt/mcp.json')).mcpServers['trialagents-ctis'].extensions['com.openai'].auth
  assert.equal(auth.client.mode,'dcr')
  // Changed by design (December 2026, round 12): CTIS's own endpoints, as Outsource's, add the resource ChatGPT leaves out.
  assert.equal(auth.authorizationUrl,'https://intel.trialagents.com/oauth/ctis/authorize')
  assert.equal(auth.tokenUrl,'https://intel.trialagents.com/oauth/ctis/token')
  assert.equal(auth.registrationUrl,'https://intel.trialagents.com/oauth/register')
})

test('the listing and About page say that the assistant can save shared files',async()=>{
  const long=(await json('plugins/chatgpt/plugin.json')).extensions['com.openai'].interface.longDescription
  assert.doesNotMatch(long,/uploading files are done by people/)
  assert.match(long,/ChatGPT can save the file and its extracted text in that project\. You can also upload files directly in TrialAgents CTIS\. People control final approval, sharing and billing\./)
  assert.match(await read('integration/shared-web/app/ctis-info/[section]/page.tsx'),/can save the file and its extracted text in that project/)
})

test('review cases are self-contained and repeatable: a synopsis in the prompt, a new project, distinct codes',async()=>{
  const {test_cases:{positive,negative}}=await json('plugins/chatgpt/review/plugin-features.json')
  const codes=new Set()
  for(const c of positive){
    assert.match(c.prompt,/^Create a new CTIS project for our fictional study (RX-\d{3})/);codes.add(c.prompt.match(/RX-\d{3}/)[0])
    assert.match(c.prompt,/Protocol synopsis, version \d\.\d: .*fictional.* adults.* sites in .*Sponsor: Example Bio GmbH\./)
    assert.doesNotMatch(c.prompt,/EX-101|upload|attach/i)
    assert.ok(c.prompt.length<=1000)
  }
  assert.equal(codes.size,5)
  for(const c of negative)assert.doesNotMatch(c.prompt,/EX-101/)
})

test('plan header: Edit steps and Download all stay on one line',async()=>{
  const css=await read('app/web/ctis.css')
  assert.match(css,/\.ctis \.sheethead \.tools \.btn,[^{]*\{white-space:nowrap;flex:none\}/)
  assert.match(css,/\.ctis \.sheethead \.tools,\.sheethead\.ctis \.tools\{flex:none;flex-wrap:nowrap\}/)
})

test('round 11: the ChatGPT review carries the walkthrough recording',async()=>{
  const review=(await json('plugins/chatgpt/plugin.json')).extensions['com.openai'].review
  assert.equal(review.demo_recording_url,'https://youtu.be/8J1m2QCfza8')
})
