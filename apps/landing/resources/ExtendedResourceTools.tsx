import { useState } from 'react'
import type { ResourceToolKind, ResourceToolConfig } from './model'
import { colorConversion, similarColors, spacingSuggestions, tokenChanges, markdownTable, annotatedSvg } from './extendedCalculations'
import { ToolCopy } from './ResourceTool'

export type ExtendedToolProps = { kind: ResourceToolKind; config?: ResourceToolConfig }
export function ExtendedResourceTools({ kind, config }: ExtendedToolProps) {
  if (!config) return <section id="interactive-tool"><p>Tool configuration is unavailable. Reload the page or use the guide below.</p></section>
  const tool = config.table ? <ReviewTable spec={config.table}/> : ['overlay','crop','annotator'].includes(kind) ? <ImageReview kind={kind}/> : <DesignPlayground kind={kind}/>
  return <section className="resource-tool" id="interactive-tool" aria-label="Interactive tool"><h2>{config.name}</h2><p>{config.purpose}</p><p className="resource-tool-help">Prefilled content is fictional starter material to replace with your own inputs and evidence.</p>{tool}<p className="resource-tool-help">{config.limit} Entries and images stay on this page until you leave. Nothing is submitted automatically.</p><noscript><p>Enable JavaScript to edit the tool. The worked example and guide below remain readable.</p></noscript></section>
}

// Built on click: an annotation SVG can embed a multi-megabyte image, too large to keep in an href.
function download(text:string,filename:string,type:string) {
  const url=URL.createObjectURL(new Blob([text],{type})), link=document.createElement('a')
  link.href=url;link.download=filename;link.click()
  setTimeout(()=>URL.revokeObjectURL(url))
}
// `display` replaces the visible preview when the export is too large to show, such as an SVG with an embedded image.
function ExportResult({text,filename='crrt-review.md',type='text/markdown',display}:{text:string;filename?:string;type?:string;display?:string}) {
  return <><pre tabIndex={0} className="resource-brief-preview" aria-label="Generated output">{display ?? (text || 'Add the required inputs to generate an output.')}</pre><div className="resource-tool-actions"><ToolCopy text={text}/>{text && <button className="ds-button ds-button-secondary" type="button" onClick={()=>download(text,filename,type)}>Download {filename.endsWith('.svg')?'SVG':'output'}</button>}</div></>
}
// Stays mounted so screen readers announce an error when it appears.
function Status({error}:{error:string}) {
  return <p role="status" className={error?'resource-tool-error':undefined}>{error}</p>
}
function TextField({label,value,onChange,rows=3}:{label:string;value:string;onChange:(value:string)=>void;rows?:number}) {
  return <label className="resource-tool-wide">{label}<textarea rows={rows} maxLength={100_000} value={value} onChange={event=>onChange(event.target.value)}/></label>
}
function Slider({label,value,onChange,min=0,max=100,step=1}:{label:string;value:number;onChange:(value:number)=>void;min?:number;max?:number;step?:number}) {
  return <label>{label}: {value}<input type="range" min={min} max={max} step={step} value={value} onChange={event=>onChange(Number(event.target.value))}/></label>
}
function ReviewTable({spec}:{spec:{title:string;columns:string[];rows:string[][]}}) {
  const [rows,setRows]=useState(spec.rows)
  const [active,setActive]=useState(0)
  const change=(column:number,value:string)=>setRows(previous=>previous.map((row,index)=>index===active?row.map((cell,i)=>i===column?value:cell):row))
  return <><label>Row to edit<select value={active} onChange={event=>setActive(Number(event.target.value))}>{rows.map((row,index)=><option value={index} key={index}>{index+1}. {row[0] || 'Untitled row'}</option>)}</select></label><div className="resource-tool-fields">{spec.columns.map((label,column)=>label==='Status'?<label key={label}>{label}<select value={rows[active][column]} onChange={event=>change(column,event.target.value)}>{['Not reviewed','Passed','Failed','Not applicable'].map(value=><option key={value}>{value}</option>)}</select></label>:<TextField key={label} label={label} value={rows[active][column]} onChange={value=>change(column,value)} rows={2}/>)}</div><div className="resource-tool-actions"><button className="ds-button ds-button-secondary" type="button" disabled={rows.length>=60} onClick={()=>{setRows(previous=>[...previous,spec.columns.map(column=>column==='Status'?'Not reviewed':'')]);setActive(rows.length)}}>Add row</button><button className="ds-button ds-button-secondary" type="button" disabled={rows.length===1} onClick={()=>{setRows(previous=>previous.filter((_,index)=>index!==active));setActive(0)}}>Remove row</button></div><p className="resource-tool-help">Statuses record your judgment. Choose Passed only after performing the check and recording evidence.</p><ExportResult text={`# ${spec.title}\n\n${markdownTable(spec.columns,rows)}`}/></>
}

function DesignPlayground({kind}:{kind:ResourceToolKind}) {
  const [input,setInput]=useState(kind==='similar-colors'?'#707680\n#727781\n#FFFFFF':kind==='spacing'?'10, 14, 22, 31':kind==='token-diff'?'{"color":{"text":{"$value":"#202329"}}}':'#336699')
  const [other,setOther]=useState(kind==='spacing'?'4, 8, 12, 16, 24, 32':'{"color":{"text":{"$value":"#303640"}},"space":{"small":8}}')
  const [sample,setSample]=useState('Your next change, clearly explained. Review long content in a narrow layout before accepting the new values.')
  // Each kind starts inside its own slider range.
  const [a,setA]=useState(kind==='type-scale'?32:kind==='stress-text'?3:16)
  const [b,setB]=useState(16)
  const [lineHeight,setLineHeight]=useState(1.6)
  const [manual,setManual]=useState<Record<number,string>>({})
  let controls,preview,output='',error=''
  if(kind==='hex-rgb') {
    const result=colorConversion(input)
    controls=<TextField label="HEX or rgb(r, g, b)" value={input} onChange={setInput} rows={1}/>
    output=result?`${result.hex}\n${result.css}`:''
    error=result?'':'Enter opaque HEX or integer RGB channels from 0 to 255.'
    preview=result&&<div className="resource-color-swatch" role="img" style={{backgroundColor:result.hex}} aria-label={`Color preview ${result.hex}`}/>
  } else if(kind==='similar-colors') {
    const pairs=similarColors(input,a)
    controls=<><TextField label="Color list (up to 60 opaque HEX values)" value={input} onChange={setInput}/><Slider label="RGB distance threshold" value={a} onChange={setA} max={100}/></>
    output=pairs?pairs.length?pairs.map(pair=>`${pair.a} ↔ ${pair.b}: ${pair.distance.toFixed(2)} RGB distance`).join('\n'):'No candidate pairs within this threshold.':''
    error=pairs?'':'Enter 2–60 valid opaque HEX values.'
  } else if(kind==='spacing') {
    const suggestions=spacingSuggestions(input,other)
    const difference=(from:number,to:number)=>to===from?'no change':`${to>from?'+':'−'}${Math.abs(to-from)}px`
    controls=<><TextField label="Current spacing values (px)" value={input} onChange={value=>{setInput(value);setManual({})}} rows={2}/><TextField label="Approved scale (px)" value={other} onChange={value=>{setOther(value);setManual({})}} rows={2}/>{suggestions?.map((item,index)=><label key={index}>Mapping for {item.value}px<input type="number" min="0" step="any" value={manual[index]??item.mapped} onChange={event=>setManual(previous=>({...previous,[index]:event.target.value}))}/></label>)}</>
    const valid=suggestions&&suggestions.every((_,index)=>manual[index]===undefined||manual[index].trim()!==''&&Number.isFinite(Number(manual[index]))&&Number(manual[index])>=0)
    output=valid?suggestions.map((item,index)=>{
      const chosen=manual[index]===undefined?item.mapped:Number(manual[index])
      const tie=manual[index]===undefined&&item.tie!==undefined?`; ${item.tie}px is equally close`:''
      return `${item.value}px → ${chosen}px (${difference(item.value,chosen)}${tie})`
    }).join('\n')+'\nReview grouping before applying.':''
    error=valid?'':'Use finite nonnegative values and at most 60 values per list.'
  } else if(kind==='token-diff') {
    const diff=tokenChanges(input,other)
    controls=<><TextField label="Before token JSON (under 100 KB)" value={input} onChange={setInput} rows={6}/><TextField label="After token JSON (under 100 KB)" value={other} onChange={setOther} rows={6}/></>
    output=diff.error?'':diff.rows.length?diff.rows.map(row=>`${row.status}: ${row.path}\n  before: ${row.before}\n  after: ${row.after}`).join('\n'):'No structural token changes.'
    error=diff.error
  } else if(kind==='type-scale') {
    controls=<><TextField label="Sample content" value={sample} onChange={setSample}/><Slider label="Heading size (px)" value={a} onChange={setA} min={18} max={64}/><Slider label="Body size (px)" value={b} onChange={setB} min={12} max={24}/><Slider label="Body line height" value={lineHeight} onChange={setLineHeight} min={1} max={2.4} step={0.05}/></>
    preview=<div className="resource-style-preview"><p style={{fontSize:a,fontWeight:600,lineHeight:1.15}}>{sample.split(/[.!?]/)[0] || 'A long project title to review'}</p><p style={{fontSize:b,lineHeight}}>{sample}</p><label style={{fontSize:b}}>Field label<input value="Example field value" readOnly/></label></div>
    output=`/* Proposed role values; verify project font */\n--type-heading: ${a}px;\n--type-body: ${b}px;\n--type-body-line-height: ${lineHeight.toFixed(2)};`
  } else {
    controls=<><TextField label="Base fictional label" value={sample} onChange={setSample} rows={2}/><Slider label="Repetitions" value={a} onChange={setA} min={1} max={8}/></>
    output=`Long label: ${Array.from({length:a},()=>sample).join(' ')}\n\nUnbroken: ProjectReference_${'X'.repeat(a*20)}\n\nEmpty optional value: [empty string]\n\nRepeated names: Northwind / Northwind\n\nMultiline error:\nThe request could not be completed.\nCheck the required field and try again.`
  }
  return <><div className="resource-tool-fields">{controls}</div>{preview}<Status error={error}/><ExportResult text={output} filename={kind==='type-scale'?'crrt-proposal.css':'crrt-review.txt'} type="text/plain"/></>
}

function ImageReview({kind}:{kind:ResourceToolKind}) {
  const [images,setImages]=useState(['',''])
  const [error,setError]=useState('')
  const [mode,setMode]=useState<'opacity'|'divider'>('opacity')
  const [mix,setMix]=useState(50),[x,setX]=useState(10),[y,setY]=useState(10),[width,setWidth]=useState(35),[height,setHeight]=useState(20)
  const [note,setNote]=useState('Review this element against the accepted outcome.')
  const [fit,setFit]=useState<'cover'|'contain'>('cover')
  const [boxWidth,setBoxWidth]=useState(600),[boxHeight,setBoxHeight]=useState(340)
  async function load(file:File|undefined,index:number) {
    if(!file) return
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>8*1024*1024){setError('Use a PNG, JPEG, or WebP image up to 8 MB.');return}
    const reader=new FileReader()
    reader.onerror=()=>setError('Could not read this local image.')
    reader.onload=()=>{
      // A renamed or corrupt file can carry an image type; accept it only if the browser can decode it.
      const data=String(reader.result), probe=new Image()
      probe.onload=()=>{setImages(previous=>previous.map((value,i)=>i===index?data:value));setError('')}
      probe.onerror=()=>setError('This file could not be opened as an image. Choose another PNG, JPEG, or WebP file.')
      probe.src=data
    }
    reader.readAsDataURL(file)
  }
  const pair=kind==='overlay'
  const output=kind==='crop'?`width: ${boxWidth}px;\nheight: ${boxHeight}px;\nobject-fit: ${fit};\nobject-position: ${x}% ${y}%;`:kind==='annotator'&&images[0]?annotatedSvg(images[0],note,x,y,width,height):`Comparison: ${mode==='opacity'?'overlay':'before/after divider'}\n${mode==='opacity'?'Opacity':'Divider'}: ${mix}%\nAlignment offset: ${x-10}%, ${y-10}%\nEvidence: local images; record viewport and build separately.`
  const annotation=kind==='annotator'&&images[0]?`SVG annotation ready (${Math.ceil(output.length/1024)} KB, image embedded). Download or copy it to share.`:undefined
  return <><p>Local PNG/JPEG/WebP files, up to 8 MB each. Match viewport, content, and state before interpreting differences.</p><div className="resource-tool-fields">{Array.from({length:pair?2:1},(_,index)=><label key={index}>{pair?(index===0?'Reference image':'Comparison image'):'Local image'}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={event=>{void load(event.target.files?.[0],index)}}/></label>)}</div><Status error={error}/>{pair?<><label>Comparison mode<select value={mode} onChange={event=>setMode(event.target.value as 'opacity'|'divider')}><option value="opacity">Overlay with opacity</option><option value="divider">Before / after divider</option></select></label><Slider label={mode==='opacity'?'Comparison opacity (%)':'Comparison divider (%)'} value={mix} onChange={setMix}/>{mode==='opacity'&&<><Slider label="Horizontal alignment" value={x} onChange={setX} max={20}/><Slider label="Vertical alignment" value={y} onChange={setY} max={20}/></>}</>:kind==='crop'?<><Slider label="Container width (px)" value={boxWidth} onChange={setBoxWidth} min={200} max={900}/><Slider label="Container height (px)" value={boxHeight} onChange={setBoxHeight} min={160} max={600}/><label>Image fit<select value={fit} onChange={event=>setFit(event.target.value as 'cover'|'contain')}><option value="cover">Cover</option><option value="contain">Contain</option></select></label><Slider label="Focal x (%)" value={x} onChange={setX}/><Slider label="Focal y (%)" value={y} onChange={setY}/></>:<><TextField label="Annotation note (export uses first 100 characters)" value={note} onChange={setNote} rows={2}/><Slider label="Marker x (%)" value={x} max={99} onChange={value=>{setX(value);setWidth(current=>Math.min(current,100-value))}}/><Slider label="Marker y (%)" value={y} max={99} onChange={value=>{setY(value);setHeight(current=>Math.min(current,100-value))}}/><Slider label="Marker width (%)" value={width} onChange={setWidth} min={1} max={100-x}/><Slider label="Marker height (%)" value={height} onChange={setHeight} min={1} max={100-y}/></>}
    <div className="resource-image-preview" style={kind==='crop'?{aspectRatio:`${boxWidth}/${boxHeight}`}:{aspectRatio:'4 / 3'}}>
      {!images[0]&&<p>Choose a local image to begin. Your file stays in this browser page.</p>}
      {images[0]&&<img src={images[0]} alt="Reference supplied for local review" style={kind==='crop'?{objectFit:fit,objectPosition:`${x}% ${y}%`}:{objectFit:'contain'}}/>}
      {pair&&images[1]&&<img src={images[1]} alt="Comparison supplied for local review" style={mode==='opacity'?{opacity:mix/100,transform:`translate(${x-10}%,${y-10}%)`}:{clipPath:`inset(0 ${100-mix}% 0 0)`}}/>}
      {kind==='annotator'&&images[0]&&<span className="resource-image-marker" style={{left:`${x}%`,top:`${y}%`,width:`${width}%`,height:`${height}%`}}/>}
    </div>
    {kind==='annotator'&&<p>{note}</p>}<ExportResult text={kind==='annotator'&&!images[0]?'':output} display={annotation} filename={kind==='annotator'?'crrt-annotation.svg':'crrt-image-review.txt'} type={kind==='annotator'?'image/svg+xml':'text/plain'}/></>
}
