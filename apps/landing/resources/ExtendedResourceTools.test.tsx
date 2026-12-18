import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExtendedResourceTools as ToolSurface } from './ExtendedResourceTools'
import { resources } from './content'
import type { ResourceToolKind } from './model'
import { utilityDefinitions } from './utilityDefinitions'

function ExtendedResourceTools({kind}:{kind:ResourceToolKind}) { return <ToolSurface kind={kind} config={resources.find(resource=>resource.tool===kind)!.toolConfig}/> }

// Local files: FileReader yields a data URL; the Image probe decodes it unless it is marked BAD.
function stubImages(result='data:image/png;base64,AAA') {
  const readers:{onerror:()=>void}[]=[]
  class FakeReader { result=result; onload:()=>void=()=>{}; onerror:()=>void=()=>{}; constructor(){readers.push(this)} readAsDataURL(){this.onload()} }
  class FakeImage { onload:()=>void=()=>{}; onerror:()=>void=()=>{}; set src(value:string){ if(value.includes('BAD')) this.onerror(); else this.onload() } }
  vi.stubGlobal('FileReader',FakeReader)
  vi.stubGlobal('Image',FakeImage)
  return readers
}
const png=()=>new File(['pixel'],'ok.png',{type:'image/png'})

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()})
const output=()=>screen.getByLabelText('Generated output')
// Downloads are built on click; capture the Blob and the anchor that would save it.
function stubDownloads() {
  const blobs:Blob[]=[], anchors:HTMLAnchorElement[]=[]
  vi.spyOn(URL,'createObjectURL').mockImplementation(blob=>{blobs.push(blob as Blob);return 'blob:local'})
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{})
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){anchors.push(this)})
  return {blobs,anchors,revoke}
}
it.each(utilityDefinitions)('renders a distinct usable surface for $name',item=>{
  render(<ExtendedResourceTools kind={item.kind}/>)
  expect(screen.getByRole('heading',{name:item.name})).toBeInTheDocument()
  expect(output()).toBeInTheDocument()
  expect(screen.getByText(/Nothing is submitted automatically/)).toBeInTheDocument()
})
it('preserves editable component-state records and exports them',()=>{
  render(<ExtendedResourceTools kind="state-matrix"/>)
  fireEvent.change(screen.getByLabelText('State'),{target:{value:'Original target changed'}})
  expect(output()).toHaveTextContent('Original target changed')
  fireEvent.click(screen.getByRole('button',{name:'Add row'}))
  fireEvent.change(screen.getByLabelText('State'),{target:{value:'Second explicit record'}})
  fireEvent.change(screen.getByLabelText('Status'),{target:{value:'Failed'}})
  expect(output()).toHaveTextContent('Failed')
  expect(output()).toHaveTextContent('Second explicit record')
  fireEvent.change(screen.getByLabelText('Row to edit'),{target:{value:'0'}})
  expect(screen.getByLabelText('State')).toHaveValue('Original target changed')
  fireEvent.click(screen.getByRole('button',{name:'Remove row'}))
  expect(output()).not.toHaveTextContent('Original target changed')
})
it('limits table growth and keeps one review row',()=>{
  render(<ExtendedResourceTools kind="state-matrix"/>)
  for(let i=0;i<7;i++)fireEvent.click(screen.getByRole('button',{name:'Remove row'}))
  expect(screen.getByRole('button',{name:'Remove row'})).toBeDisabled()
  for(let i=1;i<60;i++)fireEvent.click(screen.getByRole('button',{name:'Add row'}))
  expect(screen.getByRole('button',{name:'Add row'})).toBeDisabled()
})
it('converts channel notation and rejects invalid input',()=>{
  render(<ExtendedResourceTools kind="hex-rgb"/>)
  fireEvent.change(screen.getByLabelText('HEX or rgb(r, g, b)'),{target:{value:'rgb(1, 2, 3)'}})
  expect(output()).toHaveTextContent('#010203')
  fireEvent.change(screen.getByLabelText('HEX or rgb(r, g, b)'),{target:{value:'invalid'}})
  expect(screen.getByText(/Enter opaque/)).toBeInTheDocument()
})
it('finds review candidates without silently merging roles',()=>{
  render(<ExtendedResourceTools kind="similar-colors"/>)
  fireEvent.change(screen.getByLabelText(/Color list/),{target:{value:'#000000 #000001 #ffffff'}})
  fireEvent.change(screen.getByLabelText(/RGB distance/),{target:{value:1}})
  expect(output()).toHaveTextContent('1.00 RGB distance')
  fireEvent.change(screen.getByLabelText(/RGB distance/),{target:{value:0}})
  expect(output()).toHaveTextContent('No candidate pairs')
  fireEvent.change(screen.getByLabelText(/Color list/),{target:{value:'invalid'}})
  expect(screen.getByText(/Enter 2–60/)).toBeInTheDocument()
})
it('allows a human spacing override and rejects invalid maps',()=>{
  render(<ExtendedResourceTools kind="spacing"/>)
  expect(output()).toHaveTextContent('10px → 8px (−2px; 12px is equally close)')
  fireEvent.change(screen.getByLabelText('Mapping for 10px'),{target:{value:'11'}})
  expect(output()).toHaveTextContent('10px → 11px (+1px)')
  expect(output()).not.toHaveTextContent('10px → 11px (+1px;')
  fireEvent.change(screen.getByLabelText('Mapping for 10px'),{target:{value:''}})
  expect(screen.getByRole('button',{name:'Copy result'})).toBeDisabled()
  fireEvent.change(screen.getByLabelText(/Current spacing/),{target:{value:'20'}})
  fireEvent.change(screen.getByLabelText(/Approved scale/),{target:{value:'8, 16, 24'}})
  expect(output()).toHaveTextContent('20px → 16px (−4px; 24px is equally close)')
  fireEvent.change(screen.getByLabelText(/Current spacing/),{target:{value:'16'}})
  expect(output()).toHaveTextContent('16px → 16px (no change)')
  fireEvent.change(screen.getByLabelText(/Approved scale/),{target:{value:'invalid'}})
  expect(screen.getByText(/Use finite nonnegative/)).toBeInTheDocument()
})
it('shows changed tokens, identical inputs, and invalid JSON explicitly',()=>{
  const {container}=render(<ExtendedResourceTools kind="token-diff"/>)
  const status=container.querySelector('p[role="status"]')!
  expect(output()).toHaveTextContent('Changed: /color/text')
  fireEvent.change(screen.getByLabelText(/Before token JSON/),{target:{value:'{}'}})
  fireEvent.change(screen.getByLabelText(/After token JSON/),{target:{value:'{}'}})
  expect(output()).toHaveTextContent('No structural token changes')
  expect(status).toBeEmptyDOMElement()
  fireEvent.change(screen.getByLabelText(/After token JSON/),{target:{value:'{'}})
  expect(screen.getByRole('button',{name:'Copy result'})).toBeDisabled()
  // Same element: the live region was mounted before the error appeared.
  expect(status).toHaveTextContent(/^Check the JSON syntax: /)
})
it('previews heading, body size, and line height from the sample content',async()=>{
  const {blobs,anchors,revoke}=stubDownloads()
  render(<ExtendedResourceTools kind="type-scale"/>)
  fireEvent.change(screen.getByLabelText('Sample content'),{target:{value:'Quarterly roadmap. Body copy follows.'}})
  fireEvent.change(screen.getByLabelText(/Body line height/),{target:{value:'1.3'}})
  expect(screen.getByText('Quarterly roadmap')).toBeInTheDocument()
  expect(output()).toHaveTextContent('--type-body-line-height: 1.30')
  fireEvent.click(screen.getByRole('button',{name:'Download output'}))
  expect(anchors[0].download).toBe('crrt-proposal.css')
  expect(blobs[0].type).toBe('text/plain')
  expect(await blobs[0].text()).toContain('--type-body-line-height: 1.30')
  await new Promise(resolve=>setTimeout(resolve))
  expect(revoke).toHaveBeenCalledWith('blob:local')
  fireEvent.change(screen.getByLabelText('Sample content'),{target:{value:''}})
  expect(screen.getByText('A long project title to review')).toBeInTheDocument()
})
it('starts the stress-text repetitions inside the slider range',()=>{
  render(<ExtendedResourceTools kind="stress-text"/>)
  const slider=screen.getByRole('slider')
  expect(Number(slider.getAttribute('value') ?? (slider as HTMLInputElement).value)).toBeLessThanOrEqual(Number(slider.getAttribute('max')))
  expect(screen.getByText(/Repetitions: 3/)).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Base fictional label'),{target:{value:'A deliberately long fictional label'}})
  expect(output()).toHaveTextContent('A deliberately long fictional label')
})
it('keeps image files local, validates formats, and summarizes the annotation instead of printing it',async()=>{
  const readers=stubImages(), {blobs,anchors}=stubDownloads()
  render(<ExtendedResourceTools kind="annotator"/>)
  const input=screen.getByLabelText('Local image')
  fireEvent.change(input,{target:{files:[]}})
  fireEvent.change(input,{target:{files:[new File(['text'],'bad.svg',{type:'image/svg+xml'})]}})
  expect(screen.getByText(/Use a PNG/)).toBeInTheDocument()
  await act(async()=>fireEvent.change(input,{target:{files:[png()]}}))
  fireEvent.change(screen.getByLabelText(/Annotation note/),{target:{value:'<script>example</script>'}})
  screen.getAllByRole('slider').forEach(slider=>fireEvent.change(slider,{target:{value:'25'}}))
  expect(output()).toHaveTextContent(/SVG annotation ready \(\d+ KB, image embedded\)/)
  expect(output()).not.toHaveTextContent('base64')
  fireEvent.click(screen.getByRole('button',{name:'Download SVG'}))
  expect(anchors[0].download).toBe('crrt-annotation.svg')
  expect(blobs[0].type).toBe('image/svg+xml')
  expect(await blobs[0].text()).toContain('&lt;script&gt;example&lt;/script&gt;')
  act(()=>readers[readers.length-1].onerror())
  expect(screen.getByText(/Could not read/)).toBeInTheDocument()
})
it('rejects a file that has an image type but cannot be decoded',async()=>{
  stubImages('data:image/png;base64,BAD')
  render(<ExtendedResourceTools kind="crop"/>)
  await act(async()=>fireEvent.change(screen.getByLabelText('Local image'),{target:{files:[png()]}}))
  expect(screen.getByText(/could not be opened as an image/)).toBeInTheDocument()
  expect(screen.queryByRole('img')).toBeNull()
})
it.each(['overlay','crop'] as const)('previews supplied local images for %s',async kind=>{
  stubImages()
  render(<ExtendedResourceTools kind={kind}/>)
  for(const input of screen.getAllByLabelText(kind==='crop'?'Local image':/Reference image|Comparison image/))await act(async()=>fireEvent.change(input,{target:{files:[png()]}}))
  for(const slider of screen.getAllByRole('slider'))fireEvent.change(slider,{target:{value:'20'}})
  if(kind==='crop')fireEvent.change(screen.getByLabelText('Image fit'),{target:{value:'contain'}})
  expect(screen.getAllByRole('img')).toHaveLength(kind==='crop'?1:2)
  expect(output().textContent!.length).toBeGreaterThan(20)
})
it('switches the overlay to a before/after divider',async()=>{
  stubImages()
  render(<ExtendedResourceTools kind="overlay"/>)
  for(const input of screen.getAllByLabelText(/Reference image|Comparison image/))await act(async()=>fireEvent.change(input,{target:{files:[png()]}}))
  fireEvent.change(screen.getByLabelText('Comparison mode'),{target:{value:'divider'}})
  fireEvent.change(screen.getByLabelText(/Comparison divider/),{target:{value:'30'}})
  expect(screen.getByAltText('Comparison supplied for local review')).toHaveStyle({clipPath:'inset(0 70% 0 0)'})
  expect(screen.queryByLabelText(/Horizontal alignment/)).toBeNull()
  expect(output()).toHaveTextContent('before/after divider')
})

it('retains readable instructions when the tool configuration is missing',()=>{render(<ToolSurface kind="hex-rgb"/>);expect(screen.getByText(/Tool configuration is unavailable/)).toBeInTheDocument()})
