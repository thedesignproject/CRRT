import { ConnectionStatus, InlineCode, PromptBlock, SetupChecklist, type SetupStep } from '@crrt/ui/crrt'
import { Button } from '@crrt/ui/components/button'
import { ExternalLink } from 'lucide-react'
import { CHROME_WEB_STORE_URL } from '../lib/chrome-extension'
import { landingRoute } from '../lib/routes'
import { scriptTag, setupPrompt } from '../lib/setup-prompt'

interface ProjectEmptyStateProps {
  /** Project public key, baked into the setup prompt. */
  projectId: string
  /** Opens Settings at the Storybook source. Omitted for people who can't manage the project. */
  onConnectStorybook?: () => void
  /** Storybook is already connected, so its optional step shows as done. */
  storybookConnected?: boolean
  /** Opens Project settings, where the site's domain is added. Omitted for people who can't manage the project. */
  onOpenSettings?: () => void
}

/**
 * Shown in the detail pane while a project has no feedback yet. The app is the one
 * required source; Storybook is an optional extra step, not an alternative to it.
 * Sites not built with React get one script tag, or the Chrome extension when nobody can change the code.
 */
export function ProjectEmptyState({ projectId, onConnectStorybook, storybookConnected = false, onOpenSettings }: ProjectEmptyStateProps) {
  const steps: SetupStep[] = [
    { id: 'project', label: 'Create the project', done: true },
    { id: 'widget', label: 'Install the widget' },
    { id: 'pin', label: 'Leave the first pin' },
    ...(onConnectStorybook ? [{ id: 'storybook', label: 'Connect Storybook', optional: true, done: storybookConnected, onSelect: onConnectStorybook }] : []),
  ]

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-170 flex-col gap-6 px-6 py-12">
        <header className="flex flex-col gap-2">
          <h2 className="text-2xl leading-tight font-semibold tracking-tight text-text-strong">Bring feedback into this project</h2>
          <p className="text-text-body">Paste this into your coding agent. Feedback then lands here with its page and screenshot attached.</p>
        </header>
        <SetupChecklist steps={steps} />
        <PromptBlock
          highlight={[projectId]}
          prompt={setupPrompt(projectId)}
          header={<span className="px-1.5 font-medium text-text-body">Paste this into your coding agent</span>}
        />
        <ConnectionStatus
          state="waiting"
          waitingFor={<>Waiting for the first pin on <InlineCode>{projectId}</InlineCode></>}
          hint="Open your app and click the carrot."
        />
        <section aria-labelledby="no-react-install" className="flex flex-col gap-3 border-t border-border pt-6">
          <div className="flex flex-col gap-1">
            <h3 id="no-react-install" className="text-sm font-semibold text-text-strong">Site not built with React?</h3>
            <p className="text-sm text-text-body">Add this tag to your site’s <InlineCode>&lt;head&gt;</InlineCode>. It works on Astro, Webflow, Framer, WordPress or plain HTML.</p>
          </div>
          <PromptBlock
            highlight={[projectId]}
            prompt={scriptTag(projectId)}
            copyLabel="Copy tag"
            header={<span className="px-1.5 font-medium text-text-body">Paste this into your site’s &lt;head&gt;</span>}
          />
          <p className="text-sm text-text-body">
            Can’t change the code? Use the Chrome extension to pin feedback on any page.{' '}
            {onOpenSettings
              ? 'Add your site’s domain to this project so its feedback lands here. Once the project lists a domain, only listed domains can send feedback.'
              : 'Ask a project manager to add your site’s domain so its feedback lands here.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {/* Keeps trunk's look for these two (strong label, 10px radius, input border and fill, 16px icon), which neutral stroke and ghost don't. */}
            <Button asChild intent="neutral" emphasis="stroke" size="sm" className="rounded-10 border-transparent bg-background bg-clip-padding text-foreground shadow-none hover:bg-muted hover:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50">
              <a href={CHROME_WEB_STORE_URL} target="_blank" rel="noopener noreferrer">
                Add to Chrome <ExternalLink aria-hidden="true" className="size-4" />
              </a>
            </Button>
            {onOpenSettings && (
              <Button type="button" intent="neutral" emphasis="ghost" size="sm" onClick={onOpenSettings} className="rounded-10 bg-clip-padding text-foreground hover:bg-muted hover:text-foreground dark:hover:bg-muted/50">
                Add your domain
              </Button>
            )}
          </div>
        </section>
        <p className="text-sm text-text-subtle">
          Need more detail? <a href={landingRoute('/docs/install')} target="_blank" rel="noopener noreferrer" className="font-medium text-text-strong hover:underline">Read the install guide →</a>
        </p>
      </div>
    </div>
  )
}
