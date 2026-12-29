import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const bootstrap = vi.hoisted(() => ({ root: undefined as { unmount: () => void } | undefined }))
vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  return { ...actual, createRoot: (...args: Parameters<typeof actual.createRoot>) => {
    const root = actual.createRoot(...args)
    bootstrap.root ??= root
    return root
  } }
})

vi.mock('../lib/local-workspace-panel',()=>({LocalWorkspacePanel:({billingUrl}:{billingUrl:string})=><a href={billingUrl}>Local billing</a>}))
const sendMessage = vi.fn()
vi.mock('wxt/browser', () => ({ browser: { runtime: { sendMessage } } }))
const listExtensionProjects = vi.hoisted(() => vi.fn())
const getCurrentPage = vi.hoisted(() => vi.fn())
const resolveProjectForPage = vi.hoisted(() => vi.fn())
const setActiveProject = vi.hoisted(() => vi.fn())
const setProjectForPage = vi.hoisted(() => vi.fn())
const matchingProjects = vi.hoisted(() => vi.fn())
vi.mock('../lib/comments-api', () => ({ listExtensionProjects }))
vi.mock('../lib/project-context', () => ({ getCurrentPage, matchingProjects, resolveProjectForPage, setActiveProject, setProjectForPage }))
const isCapturingRecording = vi.hoisted(() => vi.fn())
vi.mock('../lib/recording-capture', () => ({ isCapturingRecording }))
const acceptDisclosure = vi.hoisted(() => vi.fn())
const hasAcceptedDisclosure = vi.hoisted(() => vi.fn())
vi.mock('../lib/disclosure', () => ({
  acceptDisclosure,
  hasAcceptedDisclosure,
  publicCrrtUrl: (path: string) => `https://crrt.ai${path}`,
}))

document.body.innerHTML = '<div id="root"></div>'
// The entrypoint mounts immediately. Finish and dispose that bootstrap render
// before individual tests reset its mocks and render their own popup.
hasAcceptedDisclosure.mockResolvedValue(false)
let Popup: typeof import('../entrypoints/popup/main')['Popup']
await act(async () => { ({ Popup } = await import('../entrypoints/popup/main')) })
act(() => bootstrap.root!.unmount())

beforeEach(() => {
  sendMessage.mockReset()
  isCapturingRecording.mockReset().mockResolvedValue(false)
  listExtensionProjects.mockReset().mockResolvedValue([])
  getCurrentPage.mockReset().mockResolvedValue({ tabId: 7, url: 'https://store.example.com/products' })
  resolveProjectForPage.mockReset().mockResolvedValue(null)
  setActiveProject.mockReset().mockResolvedValue(undefined)
  setProjectForPage.mockReset().mockResolvedValue(undefined)
  matchingProjects.mockReset().mockReturnValue([])
  acceptDisclosure.mockReset().mockResolvedValue(undefined)
  hasAcceptedDisclosure.mockReset().mockResolvedValue(true)
  document.body.innerHTML = ''
  vi.stubEnv('WXT_DASHBOARD_URL', 'http://127.0.0.1:5173/dashboard/')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('extension popup', () => {
  it('requires versioned disclosure before reading auth or page context', async () => {
    hasAcceptedDisclosure.mockReset().mockResolvedValue(false)
    sendMessage.mockResolvedValueOnce({ ok: true, data: null })
    const view = render(<Popup />)
    expect(await screen.findByRole('heading', { name: 'Before you drop a carrot' })).toBeInTheDocument()
    expect(screen.getByText(/screenshots are captured only/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', 'https://crrt.ai/privacy')
    expect(screen.getByRole('link', { name: 'Support' })).toHaveAttribute('href', 'https://crrt.ai/support')
    expect(sendMessage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'I understand — continue' }))
    await screen.findByText('Sign in to CRRT')
    expect(acceptDisclosure).toHaveBeenCalledOnce()
    expect(sendMessage).toHaveBeenCalledWith({ type: 'auth:get' })
    view.unmount()
  })

  it('reports disclosure persistence failures without starting authentication', async () => {
    hasAcceptedDisclosure.mockReset().mockResolvedValue(false)
    acceptDisclosure.mockRejectedValueOnce(new Error('Storage unavailable')).mockRejectedValueOnce('offline')
    const view = render(<Popup />)
    await screen.findByRole('heading', { name: 'Before you drop a carrot' })
    fireEvent.click(screen.getByRole('button', { name: 'I understand — continue' }))
    expect(await screen.findByText('Storage unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'I understand — continue' }))
    expect(await screen.findByText('Could not save your choice')).toBeInTheDocument()
    expect(sendMessage).not.toHaveBeenCalled()
    view.unmount()
  })

  it('signs in through CRRT, activates commenting, and signs out', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: null })
    const { unmount } = render(<Popup />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    await screen.findByText('Sign in to CRRT')
    expect(screen.getByText(/password stays out/)).toBeInTheDocument()
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with CRRT' }))
    await screen.findByText('Signed in as u@example.com')
    expect(sendMessage).toHaveBeenCalledWith({ type: 'auth:hosted-sign-in', intent: 'signin' })
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', 'http://127.0.0.1:5173/dashboard/?view=extension-comments')
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('rel', 'noopener noreferrer')

    const close = vi.spyOn(window, 'close').mockImplementation(() => {})
    sendMessage.mockResolvedValueOnce({ ok: true })
    fireEvent.click(screen.getByRole('button', { name: 'Start commenting' }))
    await waitFor(() => expect(close).toHaveBeenCalled())

    sendMessage.mockResolvedValueOnce({ ok: true })
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByText('Sign in to CRRT')
    unmount()
  })

  it('shows load and action errors including malformed background responses', async () => {
    sendMessage.mockRejectedValueOnce(new Error('load failed'))
    let view = render(<Popup />)
    await screen.findByRole('alert'); expect(screen.getByText('load failed')).toBeInTheDocument(); view.unmount()

    sendMessage.mockRejectedValueOnce('load failed')
    view = render(<Popup />)
    await screen.findByRole('alert'); expect(screen.getByText('Could not load CRRT')).toBeInTheDocument(); view.unmount()

    sendMessage.mockResolvedValueOnce({ ok: true, data: null })
    view = render(<Popup />); await screen.findByText('Sign in to CRRT')
    sendMessage.mockResolvedValueOnce({ ok: false, error: 'wrong password' })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with CRRT' })); await screen.findByText('wrong password')
    sendMessage.mockRejectedValueOnce('bad')
    fireEvent.click(screen.getByRole('button', { name: 'Create account' })); await screen.findByText('Could not open CRRT sign-in'); view.unmount()

    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    view = render(<Popup />); await screen.findByText('Signed in as u@example.com')
    sendMessage.mockResolvedValueOnce(undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Start commenting' })); await screen.findByText('Extension background is unavailable')
    sendMessage.mockRejectedValueOnce('bad')
    fireEvent.click(screen.getByRole('button', { name: 'Start commenting' })); await screen.findByText('Could not start commenting')
    sendMessage.mockRejectedValueOnce(new Error('logout down'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' })); await screen.findByText('logout down')
    sendMessage.mockRejectedValueOnce('bad')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' })); await screen.findByText('Sign out failed'); view.unmount()
  })

  it('selects a project or private feedback destination', async () => {
    const projects = [
      { publicKey: 'p1', name: 'Storefront', allowedOrigins: ['store.example.com'] },
      { publicKey: 'p2', name: 'Dashboard', allowedOrigins: [], role: 'guest' as const, capabilities: ['feedback:read', 'feedback:create'] },
    ]
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    listExtensionProjects.mockResolvedValueOnce(projects)
    resolveProjectForPage.mockResolvedValueOnce({ publicKey: 'p1', name: 'Storefront' })
    const view = render(<Popup />)
    const destination = await screen.findByRole('combobox', { name: 'Feedback destination' })
    expect(destination).toHaveValue('p1')
    expect(screen.getByText('store.example.com')).toBeInTheDocument()
    expect(screen.getByText('Project collaborators')).toBeInTheDocument()
    expect(resolveProjectForPage).toHaveBeenCalledWith('https://store.example.com/products', projects)

    fireEvent.change(destination, { target: { value: 'p2' } })
    await waitFor(() => expect(setProjectForPage).toHaveBeenCalledWith('https://store.example.com/products', {
      publicKey: 'p2', name: 'Dashboard', role: 'guest', capabilities: ['feedback:read', 'feedback:create'],
    }))
    expect(destination).toHaveValue('p2')

    fireEvent.change(destination, { target: { value: '' } })
    await waitFor(() => expect(setProjectForPage).toHaveBeenCalledWith('https://store.example.com/products', null))
    expect(destination).toHaveValue('')
    view.unmount()
  })

  it('reports project selection failures without changing the destination', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    listExtensionProjects.mockResolvedValueOnce([{ publicKey: 'p1', name: 'Storefront', allowedOrigins: [] }])
    const view = render(<Popup />)
    const destination = await screen.findByRole('combobox', { name: 'Feedback destination' })

    setProjectForPage.mockRejectedValueOnce(new Error('storage unavailable'))
    fireEvent.change(destination, { target: { value: 'p1' } })
    await screen.findByText('storage unavailable')
    expect(destination).toHaveValue('')

    setProjectForPage.mockRejectedValueOnce('offline')
    fireEvent.change(destination, { target: { value: 'p1' } })
    await screen.findByText('Could not save feedback destination')
    expect(destination).toHaveValue('')
    view.unmount()
  })

  it('uses the unique project resolved from the current page domain', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    const projects = [{ publicKey: 'store', name: 'Storefront', allowedOrigins: ['store.example.com'] }]
    listExtensionProjects.mockResolvedValueOnce(projects)
    resolveProjectForPage.mockResolvedValueOnce({ publicKey: 'store', name: 'Storefront' })
    const view = render(<Popup />)
    expect(await screen.findByRole('combobox', { name: 'Feedback destination' })).toHaveValue('store')
    expect(resolveProjectForPage).toHaveBeenCalledWith('https://store.example.com/products', projects)
    view.unmount()
  })

  it('uses the popup fallback selection when the active tab is unsupported', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    getCurrentPage.mockResolvedValueOnce(null)
    listExtensionProjects.mockResolvedValueOnce([{ publicKey: 'store', name: 'Storefront', allowedOrigins: [] }])
    const view = render(<Popup />)
    const destination = await screen.findByRole('combobox', { name: 'Feedback destination' })
    expect(screen.getByText('Open a regular website to start commenting.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start commenting' })).toBeDisabled()
    fireEvent.change(destination, { target: { value: 'store' } })
    await waitFor(() => expect(setActiveProject).toHaveBeenCalledWith({ publicKey: 'store', name: 'Storefront' }))
    expect(setProjectForPage).not.toHaveBeenCalled()
    view.unmount()
  })

  it('shows the page and a loading state instead of empty-project notices while projects load', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    let finish!: (value: unknown[]) => void
    listExtensionProjects.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const view = render(<Popup />)
    expect(await screen.findByText('store.example.com')).toBeInTheDocument()
    expect(screen.getByText('Checking projects…')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Feedback destination' })).toBeDisabled()
    expect(screen.getByRole('option', { name: 'Loading projects…' })).toBeInTheDocument()
    expect(screen.queryByText('Unavailable in Chrome')).not.toBeInTheDocument()
    expect(screen.queryByText(/No shared projects yet/)).not.toBeInTheDocument()
    finish([])
    expect(await screen.findByText('No shared projects yet. You can still leave private feedback.')).toBeInTheDocument()
    view.unmount()
  })

  it('keeps private feedback usable when the project list fails to load', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    listExtensionProjects.mockRejectedValueOnce(new Error('Network down'))
    const view = render(<Popup />)
    expect(await screen.findByText('Network down')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Feedback destination' })).toBeEnabled()
    expect(screen.getByText('Only you')).toBeInTheDocument()
    view.unmount()

    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    getCurrentPage.mockResolvedValueOnce(null)
    listExtensionProjects.mockRejectedValueOnce(new Error('Network down'))
    const restricted = render(<Popup />)
    expect(await screen.findByText('Open a regular website to start commenting.')).toBeInTheDocument()
    restricted.unmount()
  })

  it('explains empty and ambiguous project resolution without guessing', async () => {
    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    let view = render(<Popup />)
    expect(await screen.findByText('No shared projects yet. You can still leave private feedback.')).toBeInTheDocument()
    expect(screen.getByText('Only you')).toBeInTheDocument()
    view.unmount()

    sendMessage.mockResolvedValueOnce({ ok: true, data: { email: 'u@example.com', accessToken: 't' } })
    listExtensionProjects.mockResolvedValueOnce([
      { publicKey: 'one', name: 'One', allowedOrigins: ['store.example.com'] },
      { publicKey: 'two', name: 'Two', allowedOrigins: ['store.example.com'] },
    ])
    matchingProjects.mockReturnValueOnce([{ publicKey: 'one' }, { publicKey: 'two' }])
    view = render(<Popup />)
    expect(await screen.findByText('More than one project matches this page. Choose the destination.')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Feedback destination' })).toHaveValue('')
    view.unmount()
  })
})

it('starts the local widget without signing in',async()=>{
 sendMessage.mockResolvedValue({ok:true,data:null})
 render(<Popup />)
 const button=await screen.findByRole('button',{name:'Try local feedback'})
 await waitFor(()=>expect(button).not.toBeDisabled())
 fireEvent.click(button)
 await waitFor(()=>expect(sendMessage).toHaveBeenCalledWith({type:'comment:activate',page:{tabId:7,origin:'https://store.example.com'}}))
})

it('asks signed-out people to sign in before recording, then lets them start',async()=>{
 sendMessage.mockResolvedValueOnce({ok:true,data:null})
 const close=vi.spyOn(window,'close').mockImplementation(()=>{})
 render(<Popup />)
 const button=await screen.findByRole('button',{name:/Try CRRT Record.*Free with an account/})
 sendMessage.mockResolvedValue({ok:true,data:{email:'u@example.com',accessToken:'t'}})
 fireEvent.click(button)
 const record=await screen.findByRole('button',{name:/Record.*Screen, voice and marks/})
 expect(sendMessage).toHaveBeenLastCalledWith({type:'auth:hosted-sign-in',intent:'signin'})
 await waitFor(()=>expect(record).not.toBeDisabled())
 fireEvent.click(record)
 await waitFor(()=>expect(sendMessage).toHaveBeenCalledWith({type:'record:open',page:{tabId:7,origin:'https://store.example.com'}}))
 expect(close).toHaveBeenCalled()
})

it('keeps the address and tab of one lookup together when signing in loads the page again',async()=>{
 vi.spyOn(window,'close').mockImplementation(()=>{})
 getCurrentPage.mockReset().mockResolvedValueOnce({tabId:7,url:'https://store.example.com/'}).mockResolvedValueOnce({tabId:8,url:'https://other.example.com/'})
 sendMessage.mockResolvedValueOnce({ok:true,data:null})
 render(<Popup />)
 const signIn=await screen.findByRole('button',{name:'Sign in with CRRT'})
 await waitFor(()=>expect(signIn).not.toBeDisabled())
 sendMessage.mockResolvedValue({ok:true,data:{email:'u@example.com',accessToken:'t'}})
 fireEvent.click(signIn)
 expect(await screen.findByText('other.example.com')).toBeInTheDocument()
 const start=screen.getByRole('button',{name:'Start commenting'})
 await waitFor(()=>expect(start).not.toBeDisabled())
 fireEvent.click(start)
 await waitFor(()=>expect(sendMessage).toHaveBeenLastCalledWith({type:'comment:activate',page:{tabId:8,origin:'https://other.example.com'}}))
 expect(getCurrentPage).toHaveBeenCalledTimes(2)
})

it('names no page when it shows none',async()=>{
 vi.spyOn(window,'close').mockImplementation(()=>{})
 getCurrentPage.mockResolvedValue(null)
 sendMessage.mockResolvedValue({ok:true,data:{email:'u@example.com',accessToken:'t'}})
 render(<Popup />)
 const record=await screen.findByRole('button',{name:/Record.*Screen, voice and marks/})
 await waitFor(()=>expect(record).not.toBeDisabled())
 fireEvent.click(record)
 await waitFor(()=>expect(sendMessage).toHaveBeenLastCalledWith({type:'record:open',page:undefined}))
})

it('reports CRRT Record launch failures',async()=>{
 sendMessage.mockResolvedValueOnce({ok:true,data:{email:'u@example.com',accessToken:'t'}}).mockRejectedValueOnce(new Error('Recorder unavailable'))
 render(<Popup />)
 const record=await screen.findByRole('button',{name:/Record.*Screen, voice and marks/})
 await waitFor(()=>expect(record).not.toBeDisabled())
 fireEvent.click(record)
 expect(await screen.findByRole('alert')).toHaveTextContent('Recorder unavailable')
 await waitFor(()=>expect(record).not.toBeDisabled())
 sendMessage.mockRejectedValueOnce('offline')
 fireEvent.click(record)
 await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Could not open CRRT Record'))
})

it('warns once before signing out discards a recording in progress',async()=>{
 isCapturingRecording.mockResolvedValue(true)
 const confirm=vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
 vi.stubGlobal('confirm',confirm)
 sendMessage.mockResolvedValue({ok:true,data:{email:'u@example.com',accessToken:'t'}})
 render(<Popup />)
 const signOut=await screen.findByRole('button',{name:'Sign out'})
 await waitFor(()=>expect(signOut).not.toBeDisabled())
 fireEvent.click(signOut)
 await waitFor(()=>expect(confirm).toHaveBeenCalledWith('Signing out discards the recording in progress. Sign out anyway?'))
 await waitFor(()=>expect(signOut).not.toBeDisabled())
 expect(sendMessage).not.toHaveBeenCalledWith({type:'auth:sign-out'})
 fireEvent.click(signOut)
 await screen.findByText('Sign in to CRRT')
 expect(sendMessage).toHaveBeenCalledWith({type:'auth:sign-out'})
 expect(confirm).toHaveBeenCalledTimes(2)
})

it.each(['https://crrt.ai/dashboard','https://crrt.ai/dashboard/'])('resolves billing beneath the configured dashboard base %s',async base=>{
 vi.stubEnv('WXT_DASHBOARD_URL',base)
 sendMessage.mockResolvedValue({ok:true,data:null})
 const view=render(<Popup />)
 await screen.findByText('Sign in to CRRT')
 expect(screen.getByRole('link',{name:'Local billing'})).toHaveAttribute('href','https://crrt.ai/dashboard/billing')
 view.unmount()
})
