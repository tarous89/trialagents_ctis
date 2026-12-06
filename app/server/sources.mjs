// Uploaded sources: store the file, extract its text in chunks with locators, and search it (docs/MCP.md §3 read_ctis what: sources).
import {createHash,randomUUID} from 'node:crypto'
import mammoth from 'mammoth'

export const MAX_FILE_BYTES=25*1024*1024
const CHUNK=1500
export const kinds={
  'application/pdf':'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
  'text/plain':'text','text/markdown':'text'
}
export function kindOf(name,mime){
  if(kinds[mime])return kinds[mime]
  const ext=String(name).toLowerCase().split('.').pop()
  return {pdf:'pdf',docx:'docx',txt:'text',md:'text'}[ext]??null
}
const mimeOf=kind=>({pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',text:'text/plain'})[kind]

// Split long text into chunks at paragraph or sentence boundaries, keeping the locator.
function pack(parts){
  const out=[]
  for(const {locator,text} of parts){
    let rest=text.replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim()
    while(rest.length>CHUNK){
      let cut=rest.lastIndexOf('\n',CHUNK);if(cut<CHUNK/2)cut=rest.lastIndexOf('. ',CHUNK)+1;if(cut<CHUNK/2)cut=CHUNK
      out.push({locator,text:rest.slice(0,cut).trim()});rest=rest.slice(cut).trim()
    }
    if(rest)out.push({locator,text:rest})
  }
  return out
}

const decode=s=>s.replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,'&')
async function docxParts(buffer){
  const styleMap=[1,2,3,4].flatMap(n=>[`p[style-name='heading ${n}'] => h${n}:fresh`,`p[style-name='Heading ${n}'] => h${n}:fresh`]).concat(["p[style-name='Title'] => h1:fresh","p[style-name='title'] => h1:fresh"])
  const {value:html}=await mammoth.convertToHtml({buffer},{styleMap})
  const parts=[];let section='',current=[]
  const flush=()=>{if(current.length)parts.push({locator:section?{section}:{},text:current.join('\n')});current=[]}
  for(const m of html.matchAll(/<(h[1-6]|p|li|td|th)[^>]*>([\s\S]*?)<\/\1>/g)){
    const text=decode(m[2]).trim();if(!text)continue
    if(m[1].startsWith('h')){flush();section=text;continue}
    current.push(m[1]==='li'?'- '+text:text)
  }
  flush()
  return parts
}
// A page with fewer characters than this has no machine-readable text (a scan, perhaps with a stamped page number).
const MIN_PAGE_CHARS=40
async function pdfParts(buffer){
  const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc=await pdfjs.getDocument({data:new Uint8Array(buffer),useSystemFonts:true,isEvalSupported:false,disableFontFace:true,verbosity:0}).promise
  const parts=[];let scanned=0
  for(let i=1;i<=doc.numPages;i++){
    const page=await doc.getPage(i),content=await page.getTextContent()
    const text=content.items.map(it=>it.str+(it.hasEOL?'\n':'')).join('').replace(/-\n(?=[a-z])/g,'')
    if(text.replace(/\s/g,'').length<MIN_PAGE_CHARS)scanned++
    if(text.trim())parts.push({locator:{page:i},text})
  }
  const pages=doc.numPages
  await doc.destroy()
  return {parts,scanned,pages}
}
// The file's text in chunks; for a PDF also how many of its pages have no machine-readable text (scanned).
export async function extractText(buffer,kind){
  if(kind==='pdf'){const {parts,scanned,pages}=await pdfParts(buffer);return {chunks:pack(parts),scanned,pages}}
  const parts=kind==='docx'?await docxParts(buffer)
    :buffer.toString('utf8').split(/\n(?=#{1,4} )/).map(block=>{const h=/^#{1,4} (.+)/.exec(block);return {locator:h?{section:h[1].trim()}:{},text:h?block.slice(h[0].length):block}})
  return {chunks:pack(parts),scanned:0,pages:null}
}
export const extractChunks=async(buffer,kind)=>(await extractText(buffer,kind)).chunks

// What a source's text allows. TrialAgents CTIS does not read scans (no OCR): the person gives a text-based PDF, the
// Word file, or pastes the text, or the assistant reads the scan in the chat and records an extract. no_text: nothing to
// search; partial: enough pages of the file are scanned to matter (three or more, or a fifth of the file; a scanned
// signature page or two does not) and no extract covers them; searchable otherwise. Passages of any origin count;
// extract_only says the only text is the assistant's extract, to be checked against the original.
export function textState(passages,scanned=0,pages=null,{extract=0,pasted=0}={}){
  const any=passages+extract+pasted
  if(!any)return {text:'no_text',...(pages?{pages}:{})}
  if(!extract&&!pasted&&(scanned>=3||(pages&&scanned/pages>=0.2)))return {text:'partial',scanned,pages}
  return {text:'searchable',...(!passages&&extract&&!pasted?{extract_only:true}:{})}
}
// Two ways on: a readable file (most accurate), or the assistant reads the scan in the chat and records the main
// information as text, which the user checks. TrialAgents CTIS itself never reads scans.
const ask='For the best accuracy, ask the user for a text-based PDF (exported from Word, not scanned) or the Word (.docx) file, or to paste the synopsis or the sections needed into the chat. If that is not possible, the assistant can read the scan in the chat and record the main study information as text, for the user to check against the original.'
// The message for the person (and the assistant) about a source's text, or null when it can be used as it is.
export function readableNote(name,state){
  const file=name?'"'+name+'"':'This file'
  if(state.text==='no_text')return file+' has no machine-readable text (it is probably a scanned PDF). It is stored, but it cannot be searched, quoted, checked or redacted, and TrialAgents CTIS does not read scans. '+ask
  if(state.text==='partial')return file+': '+state.scanned+' of '+state.pages+' pages have no machine-readable text (scanned), so those pages cannot be searched or quoted. If they hold information the documents need, '+ask.replace(/^For the best accuracy, a/,'for the best accuracy a')
  if(state.extract_only)return (name?'"'+name+'"':'This source')+': the only text is an extract the assistant made'+(state.coverage?' ('+state.coverage+')':'')+'. Check numbers and names against the original.'
  return null
}
// One line the assistant repeats to the user after recording or completing a source, for example
// "Protocol v5.0 · text: extract (sections 1-9) · original: pending".
export function receipt(r,st){
  const o=st?.origins??{},ex=r.extract??{},parts=[]
  if(o.file)parts.push('from the file')
  // A long extract arrives in parts: said until the last one is in.
  const got=ex.received?.length??0,detail=[ex.coverage,ex.parts>got?got+' of '+ex.parts+' parts':null].filter(Boolean).join('; ')
  if(o.assistant_extract)parts.push('extract'+(detail?' ('+detail+')':''))
  if(o.pasted)parts.push('pasted')
  const text=parts.length?parts.join(' + '):r.file_id?'none (no machine-readable text)':'none'
  return r.name+(r.version?' v'+String(r.version).replace(/^v/i,''):'')+' · text: '+text+' · original: '+(r.file_id?'stored':'pending')
}
// Each source's text state, note and receipt (searches, step contexts, the Sources page), for sources with a stored
// file or text. original: stored when the source has its file, pending otherwise.
export async function sourceStates(q,resourceIds){
  const ids=[...new Set(resourceIds)]
  if(!ids.length)return new Map()
  const rows=await q(`SELECT r.id,r.name,r.version,r.file_id,r.file_mode,r.scanned_pages,r.total_pages,r.extract,
      (SELECT count(*) FROM ctis.resource_text t WHERE t.resource_id=r.id AND t.origin='file')::int AS file,
      (SELECT count(*) FROM ctis.resource_text t WHERE t.resource_id=r.id AND t.origin='assistant_extract')::int AS assistant_extract,
      (SELECT count(*) FROM ctis.resource_text t WHERE t.resource_id=r.id AND t.origin='pasted')::int AS pasted
    FROM ctis.resource r WHERE r.id=ANY($1::uuid[])`,[ids])
  return new Map(rows.filter(r=>r.file_id||r.file||r.assistant_extract||r.pasted).map(r=>{
    const origins={file:r.file,assistant_extract:r.assistant_extract,pasted:r.pasted}
    const st={...textState(r.file,r.scanned_pages,r.total_pages,{extract:r.assistant_extract,pasted:r.pasted}),coverage:r.extract?.coverage}
    return [r.id,{...st,original:r.file_id?'stored':'pending',origins,note:readableNote(r.name,st),receipt:receipt(r,{origins})}]
  }))
}

// Passage numbers: the file's text from 1, extract and pasted text from 100001, 2000 per part (schema.sql).
export const EXTRACT_FROM=100001,PART_SPAN=2000,MAX_PARTS=50
export const sha256=buffer=>createHash('sha256').update(buffer).digest('hex')
export async function storeFile(q,{ownerId,name,mime,buffer}){
  const id=randomUUID()
  await q('INSERT INTO ctis.file(id,owner_id,name,mime,size,sha256,content) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [id,ownerId,name,mime,buffer.length,sha256(buffer),buffer])
  return id
}
export async function readFile(q,id){
  const [f]=await q('SELECT id,owner_id,name,mime,size,content FROM ctis.file WHERE id=$1',[id])
  return f?{...f,buffer:Buffer.from(f.content)}:null
}

// Replace a resource's stored file and the text read from it. Extract and pasted passages stay as they are.
export async function attachUpload(q,{resourceId,ownerId,name,mime,buffer}){
  const kind=kindOf(name,mime)
  if(!kind)throw Object.assign(new Error('Upload a PDF, Word (.docx) or text file'),{status:400})
  if(buffer.length>MAX_FILE_BYTES)throw Object.assign(new Error('Files can be up to 25 MB'),{status:413})
  let text
  try{text=await extractText(buffer,kind)}catch{throw Object.assign(new Error('The file could not be read. Check that it is not password protected or damaged.'),{status:400})}
  const {chunks}=text
  const fileId=await storeFile(q,{ownerId,name,mime:mimeOf(kind),buffer})
  await q("UPDATE ctis.resource SET file_mode='stored',file_id=$2,scanned_pages=$3,total_pages=$4,updated_at=now() WHERE id=$1",[resourceId,fileId,text.scanned,text.pages])
  await q("DELETE FROM ctis.resource_text WHERE resource_id=$1 AND origin='file'",[resourceId])
  for(const [i,c] of chunks.slice(0,EXTRACT_FROM-1).entries())await q("INSERT INTO ctis.resource_text(resource_id,chunk,locator,text,origin) VALUES($1,$2,$3,$4,'file')",[resourceId,i+1,JSON.stringify(c.locator),c.text])
  const state=textState(chunks.length,text.scanned,text.pages)
  return {file:fileId,chunks:chunks.length,scanned:kind==='pdf'&&!chunks.length,...state,note:readableNote(name,state)}
}

// Text the assistant sends for a source: its extract (from a scan, or a file it cannot pass) or text the user pasted.
// Sent whole, it replaces the source's earlier extract; sent in parts (part 1..parts, so a long extract fits within a
// tool call), each part replaces only itself, so a retried part never doubles and parts may arrive in any order.
export async function attachText(q,{resourceId,text,origin='assistant_extract',part}){
  const chunks=(await extractText(Buffer.from(text,'utf8'),'text')).chunks
  if(chunks.length>PART_SPAN)throw Object.assign(new Error('This text is too long for one call: send it in parts (part 1, 2, … of parts).'),{status:413})
  const from=EXTRACT_FROM+((part??1)-1)*PART_SPAN
  if(part)await q("DELETE FROM ctis.resource_text WHERE resource_id=$1 AND origin<>'file' AND chunk>=$2 AND chunk<$3",[resourceId,from,from+PART_SPAN])
  else await q("DELETE FROM ctis.resource_text WHERE resource_id=$1 AND origin<>'file'",[resourceId])
  for(const [i,c] of chunks.entries())await q('INSERT INTO ctis.resource_text(resource_id,chunk,locator,text,origin) VALUES($1,$2,$3,$4,$5)',[resourceId,from+i,JSON.stringify({...c.locator,...(part?{part}:{})}),c.text,origin])
  return {chunks:chunks.length}
}

// Ranked passages for a query, from the given resources. Falls back to plain matching for short or unusual terms.
export async function searchPassages(q,resourceIds,query,limit=8){
  if(!resourceIds.length)return []
  // The file's own text first: an extract is the assistant's reading of it.
  const ranked=await q(`SELECT t.resource_id,t.chunk,t.locator,t.text,t.origin,ts_rank(to_tsvector('simple',t.text),websearch_to_tsquery('simple',$2)) AS rank
    FROM ctis.resource_text t WHERE t.resource_id=ANY($1::uuid[]) AND to_tsvector('simple',t.text) @@ websearch_to_tsquery('simple',$2)
    ORDER BY (t.origin='file') DESC,rank DESC,t.chunk LIMIT $3`,[resourceIds,query,limit])
  if(ranked.length)return ranked
  const words=query.split(/\s+/).filter(w=>w.length>2).slice(0,6)
  if(!words.length)return []
  return q(`SELECT resource_id,chunk,locator,text,origin,0 AS rank FROM ctis.resource_text WHERE resource_id=ANY($1::uuid[]) AND (${words.map((_,i)=>'text ILIKE $'+(i+3)).join(' OR ')})
    ORDER BY (origin='file') DESC,chunk LIMIT $2`,[resourceIds,limit,...words.map(w=>'%'+w.replace(/[%_]/g,'')+'%')])
}

// A window of text around the query terms, so results stay short.
export function snippet(text,query,size=700){
  if(text.length<=size)return text
  const words=query.toLowerCase().split(/\s+/).filter(w=>w.length>2)
  const at=Math.max(0,Math.min(...words.map(w=>text.toLowerCase().indexOf(w)).filter(i=>i>=0),text.length))
  const start=Math.max(0,Math.min(at-size/3,text.length-size))
  return (start>0?'…':'')+text.slice(start,start+size).trim()+(start+size<text.length?'…':'')
}
