// How data.json was made: run with the 0.1.22 code checked out at OLD (git worktree add $OLD claude/scope-0-2-0, with
// node_modules linked). Kept for reference; the test does not run it.
// Builds a 0.1.22-shaped CTIS database with the 0.1.22 code and dumps it as JSON (tests/fixtures/ctis-0.1.22).
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
const old=process.env.OLD.replace(/\/?$/,'/')
const {PGlite}=await import(old+'node_modules/@electric-sql/pglite/dist/index.js')
const {ctis}=await import(old+'app/server/store.mjs')
const {publishCatalog}=await import(old+'app/server/catalog.mjs')
const {loadCoreCatalogDir}=await import(old+'app/server/catalog-files.mjs')
const {seedExamples,people}=await import(old+'app/server/examples.mjs')
const pg=new PGlite()
const schema=await readFile(old+'app/server/schema.sql','utf8')
await pg.exec(schema)
const db={transaction:fn=>pg.transaction(tx=>fn(async(sql,p)=>(await tx.query(sql,p)).rows))}
await publishCatalog(db,await loadCoreCatalogDir(old+'catalog'))
const store=ctis(db),ids=await seedExamples(store,{db}),p=ids.ex101,{alex}=people
const w=(op,input,source='Claude')=>store(alex,{op,project:p,input,requestId:randomUUID()},source)
const doc=(t)=>({title:'',sections:[{id:'S01',heading:'Abschnitt',blocks:[{type:'paragraph',text:t}]}]})
// D04: move past the open QC findings, Style v1, a revision of Style asked for in the workspace, Style v2, approved.
await w('continue.set',{deliverable:'D04-QC',n:1},'web')
await w('version.save',{deliverable:'D04-ST',base:0})
await w('comment.create',{deliverable:'D04-ST',version:1,text:'Use the sponsor address on the first page.'},'web')
await w('revision.request',{deliverable:'D04-ST',n:1},'web')
await w('version.save',{deliverable:'D04-ST',base:1,changes:{sections:[{id:'S01',heading:'Warum wird diese Studie durchgeführt?',blocks:[{type:'paragraph',text:'Wir laden Sie ein, an einer Studie teilzunehmen.'}]}]},addressed:[{thread:1,reply:'Done.'}]})
for(const d of ['D04-QC','D04-ST'])for(const t of (await store(alex,{op:'deliverable.read',project:p,input:{deliverable:d}})).threads.filter(t=>t.status==='open'))await w('thread.resolve',{deliverable:d,number:t.number},'web')
await w('approval.create',{deliverable:'D04-ST',n:2},'web')
// Restore Style v1 as v3 (not approved): the approval stays on v2.
await w('version.restore',{deliverable:'D04-ST',n:1,base:2},'web')
// D01: a new draft after the approved Source QC: QC shows source changed (an unfinished run).
await w('version.save',{deliverable:'D01-DR',base:1,content:doc('The study enrols adults aged 18 to 75.')})
// D07: a revision requested on the draft, still open.
await w('comment.create',{deliverable:'D07-DR',version:1,text:'Add the site contact.'},'web')
await w('revision.request',{deliverable:'D07-DR',n:1},'web')
// Dump every table except the catalog.
const tables=(await pg.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='ctis' AND c.relkind='r' ORDER BY c.oid`)).rows.map(r=>r.relname).filter(t=>!t.startsWith('catalog'))
const data={}
for(const t of tables){const rows=(await pg.query(`SELECT * FROM ctis.${t}`)).rows;if(rows.length)data[t]=rows}
const out=new URL('./',import.meta.url).pathname
await mkdir(out,{recursive:true})
await writeFile(out+'schema.sql',schema)
await writeFile(out+'data.json',JSON.stringify({made_with:'claude/scope-0-2-0 (0.1.22): app/server/examples.mjs plus the steps in scripts of the migration test',ex101:p,tables:Object.keys(data),data},(k,v)=>v instanceof Uint8Array?{bytea:Buffer.from(v).toString('base64')}:v))
console.log(Object.fromEntries(Object.entries(data).map(([k,v])=>[k,v.length])))
await pg.close()
