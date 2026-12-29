import { beforeEach, expect, it, vi } from 'vitest'
const { render, createRoot, applyTheme, enableDsLens } = vi.hoisted(() => {
  const render = vi.fn()
  return { render, createRoot: vi.fn(() => ({ render })), applyTheme: vi.fn(), enableDsLens: vi.fn() }
})
vi.mock('react-dom/client', () => ({ default: { createRoot } }))
vi.mock('./App', () => ({ App: () => null }))
vi.mock('../../branding/crrt/tokens.css?raw', () => ({ default: '/* dashboard tokens */' }))
vi.mock('./lib/theme', () => ({ getDashboardTheme: () => 'light', applyDashboardTheme: applyTheme }))
vi.mock('../../packages/ui/.storybook/ds-lens/app.js', () => ({ enableDsLens }))
beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  enableDsLens.mockClear()
})
it('loads the dashboard with its tokens and saved theme before rendering', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  await import('./main')
  expect(applyTheme).toHaveBeenCalledWith('light')
  expect(createRoot).toHaveBeenCalledWith(document.getElementById('root'))
  expect(render).toHaveBeenCalledOnce()
  expect(document.head.querySelector('style')?.textContent).toContain('dashboard tokens')
})

it('loads the design system lens in development only', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  vi.stubEnv('DEV', true)
  await import('./main')
  await vi.waitFor(() => expect(enableDsLens).toHaveBeenCalledOnce())

  vi.resetModules()
  enableDsLens.mockClear()
  vi.stubEnv('DEV', false)
  await import('./main')
  await new Promise((resolve) => setTimeout(resolve))
  expect(enableDsLens).not.toHaveBeenCalled()
})
