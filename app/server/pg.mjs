// The production database client (postgres.js) runs JSON.stringify on every json and jsonb parameter. The store
// passes JSON text already (JSON.stringify in store.mjs), so without this every json value would be stored
// double-encoded, as a JSON string. Drizzle turns that serializer off on the shared client, but only once something
// in the process has called getDb(), and the worker never does.
// - Parameters: text is sent as it is; other values are stringified once.
// - Rows: a json or jsonb value that arrives as the text of an object or array (written double-encoded earlier) is
//   parsed, so older rows read correctly until schema.sql repairs them.
const asJsonText=x=>typeof x==='string'?x:JSON.stringify(x)
export function jsonTextParameters(sql){
  for(const oid of [114,3802])sql.options.serializers[oid]=asJsonText
  return sql
}
export function healJsonRows(rows){
  const cols=(rows?.columns??[]).filter(c=>c.type===114||c.type===3802)
  if(!cols.length)return rows
  for(const row of rows)for(const c of cols){
    const v=row[c.name]
    if(typeof v==='string'&&/^\s*[[{]/.test(v)){try{row[c.name]=JSON.parse(v)}catch{}}
  }
  return rows
}
// The store's database for a postgres.js client: transactions whose queries send and read JSON correctly.
export function postgresStore(sql){
  jsonTextParameters(sql)
  return {transaction:fn=>sql.begin(tx=>fn((s,p)=>tx.unsafe(s,p??[]).then(healJsonRows)))}
}
