import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ArkAddress } from '@arkade-os/sdk'
import { describe, expect, it } from 'vitest'
import { addressScript } from '../../src/ark/bondEscrow1/terms'
import { validateArkadeSend } from '../../src/ark/wallet'
import { makeWorld } from './world'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

describe('package 8 gap 3: the wallet cannot see or spend a Bitcoin payout', () => {
  it('pays the Bitcoin script of the Arkade address, which is not the boarding address', async () => {
    const world = await makeWorld()
    const payout = world.buyer.payout
    const decoded = ArkAddress.decode(payout)
    expect(addressScript(payout)).toEqual(decoded.pkScript)
    expect(payout.startsWith('tark1') || payout.startsWith('ark1')).toBe(true)
  })

  it('the BFire wallet send refuses a Bitcoin address, so it cannot spend those coins', () => {
    expect(() => validateArkadeSend({ address: 'tb1qexampledestination000000000000000000', amount: 1000 }, 'mutinynet')).toThrow(/tark1/)
    expect(() => validateArkadeSend({ address: 'bc1qexampledestination000000000000000000', amount: 1000 }, 'bitcoin')).toThrow(/ark1/)
  })

  it('the wallet snapshot counts spendable VTXOs, and BFire never spends unrolled or on-chain payout coins', () => {
    const wallet = read('src/ark/wallet.ts')
    expect(wallet).toMatch(/availableBalanceSats\(balance\)/)
    expect(wallet).toMatch(/unrolledSats: balance\.unrolled/)
    expect(wallet).not.toMatch(/completeUnroll|sendOnchain|withUnrolled/)
    expect(read('src/pages/Wallet.tsx')).not.toMatch(/completeUnroll|sendOnchain/)
    expect(read('src/components/ArkadeWalletPanel.tsx')).not.toMatch(/completeUnroll|sendOnchain/)
  })

  it('the default Arkade contract is offchain, so explorer coins at that script are not scanned', () => {
    const handler = read('node_modules/@arkade-os/sdk/dist/chunk-DCZF7OB6.js')
    expect(handler).toMatch(/var DefaultContractHandler = \{\n  type: "default",/)
    expect(handler).not.toMatch(/var DefaultContractHandler = \{[\s\S]{0,80}defaultScope/)
    expect(handler).toMatch(/var BoardingContractHandler = \{\n  type: "boarding",\n  defaultScope: "onchain"/)
    expect(read('node_modules/@arkade-os/sdk/dist/chunk-TGVCDTUY.js')).toMatch(/defaultScope \?\? "offchain"/)
  })
})
