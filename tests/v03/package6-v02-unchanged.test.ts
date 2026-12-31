import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../../src/protocol/constants'
import { v03TradesEnabled } from '../../src/lib/v03Trades'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

describe('package 6 leaves v0.2 unchanged while the switch is off', () => {
  it('keeps the live protocol version and the switch off by default', () => {
    expect(PROTOCOL_VERSION).toBe('0.2')
    expect(v03TradesEnabled()).toBe(false)
  })

  it('does not import the v0.3 desk from the live pages', () => {
    const live = ['src/App.tsx', 'src/components/Shell.tsx', 'src/pages/Item.tsx', 'src/pages/Trades.tsx', 'src/pages/Trade.tsx', 'src/pages/Settings.tsx']
    for (const file of live) {
      expect(read(file), file).not.toMatch(/state\/v03\/(browser|desk|store)/)
      expect(read(file), file).not.toMatch(/components\/v03\/runtime/)
    }
  })

  it('loads the v0.3 trade page lazily', () => {
    expect(read('src/App.tsx')).toMatch(/lazy\(\(\) => import\('\.\/pages\/V03Trade'\)/)
    expect(read('src/components/v03/gate.tsx')).toMatch(/import\('\.\/runtime'\)/)
  })

  it('does not start the desk from the live trade screen', () => {
    expect(read('src/pages/Trade.tsx')).not.toMatch(/v03|browserDesk|runDesk/)
  })

  it('does not start the desk unless the switch is on or an open trade is marked', () => {
    const runtime = read('src/components/v03/runtime.tsx')
    expect(runtime).toMatch(/v03TradesEnabled\(\)/)
    expect(runtime).toMatch(/v03OpenTradesMarked/)
    expect(runtime.indexOf('v03OpenTradesMarked')).toBeLessThan(runtime.indexOf('browserDesk('))
    expect(read('src/components/v03/gate.tsx')).toMatch(/v03OpenTradesMarked/)
    expect(read('src/lib/v03Trades.ts')).toMatch(/export function v03TradesEnabled/)
    expect(read('src/lib/v03Trades.ts')).toMatch(/export function setV03TradesEnabled/)
  })

  it('does not start the desk for fee recovery unless this wallet already marked fee coins', () => {
    const runtime = read('src/components/v03/runtime.tsx')
    expect(runtime).toMatch(/v03FeeWalletMarked/)
    expect(runtime.indexOf('v03FeeWalletMarked')).toBeLessThan(runtime.indexOf('browserDesk('))
    expect(read('src/components/v03/gate.tsx')).toMatch(/v03FeeWalletMarked/)
  })
})
