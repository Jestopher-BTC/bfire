/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { TutorialRelayConfirm } from '../src/components/TutorialV03Scenes'

function stubMotion(reduced: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: reduced && query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('tutorial connection light illustration', () => {
  it('shows the finished reply at once when motion is reduced', () => {
    stubMotion(true)
    const onDone = vi.fn()
    render(<TutorialRelayConfirm onDone={onDone} />)
    expect(screen.getByText('✓✓ seen by the other side')).toBeTruthy()
    expect(screen.getByText('The other side has the offer. They can Accept or Decline.')).toBeTruthy()
    expect(document.querySelector('[data-tutorial-relay-pending]')).toBeNull()
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('turns the waiting bars into a finished reply instead of leaving them loading', async () => {
    stubMotion(false)
    const onDone = vi.fn()
    render(<TutorialRelayConfirm onDone={onDone} />)
    expect(document.querySelector('[data-tutorial-relay-pending]')).toBeTruthy()
    expect(screen.queryByText('The other side has the offer. They can Accept or Decline.')).toBeNull()

    await waitFor(() => {
      expect(screen.getByText('✓✓ seen by the other side')).toBeTruthy()
      expect(screen.getByText('The other side has the offer. They can Accept or Decline.')).toBeTruthy()
    }, { timeout: 2500 })
    expect(document.querySelector('[data-tutorial-relay-pending]')).toBeNull()
    expect(onDone).toHaveBeenCalledTimes(1)
  })
})
