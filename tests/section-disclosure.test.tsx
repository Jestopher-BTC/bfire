/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Disclosure, EmptyNote, SectionHeading } from '../src/components/Section'

afterEach(() => {
  cleanup()
})

describe('shared section heading and disclosure', () => {
  it('renders a serif section heading, an empty note, and a counted disclosure', async () => {
    const user = userEvent.setup()
    render(
      <section>
        <SectionHeading>Wallet</SectionHeading>
        <EmptyNote data-no-active-trades="true">No active trades</EmptyNote>
        <Disclosure title="Completed trades" count={7}>
          <p>Settled camera</p>
        </Disclosure>
      </section>,
    )

    expect(screen.getByRole('heading', { name: 'Wallet' }).className).toContain('section-heading')
    expect(screen.getByText('No active trades').className).toContain('empty-note')
    const summary = screen.getByText('Completed trades').closest('summary') as HTMLElement
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(summary.querySelector('.disclosure-count')?.textContent).toBe('7')
    expect((summary.closest('details') as HTMLDetailsElement).open).toBe(false)

    await user.click(summary)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    expect((summary.closest('details') as HTMLDetailsElement).open).toBe(true)
    expect(screen.getByText('Settled camera')).toBeTruthy()
  })
})
