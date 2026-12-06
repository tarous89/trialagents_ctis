// The TrialAgents default document style: one set of values for the Word layout (scripts/build-default-layout.mjs),
// the blocks word.mjs writes into it, and the Style step's view of a document made with it (app/web/reader.js).
// Font and sizes are those of the Word layout; colours follow the workspace document style in app/web/ctis.css
// (.paperKicker green, .visitTable th soft grey, .noteBox tints), so the Word file and the workspace look alike.
// Colours are hex without '#', as Word writes them; the view adds the '#'.
export const documentStyle={
  font:'Arial',bodyPt:12,line:1.25,afterPt:8,footerPt:9,
  text:'000000',muted:'555555',
  title:{color:'22624A',fill:'F1F5F2',pt:18},     // .paperKicker text on the .visitTable th grey
  subtitle:{color:'435B4B',pt:14},                // .visitTable th text
  band:{color:'22624A',fill:'E5EEE8',pt:13},      // section headings: .paperKicker green on the marker tint
  heading:{color:'22624A'},                       // lower headings
  headings:[[13,240,160],[12,200,100],[12,160,80],[12,120,60]], // size pt, space before and after (twips)
  tableHeader:{color:'435B4B',fill:'F1F5F2'},     // .visitTable th
  tableBorder:'000000',                           // unchanged: bordered information tables print clearly
  timeline:{color:'22624A',fill:'E5EEE8'},
  rule:'40775B',                                  // footer rule: the .paperKicker underline
  notes:{info:'EAF3FC',warning:'FEF2F2',summary:'ECFDF5'}, // .noteBox tones
  missing:{highlight:'cyan',view:'9EF0F7'},       // Word's highlight colour; .missingInfo in the view
  margins:{top:1134,right:1134,bottom:1134,left:1418,header:284,footer:284}
}

// CSS custom properties for the view (app.css .docStyle reads them).
export function documentStyleVars(s=documentStyle){
  const h=x=>'#'+x
  return Object.entries({font:s.font+', Helvetica, sans-serif','title':h(s.title.color),'title-bg':h(s.title.fill),subtitle:h(s.subtitle.color),
    band:h(s.band.color),'band-bg':h(s.band.fill),heading:h(s.heading.color),th:h(s.tableHeader.color),'th-bg':h(s.tableHeader.fill),
    border:h(s.tableBorder),tl:h(s.timeline.color),'tl-bg':h(s.timeline.fill),info:h(s.notes.info),warning:h(s.notes.warning),summary:h(s.notes.summary),
    missing:h(s.missing.view)}).map(([k,v])=>'--doc-'+k+':'+v).join(';')
}
