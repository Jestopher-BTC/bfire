/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BackupPanel } from '../../src/components/v03/BackupPanel'

const runtime = {
  desk: {},
  trades: [],
  fault: '',
  restoring: false,
  backupNeeded: false,
  user: '11'.repeat(32),
  seedHex: '22'.repeat(32),
  relays: ['wss://relay.example'],
  refresh: vi.fn(async () => {}),
  markBackupNeeded: vi.fn(),
  clearBackupNeeded: vi.fn(),
  saveBackup: vi.fn(async () => '{}'),
  restoreBackup: vi.fn(async () => {}),
  restoreFromSeed: vi.fn(async () => {}),
  finishRestore: vi.fn(async () => {}),
  cancelRestore: vi.fn(async () => {}),
}

vi.mock('../../src/components/v03/runtime', () => ({
  useV03: () => runtime,
}))

beforeEach(() => {
  runtime.restoring = false
  runtime.restoreBackup.mockReset()
  runtime.restoreFromSeed.mockReset()
  runtime.cancelRestore.mockReset()
  runtime.restoreBackup.mockImplementation(async () => {})
  runtime.restoreFromSeed.mockImplementation(async () => {})
  runtime.cancelRestore.mockImplementation(async () => {})
})

afterEach(() => {
  cleanup()
})

describe('v0.3 restore picker', () => {
  it('does not start restore when the file picker is dismissed', async () => {
    render(<BackupPanel />)
    const input = document.querySelector('[data-v03-backup] input[type=file]') as HTMLInputElement
    fireEvent(input, new Event('cancel', { bubbles: true }))
    fireEvent.change(input, { target: { files: [] } })
    expect(runtime.restoreBackup).not.toHaveBeenCalled()
    expect(runtime.restoreFromSeed).not.toHaveBeenCalled()
  })

  it('does not enter restore when the backup file cannot be parsed', async () => {
    const user = userEvent.setup()
    runtime.restoreBackup.mockRejectedValue(new Error('This file is not a BFire backup'))
    render(<BackupPanel />)
    const input = document.querySelector('[data-v03-backup] input[type=file]') as HTMLInputElement
    const file = new File(['{"nope":true}'], 'bad.json', { type: 'application/json' })
    await user.upload(input, file)
    expect(runtime.restoreBackup).toHaveBeenCalledOnce()
    expect(await screen.findByText('Could not open bad.json. This file is not a BFire backup')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel restore' })).toBeNull()
    expect(screen.queryByText(/Last opened:/)).toBeNull()
  })

  it('names the opened file and keeps the picker ready to choose again', async () => {
    const user = userEvent.setup()
    render(<BackupPanel />)
    const input = document.querySelector('[data-v03-backup] input[type=file]') as HTMLInputElement
    const file = new File(['{"type":"bfire-v03-backup/1"}'], 'bfire-trades-copy.json', { type: 'application/json' })
    await user.upload(input, file)
    expect(runtime.restoreBackup).toHaveBeenCalledOnce()
    expect(await screen.findByText('Opened bfire-trades-copy.json. Keep BFire open while it finds the rest.')).toBeTruthy()
    expect(screen.getByText('Last opened: bfire-trades-copy.json')).toBeTruthy()
    expect(input.value).toBe('')
    await user.upload(input, file)
    expect(runtime.restoreBackup).toHaveBeenCalledTimes(2)
  })

  it('ignores a seed-restore click that arrives right after the picker is dismissed', async () => {
    const user = userEvent.setup()
    render(<BackupPanel />)
    const input = document.querySelector('[data-v03-backup] input[type=file]') as HTMLInputElement
    fireEvent(input, new Event('cancel', { bubbles: true }))
    await user.click(screen.getByRole('button', { name: 'Find my trades online' }))
    expect(runtime.restoreFromSeed).not.toHaveBeenCalled()
  })

  it('starts a seed restore when the picker was not just dismissed', async () => {
    const user = userEvent.setup()
    render(<BackupPanel />)
    await user.click(screen.getByRole('button', { name: 'Find my trades online' }))
    expect(runtime.restoreFromSeed).toHaveBeenCalledOnce()
  })

  it('offers Cancel restore while restore mode is on', async () => {
    const user = userEvent.setup()
    runtime.restoring = true
    render(<BackupPanel />)
    await user.click(screen.getByRole('button', { name: 'Cancel restore' }))
    expect(runtime.cancelRestore).toHaveBeenCalledOnce()
  })
})
