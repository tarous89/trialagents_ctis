// Word styling (scope 0.1.21 §4, §5.11): the default layout, the blocks word.mjs writes and the Style step's view take
// their font and colours from one shared spec (app/shared/document-style.mjs); the earlier blues are gone.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import JSZip from 'jszip'
import {fillTemplate} from '../app/server/word.mjs'
import {frontMatter} from '../app/server/catalog.mjs'
import {documentStyle as spec,documentStyleVars} from '../app/shared/document-style.mjs'

const layout=()=>readFile(new URL('../catalog/styling/default-layout.docx',import.meta.url))
const parts=async buffer=>{const zip=await JSZip.loadAsync(buffer);return Promise.all(Object.values(zip.files).filter(f=>/\.xml$|\.rels$/.test(f.name)).map(f=>f.async('string')))}
const styleOf=(styles,id)=>{const m=new RegExp('<w:style [^>]*w:styleId="'+id+'"[^>]*>([\\s\\S]*?)</w:style>').exec(styles);assert.ok(m,id);return m[1]}
const attr=(xml,tag,name)=>new RegExp('<w:'+tag+' [^>]*w:'+name+'="([^"]+)"').exec(xml)?.[1]
const old=/034B8A|DCEDFC|B8DEFF/i

test('§5.11: the default layout: title, band, heading and table header colours equal the spec; Arial and the sizes stay',async()=>{
  const styles=await (await JSZip.loadAsync(await layout())).file('word/styles.xml').async('string')
  assert.equal(attr(styles,'rFonts','ascii'),'Arial');assert.equal(spec.font,'Arial')
  assert.equal(attr(styles.split('<w:rPrDefault>')[1],'sz','val'),'24','body text 12 pt')
  const title=styleOf(styles,'Title'),sub=styleOf(styles,'Subtitle'),band=styleOf(styles,'Heading1'),h2=styleOf(styles,'Heading2'),table=styleOf(styles,'CtisTable')
  assert.deepEqual([attr(title,'shd','fill'),attr(title,'color','val'),attr(title,'sz','val')],[spec.title.fill,spec.title.color,'36'])
  assert.deepEqual([attr(sub,'color','val'),attr(sub,'sz','val')],[spec.subtitle.color,'28'])
  assert.deepEqual([attr(band,'shd','fill'),attr(band,'color','val'),attr(band,'sz','val')],[spec.band.fill,spec.band.color,'26'])
  assert.deepEqual([attr(h2,'color','val'),attr(h2,'sz','val')],[spec.heading.color,'24'])
  const head=table.split('w:type="firstRow"')[1]
  assert.deepEqual([attr(head,'shd','fill'),attr(head,'color','val')],[spec.tableHeader.fill,spec.tableHeader.color])
  // Workspace greens and soft greys, not the earlier blues, anywhere in the file.
  for(const x of await parts(await layout()))assert.doesNotMatch(x,old)
})

test('§5.11: word.mjs output has no hard-coded blue; tables and timelines take the spec, also in a layout without table styles',async()=>{
  const {header}=frontMatter(await readFile(new URL('../catalog/styling/default.md',import.meta.url),'utf8'))
  const content={title:'Information sheet',sections:[{id:'S01',heading:'Visits',blocks:[
    {type:'table',rows:[['Visit','Week'],['Baseline','0']]},{type:'timeline',items:[{label:'Week 0'},{label:'Week 12'}]},{type:'note',tone:'info',text:'Note'}]}]}
  const r=await fillTemplate(await layout(),{kind:'layout',slots:header.slots,content,values:{footer:'x'}})
  for(const x of await parts(r.buffer))assert.doesNotMatch(x,old)
  const doc=await (await JSZip.loadAsync(r.buffer)).file('word/document.xml').async('string')
  assert.match(doc,new RegExp('w:fill="'+spec.tableHeader.fill+'"/></w:tcPr><w:p>.*?<w:color w:val="'+spec.tableHeader.color+'"/>'),'header cells are formatted directly too')
  assert.match(doc,new RegExp('w:fill="'+spec.timeline.fill+'"'));assert.match(doc,new RegExp('<w:color w:val="'+spec.timeline.color+'"/>.*Week 0'))
  // A bare layout (no CTIS table styles): borders come from the spec, not hard-coded black.
  const bare=new JSZip()
  bare.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:sdt><w:sdtPr><w:tag w:val="body"/></w:sdtPr><w:sdtContent><w:p/></w:sdtContent></w:sdt></w:body></w:document>')
  const b=await fillTemplate(await bare.generateAsync({type:'nodebuffer'}),{kind:'layout',slots:[{id:'body',sections:'all'}],content,values:{}})
  const xml=await (await JSZip.loadAsync(b.buffer)).file('word/document.xml').async('string')
  assert.doesNotMatch(xml,old);assert.match(xml,new RegExp('<w:insideH w:val="single" w:sz="4" w:space="0" w:color="'+spec.tableBorder+'"/>'))
  assert.match(xml,new RegExp('w:fill="'+spec.tableHeader.fill+'"'))
})

test('§5.11: the Style step view reads the same values',async()=>{
  const vars=documentStyleVars()
  for(const [k,v] of [['font','Arial'],['title-bg',spec.title.fill],['title',spec.title.color],['band-bg',spec.band.fill],['band',spec.band.color],['th-bg',spec.tableHeader.fill]])
    assert.ok(vars.includes('--doc-'+k+':'+(k==='font'?v:'#'+v)),k)
  const reader=await readFile(new URL('../app/web/reader.js',import.meta.url),'utf8'),css=await readFile(new URL('../app/web/app.css',import.meta.url),'utf8')
  assert.match(reader,/import \{documentStyleVars\} from '..\/shared\/document-style.mjs'/)
  for(const v of ['--doc-font','--doc-title-bg','--doc-band-bg','--doc-th-bg'])assert.ok(css.includes('var('+v+')'),v)
})
