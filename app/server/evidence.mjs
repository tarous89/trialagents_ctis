// Source QC evidence: each claim names the exact words in the document and the stored passage they come from. The
// server fills in what the assistant leaves out (source name, version, page or section, the quoted sentence) from the
// stored text, and checks that the quote is in the passage and the words are in the section.
const norm=s=>String(s??'').replace(/\s+/g,' ').trim().toLowerCase()
// Inline marks removed, as the reader shows the text: **bold**, *italic*, __underline__, [[missing]].
const plain=s=>String(s??'').replace(/\*|__|\[\[|\]\]/g,'')
const words=s=>norm(s).match(/[\p{L}\p{N}][\p{L}\p{N}.,/%-]*/gu)??[]

// The text of one section, as the reader sees it (headings, paragraphs, lists, tables, notes).
export function sectionText(section){
  const parts=[section.heading]
  for(const b of section.blocks??[]){
    if(b.text)parts.push(b.text)
    if(b.items)parts.push(...b.items.map(i=>typeof i==='string'?i:[i.label,i.detail].join(' ')))
    if(b.rows)parts.push(...b.rows.flat())
    if(b.caption)parts.push(b.caption)
  }
  return plain(parts.filter(Boolean).join('\n'))
}

// The sentence of a passage that best supports a claim: most shared words, numbers counting double.
export function bestSentence(passage,claimText){
  const sentences=String(passage).split(/(?<=[.;:!?])\s+(?=[\p{Lu}\p{N}(])|\n+/u).map(s=>s.trim()).filter(s=>s.length>3)
  const want=new Set(words(claimText))
  let best=null,score=0
  for(const s of sentences){
    const got=new Set(words(s));let n=0
    for(const w of got)if(want.has(w))n+=/\d/.test(w)?2:1
    if(n>score){score=n;best=s}
  }
  return best&&best.length>600?best.slice(0,597)+'…':best
}

// claims: as saved; resources: the deliverable's sources (id → {name, version}); sections: the saved content's sections.
export async function groundClaims(q,claims,{resources,sections}){
  const texts=new Map(sections.map(s=>[s.id,norm(sectionText(s))]))
  const chunks=new Map()
  const chunk=async(resource,n)=>{
    const key=resource+':'+n
    if(!chunks.has(key))chunks.set(key,(await q('SELECT chunk,locator,text,origin FROM ctis.resource_text WHERE resource_id=$1 AND chunk=$2',[resource,n]))[0]??null)
    return chunks.get(key)
  }
  const out=[]
  for(const c of claims){
    const claim={...c,...(c.source?{source:{...c.source}}:{})}
    const inText=texts.get(claim.section)
    if(inText!==undefined)claim.located=inText.includes(norm(plain(claim.text)))
    const s=claim.source,r=s?.resource&&resources.get(s.resource)
    if(claim.kind==='source'&&r){
      s.name=s.name||r.name;s.version=s.version||r.version
      // No passage named: find the one holding the quote.
      if(s.passage===undefined&&s.quote){
        const [hit]=await q("SELECT chunk FROM ctis.resource_text WHERE resource_id=$1 AND position($2 in regexp_replace(lower(text),'\\s+',' ','g'))>0 ORDER BY chunk LIMIT 1",[s.resource,norm(s.quote)])
        if(hit)s.passage=hit.chunk
      }
      const p=s.passage!==undefined?await chunk(s.resource,s.passage):null
      if(p){
        const where=p.locator?.page!=null?'page '+p.locator.page:p.locator?.section??''
        // A fact grounded in the assistant's extract, not the file itself: shown so a person checks it against the original.
        if(p.origin&&p.origin!=='file')s.origin=p.origin
        s.locator=s.locator&&!/^passage\s*\d+$/i.test(s.locator.trim())?s.locator:where||s.locator
        if(s.quote&&norm(p.text).includes(norm(s.quote)))s.checked=true
        else{const best=bestSentence(p.text,claim.text);if(best){s.quote=best;s.checked=true;s.quoted_by='server'}else s.checked=false}
      }else if(s.passage!==undefined)s.checked=false
    }
    out.push(claim)
  }
  return out
}

// A checklist step's items with their results: the content template's items, then any guide items (P01, S01, …) the
// results name. Items without a result are "not checked".
export function checklistView(template,checks,guides){
  const results=new Map((checks??[]).map(c=>[c.id,c]))
  const guideText=new Map()
  for(const g of guides??[])for(const m of String(g.body??g.text??'').matchAll(/^-\s+([PS]\d{2})\s+(.+)$/gm))guideText.set(m[1],m[2].trim())
  const items=(template?.parsed?.checklist??[]).map(i=>({id:i.id,text:i.text}))
  const known=new Set(items.map(i=>i.id))
  for(const c of checks??[])if(!known.has(c.id)){items.push({id:c.id,text:guideText.get(c.id)??''});known.add(c.id)}
  return items.map(i=>{const r=results.get(i.id);return {...i,result:r?.result??'not_checked',...(r?.note?{note:r.note}:{}),...(r?.section?{section:r.section}:{})}})
}
