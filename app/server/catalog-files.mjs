// Read catalog/ from disk into the shape buildCatalog expects.
import {createHash} from 'node:crypto'
import {readdir,readFile} from 'node:fs/promises'
import path from 'node:path'
import {categories,buildCatalog,publishCatalog} from './catalog.mjs'

export async function readCatalogDir(dir){
  const files=[]
  for(const category of categories){
    let names=[]
    try{names=await readdir(path.join(dir,category))}catch(e){if(e.code!=='ENOENT')throw e}
    for(const name of names.sort()){
      const full=path.join(dir,category,name),rel=category+'/'+name
      if(name.endsWith('.md'))files.push({path:rel,text:await readFile(full,'utf8')})
      else if(name.endsWith('.docx'))files.push({path:rel,buffer:await readFile(full)})
    }
  }
  return files
}
export const loadCatalogDir=async dir=>buildCatalog(await readCatalogDir(dir))

// A hash of the files readCatalogDir reads and of the code that turns them into a release, read one file at a time.
// Reading and parsing the whole catalog takes about 140 MB for a second; this takes a few MB and a tenth of a second.
// The parsing code is part of the hash, so a parser change republishes the same files.
const parserFiles=['catalog.mjs','catalog-files.mjs','word.mjs']
export async function catalogSourceDigest(dir){
  const h=createHash('sha256'),add=(name,bytes)=>h.update(name+'\0').update(bytes).update('\0')
  for(const f of parserFiles)add('code/'+f,await readFile(new URL(f,import.meta.url)))
  for(const category of categories){
    let names=[]
    try{names=await readdir(path.join(dir,category))}catch(e){if(e.code!=='ENOENT')throw e}
    for(const name of names.sort())if(name.endsWith('.md')||name.endsWith('.docx'))add(category+'/'+name,await readFile(path.join(dir,category,name)))
  }
  return h.digest('hex')
}

// Publish catalog/ as a release unless the latest release was built from the same files by the same code: then the
// catalog is neither read nor parsed (the deploy's start stays small in the shared service).
export async function publishCatalogDir(db,dir,{sha=''}={}){
  const source=await catalogSourceDigest(dir)
  const [latest]=await db.transaction(q=>q('SELECT id,source_digest FROM ctis.catalog_release ORDER BY id DESC LIMIT 1'))
  if(latest&&latest.source_digest===source)return {release:Number(latest.id),published:false,read:false}
  return {...await publishCatalog(db,await loadCatalogDir(dir),{sha,source}),read:true}
}

// Country content (the Part I and member-state planning checklists, content templates, country stylings and the shared
// EU forms) is imported from the content source. Tests that use their own sample countries load the core only.
export const isCountryContent=path=>/^(planning\/([A-Z]{2}|Part-I)\.md|content\/.+|styling\/(L1_SIS-ICF_.+|(K1_recruitment-arrangements|N1_site-suitability|S1_biological-samples|P1_compensation|R1_data-protection|M1_CV|M2_DoI)\.(md|docx)))$/.test(path)
export const readCoreCatalogDir=async dir=>(await readCatalogDir(dir)).filter(f=>!isCountryContent(f.path))
export const loadCoreCatalogDir=async dir=>buildCatalog(await readCoreCatalogDir(dir))

