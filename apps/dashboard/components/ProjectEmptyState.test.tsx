import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ProjectEmptyState } from './ProjectEmptyState'
import { landingRoute } from '../lib/routes'
import { scriptTag, setupPrompt } from '../lib/setup-prompt'
import { CHROME_WEB_STORE_URL } from '../lib/chrome-extension'

describe('ProjectEmptyState', () => {
  it('gives one setup prompt and keeps Storybook an optional step', () => {
    const onConnectStorybook = vi.fn()
    render(<ProjectEmptyState projectId="project-1" onConnectStorybook={onConnectStorybook} />)
    expect(screen.getByRole('heading', { name: 'Bring feedback into this project' })).toBeInTheDocument()
    expect(document.querySelector('pre')).toHaveTextContent(setupPrompt('project-1').replace(/\s+/g, ' '), { normalizeWhitespace: true })
    expect(screen.getByText('1/3')).toBeInTheDocument()
    expect(screen.getByText('Install the widget').closest('li')).toHaveAttribute('aria-current', 'step')
    fireEvent.click(screen.getByRole('button', { name: 'Connect Storybook' }))
    expect(onConnectStorybook).toHaveBeenCalledOnce()
    expect(screen.queryByRole('tab')).toBeNull()
  })

  it('marks the Storybook step done once it is connected', () => {
    render(<ProjectEmptyState projectId="project-1" onConnectStorybook={vi.fn()} storybookConnected />)
    expect(screen.queryByRole('button', { name: 'Connect Storybook' })).toBeNull()
    expect(screen.getByText('Connect Storybook').closest('li')).toHaveTextContent('(done)')
  })

  it('leaves Storybook out for people who cannot manage it', () => {
    render(<ProjectEmptyState projectId="project-1" />)
    expect(screen.queryByText('Connect Storybook')).toBeNull()
    expect(screen.getByRole('link', { name: 'Read the install guide →' })).toHaveAttribute('href', landingRoute('/docs/install'))
  })

  it('offers the Chrome extension to sites not built with React', () => {
    const onOpenSettings = vi.fn()
    render(<ProjectEmptyState projectId="project-1" onOpenSettings={onOpenSettings} />)
    const section = screen.getByRole('region', { name: 'Site not built with React?' })
    expect(section.querySelector('pre')).toHaveTextContent(scriptTag('project-1'))
    expect(within(section).getByRole('button', { name: 'Copy tag' })).toBeInTheDocument()
    expect(section).toHaveTextContent('Can’t change the code? Use the Chrome extension')
    expect(section).toHaveTextContent('Add your site’s domain to this project so its feedback lands here. Once the project lists a domain, only listed domains can send feedback.')
    expect(screen.getByRole('link', { name: 'Add to Chrome' })).toHaveAttribute('href', CHROME_WEB_STORE_URL)
    fireEvent.click(screen.getByRole('button', { name: 'Add your domain' }))
    expect(onOpenSettings).toHaveBeenCalledOnce()
  })

  it('asks a project manager for the domain when the viewer cannot change settings', () => {
    render(<ProjectEmptyState projectId="project-1" />)
    expect(screen.getByRole('region', { name: 'Site not built with React?' })).toHaveTextContent('Ask a project manager to add your site’s domain')
    expect(screen.getByRole('link', { name: 'Add to Chrome' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add your domain' })).toBeNull()
  })
})
