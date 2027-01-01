/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InstanceBlocked } from '../src/components/InstanceBlocked'

afterEach(() => {
  cleanup()
})

describe('second-window screen', () => {
  it('says BFire is open in another window and offers Use here instead', async () => {
    const onUseHere = vi.fn()
    const user = userEvent.setup()
    render(<InstanceBlocked onUseHere={onUseHere} />)
    expect(screen.getByRole('heading', { name: 'BFire is open in another window' })).toBeTruthy()
    expect(screen.getByText(/installed app/i)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Use here instead' }))
    expect(onUseHere).toHaveBeenCalledTimes(1)
  })
})
