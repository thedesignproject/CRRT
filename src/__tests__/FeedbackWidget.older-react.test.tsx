import { act, fireEvent, render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { expect, it, vi } from 'vitest'
import { FeedbackWidget } from '../components/FeedbackWidget'

// Before 19.2, React has no <Activity> and skips insertion cleanups when it removes a suspended component.
vi.mock('react', async (original) => {
  const { Activity: _, ...react } = await original<typeof import('react') & { Activity?: unknown }>()
  return { ...react, useInsertionEffect: (effect: () => void, deps: unknown[]) => react.useInsertionEffect(() => { effect() }, deps) }
})

it('leaves the host app alone once a suspended widget is removed', async () => {
  let finish!: () => void, waiting: Promise<void> | null = null
  const Neighbour = () => { if (waiting) throw waiting; return null }
  const conversation = {
    feedback: [], selection: 'Quote', authorName: 'Ada', errorMessage: () => '', onClearSelection: vi.fn(),
    onComment: vi.fn(() => new Promise<void>((resolve) => { finish = resolve })),
  }
  const tree = () => <Suspense fallback="Loading"><Neighbour /><FeedbackWidget projectId="p" conversation={conversation} /></Suspense>
  const view = render(tree())
  fireEvent.change(screen.getByLabelText('Leave feedback'), { target: { value: 'A note' } })
  await act(async () => { fireEvent.click(screen.getByLabelText('Add feedback')) })
  waiting = new Promise(() => {})
  await act(async () => { view.rerender(tree()) })
  view.rerender(<></>)
  conversation.onClearSelection.mockClear()
  await act(async () => { finish() })
  expect(conversation.onComment).toHaveBeenCalledOnce()
  expect(conversation.onClearSelection).not.toHaveBeenCalled()
})
