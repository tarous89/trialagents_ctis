// Staging into the shared web service: integration/shared-web/patches.json recognises a patch that is already applied
// after the shared files have changed since (scripts/stage-app.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

const read=f=>readFile(new URL('../'+f,import.meta.url),'utf8')

test('each patch has one line per file it changes, added by the patch and not in the lines it starts from',async()=>{
  const marks=JSON.parse(await read('integration/shared-web/patches.json'))
  for(const patch of ['host.patch','chatgpt.patch']){
    const files={};let file
    for(const line of (await read('integration/shared-web/'+patch)).split('\n')){
      if(line.startsWith('+++ b/')){file=line.slice(6);files[file]={added:[],before:[]};continue}
      if(!file||line.startsWith('--- ')||line.startsWith('@@'))continue
      if(line.startsWith('+'))files[file].added.push(line.slice(1))
      else if(line.startsWith('-')||line.startsWith(' '))files[file].before.push(line.slice(1))
    }
    assert.deepEqual(Object.keys(marks[patch]).sort(),Object.keys(files).sort(),patch+': one line per file')
    for(const [f,mark] of Object.entries(marks[patch])){
      assert.ok(files[f].added.some(l=>l.includes(mark)),patch+' adds '+mark+' to '+f)
      assert.ok(!files[f].before.some(l=>l.includes(mark)),patch+': '+mark+' is not in '+f+' before the patch')
    }
  }
})
