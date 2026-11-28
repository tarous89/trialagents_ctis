// JSON with the production database client (app/server/pg.mjs) and the repair of double-encoded rows (schema.sql).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {PGlite} from '@electric-sql/pglite'
import {jsonTextParameters,healJsonRows,postgresStore} from '../app/server/pg.mjs'

test('JSON text is sent as it is; other values are stringified once',()=>{
  const sql=jsonTextParameters({options:{serializers:{114:JSON.stringify,3802:JSON.stringify}}})
  assert.equal(sql.options.serializers[3802]('{"a":1}'),'{"a":1}','not double-encoded')
  assert.equal(sql.options.serializers[3802]({a:1}),'{"a":1}')
  assert.equal(sql.options.serializers[114]([1]),'[1]')
})

test('rows: double-encoded json values are read as objects; other values are untouched',()=>{
  const rows=Object.assign([{header:'{"kind":"checklist"}',body:'{not json',note:'[1]',list:'[1,2]'}],
    {columns:[{name:'header',type:3802},{name:'body',type:25},{name:'note',type:25},{name:'list',type:114}]})
  healJsonRows(rows)
  assert.deepEqual(rows[0],{header:{kind:'checklist'},body:'{not json',note:'[1]',list:[1,2]})
})

test('postgresStore runs queries in a transaction and heals their rows',async()=>{
  const calls=[],tx={unsafe:async(s,p)=>{calls.push([s,p]);return Object.assign([{h:'{"x":1}'}],{columns:[{name:'h',type:3802}]})}}
  const sql={options:{serializers:{}},begin:fn=>fn(tx)}
  const out=await postgresStore(sql).transaction(q=>q('SELECT h',[1]))
  assert.deepEqual(out[0],{h:{x:1}});assert.deepEqual(calls,[['SELECT h',[1]]]);assert.equal(typeof sql.options.serializers[3802],'function')
})

test('schema.sql repairs double-encoded rows and can run again',async()=>{
  const pg=new PGlite(),schema=await readFile(new URL('../app/server/schema.sql',import.meta.url),'utf8')
  await pg.exec(schema)
  await pg.query("INSERT INTO ctis.catalog_release(digest,items) VALUES('d',1)")
  await pg.query(`INSERT INTO ctis.catalog_item(release_id,id,category,version,effective,name,use_when,header,body,tags)
    VALUES(1,'planning','workflow','1','2026-01-01','P','u',to_jsonb('{"applies_to":["planning"]}'::text),'b',to_jsonb('just text'::text))`)
  await pg.exec(schema)
  const [r]=(await pg.query('SELECT header,tags FROM ctis.catalog_item')).rows
  assert.deepEqual(r.header,{applies_to:['planning']});assert.equal(r.tags,'just text','a real string stays a string')
  await pg.exec(schema);await pg.close()
})
