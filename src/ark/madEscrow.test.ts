import { ArkAddress, SingleKey, Transaction, networks, toXOnly } from '@arkade-os/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../lib/bytes'
import {
  MAD_ESCROW_SOURCE,
  MUTINYNET_FORFEIT_ARK_ADDRESS_ENV,
  buildMadEscrowSpend,
  compileMadEscrowProgram,
  computeTermsHash,
  connectMadEscrowClient,
  inspectMadEscrowLeaves,
  instantiateMadEscrow,
  madEscrowPayoff,
  readOperatorInfo,
  resolveForfeitArkAddress,
  verifyCancelOutputs,
  verifyCloseOutputs,
  verifyForfeitOutputs,
  verifySplitOutputs,
  type CompiledMadEscrow,
  type MadEscrowTerms,
} from './madEscrow'

const PRICE = 10_000
const BOND = 5_000
const TIMEOUT_AT = 1_800_000_000
const PAYOFF = madEscrowPayoff(PRICE, BOND)

const clients: Array<{ dispose(): void }> = []

afterEach(() => {
  while (clients.length > 0) clients.pop()?.dispose()
})

async function party(secretByte: string) {
  const identity = SingleKey.fromHex(secretByte.repeat(32))
  return {
    identity,
    pubkey: bytesToHex(await identity.xOnlyPublicKey()),
  }
}

async function setupEscrow(forfeitSecret = '33'): Promise<{
  buyer: Awaited<ReturnType<typeof party>>
  seller: Awaited<ReturnType<typeof party>>
  escrow: CompiledMadEscrow
  terms: MadEscrowTerms
  coin: { txid: string; vout: number; value: number; script: string; sourceTx: Uint8Array }
}> {
  const info = await readOperatorInfo('https://mutinynet.arkade.sh')
  const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
  const buyer = await party('11')
  const seller = await party('22')
  const forfeitKey = hexToBytes(forfeitSecret.repeat(32))
  const buyerAddress = new ArkAddress(operator, hexToBytes(buyer.pubkey), networks.mutinynet.hrp).encode()
  const sellerAddress = new ArkAddress(operator, hexToBytes(seller.pubkey), networks.mutinynet.hrp).encode()
  const forfeitAddress = new ArkAddress(operator, forfeitKey, networks.mutinynet.hrp).encode()
  const terms: MadEscrowTerms = {
    buyerPubkey: buyer.pubkey,
    sellerPubkey: seller.pubkey,
    priceSats: PRICE,
    bondSats: BOND,
    timeoutAt: TIMEOUT_AT,
    buyerAddress,
    sellerAddress,
    forfeitAddress,
    network: 'mutinynet',
  }
  const client = await connectMadEscrowClient({ network: 'mutinynet' })
  clients.push(client)
  const compiled = await compileMadEscrowProgram()
  const escrow = await instantiateMadEscrow({ terms, client, compiled })
  const prev = new Transaction()
  prev.addOutput({ script: escrow.pkScript, amount: BigInt(PAYOFF.totalSats) })
  return {
    buyer,
    seller,
    escrow,
    terms,
    coin: {
      txid: prev.id,
      vout: 0,
      value: PAYOFF.totalSats,
      script: bytesToHex(escrow.pkScript),
      sourceTx: prev.toBytes(true),
    },
  }
}

function payouts(built: { arkTx: { getOutput(index: number): { script: Uint8Array; amount: bigint } | undefined } }, count: number) {
  return Array.from({ length: count }, (_, index) => {
    const output = built.arkTx.getOutput(index)
    if (!output) throw new Error(`missing output ${index}`)
    return { script: output.script, amount: Number(output.amount) }
  })
}

describe('BFireMadEscrow compile and derivation', () => {
  it('compiles close, cancel, split, forfeit, and unilateral on @arkade-os/compiler 0.2.0', async () => {
    const compiled = await compileMadEscrowProgram()
    expect(compiled.artifact.contractName).toBe('BFireMadEscrow')
    expect(compiled.artifact.compiler?.version).toBe('0.2.0')
    expect(compiled.artifact.functions.map((fn) => fn.name)).toEqual([
      'close',
      'cancel',
      'split',
      'forfeit',
      'unilateral',
    ])
    expect(MAD_ESCROW_SOURCE).toContain('contract BFireMadEscrow')
    const close = compiled.artifact.functions.find((fn) => fn.name === 'close')
    const forfeit = compiled.artifact.functions.find((fn) => fn.name === 'forfeit')
    expect(close?.arkade?.asm).toContain('OP_INSPECTOUTPUTSCRIPTPUBKEY')
    expect(forfeit?.arkade?.asm).toContain('OP_CHECKTIME')
    expect(compiled.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'unsigned-spend-path',
          severity: 'warning',
        }),
      ]),
    )
  })

  it('derives the same tark1 address for buyer and seller from the same terms', async () => {
    const first = await setupEscrow()
    const secondClient = await connectMadEscrowClient({ network: 'mutinynet' })
    clients.push(secondClient)
    const second = await instantiateMadEscrow({
      terms: first.terms,
      client: secondClient,
      compiled: first.escrow.compile,
    })
    expect(first.escrow.address.startsWith('tark1')).toBe(true)
    expect(second.address).toBe(first.escrow.address)
    expect(bytesToHex(second.pkScript)).toBe(bytesToHex(first.escrow.pkScript))
    expect(bytesToHex(await computeTermsHash(first.terms))).toBe(bytesToHex(first.escrow.termsHash))
    expect(bytesToHex(await computeTermsHash({ ...first.terms }))).toBe(bytesToHex(second.termsHash))
  })

  it('changes the escrow address when timeoutAt or the pinned forfeit script changes', async () => {
    const base = await setupEscrow()
    const later = await instantiateMadEscrow({
      terms: { ...base.terms, timeoutAt: TIMEOUT_AT + 1 },
      client: base.escrow.client,
      compiled: base.escrow.compile,
    })
    const otherForfeit = await setupEscrow('44')
    expect(later.address).not.toBe(base.escrow.address)
    expect(otherForfeit.escrow.address).not.toBe(base.escrow.address)
  })
})

describe('BFireMadEscrow spend paths', () => {
  it('builds close, cancel, 7000/13000 split, and forfeit transactions', async () => {
    const { escrow, coin, buyer, seller } = await setupEscrow()
    const leaves = inspectMadEscrowLeaves(escrow)
    expect(leaves.map((leaf) => leaf.name)).toEqual(['close', 'cancel', 'split', 'forfeit', 'unilateral'])
    expect(leaves.find((leaf) => leaf.name === 'unilateral')?.arkadeScript).toBeNull()
    expect(leaves.find((leaf) => leaf.name === 'split')?.signerKeys).toHaveLength(3)

    const close = await buildMadEscrowSpend(escrow, 'close', coin)
    verifyCloseOutputs(escrow, payouts(close, 2))
    expect(() =>
      verifyCloseOutputs(escrow, [
        { script: payouts(close, 2)[0].script, amount: 14_000 },
        { script: payouts(close, 2)[1].script, amount: 6_000 },
      ]),
    ).toThrow(/price \+ bond/)
    expect(close.arkTx.outputsLength).toBe(4)
    const closeSigned = await buyer.identity.sign(
      close.arkTx as Parameters<typeof buyer.identity.sign>[0],
      [0],
    )
    expect(closeSigned.getInput(0).tapScriptSig?.length).toBeGreaterThan(0)

    const cancel = await buildMadEscrowSpend(escrow, 'cancel', coin)
    verifyCancelOutputs(escrow, payouts(cancel, 2))
    expect(() =>
      verifyCancelOutputs(escrow, [
        { script: payouts(cancel, 2)[0].script, amount: 14_000 },
        { script: payouts(cancel, 2)[1].script, amount: 6_000 },
      ]),
    ).toThrow(/price \+ bond/)
    const cancelSigned = await seller.identity.sign(
      cancel.arkTx as Parameters<typeof seller.identity.sign>[0],
      [0],
    )
    expect(cancelSigned.getInput(0).tapScriptSig?.length).toBeGreaterThan(0)

    const split = await buildMadEscrowSpend(escrow, 'split', coin, {
      buyerAmount: 7_000,
      sellerAmount: 13_000,
    })
    verifySplitOutputs(escrow, 7_000, 13_000, payouts(split, 2))
    const splitBuyer = await buyer.identity.sign(split.arkTx as Parameters<typeof buyer.identity.sign>[0], [0])
    const splitBoth = await seller.identity.sign(splitBuyer, [0])
    expect(splitBoth.getInput(0).tapScriptSig?.length).toBe(2)

    const forfeit = await buildMadEscrowSpend(escrow, 'forfeit', coin, { now: TIMEOUT_AT })
    verifyForfeitOutputs(escrow, payouts(forfeit, 1), TIMEOUT_AT)
    expect(forfeit.arkTx.outputsLength).toBe(3)
    expect(() =>
      verifyForfeitOutputs(escrow, payouts(forfeit, 1), TIMEOUT_AT - 1),
    ).toThrow(/before timeoutAt/)
  })

  it('rejects split amounts that do not sum to price + 2 * bond', async () => {
    const { escrow, coin } = await setupEscrow()
    await expect(
      buildMadEscrowSpend(escrow, 'split', coin, { buyerAmount: 7_000, sellerAmount: 12_000 }),
    ).rejects.toThrow(/sum to price \+ 2 \* bond/)
    await expect(
      buildMadEscrowSpend(escrow, 'close', { ...coin, value: 19_000 }),
    ).rejects.toThrow(/price \+ 2 \* bond/)
  })

  it('rejects forfeit before timeoutAt and to a different destination', async () => {
    const { escrow, coin, terms } = await setupEscrow()
    await expect(buildMadEscrowSpend(escrow, 'forfeit', coin, { now: TIMEOUT_AT - 1 })).rejects.toThrow(
      /before timeoutAt/,
    )
    const other = await setupEscrow('44')
    await expect(
      buildMadEscrowSpend(escrow, 'forfeit', coin, {
        now: TIMEOUT_AT,
        forfeitAddress: other.terms.forfeitAddress,
      }),
    ).rejects.toThrow(/pinned address/)
    expect(terms.forfeitAddress.startsWith('tark1')).toBe(true)
  })
})

describe('forfeit address pinning', () => {
  it('reads the Mutinynet forfeit address from the env var and leaves mainnet unset', async () => {
    const { terms } = await setupEscrow()
    expect(
      resolveForfeitArkAddress({
        network: 'mutinynet',
        env: { [MUTINYNET_FORFEIT_ARK_ADDRESS_ENV]: terms.forfeitAddress },
      }),
    ).toBe(terms.forfeitAddress)
    expect(() => resolveForfeitArkAddress({ network: 'mutinynet', env: {} })).toThrow(
      /BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS/,
    )
    expect(() => resolveForfeitArkAddress({ network: 'bitcoin' })).toThrow(/Phase 3 C2/)
  })
})

describe('Mutinynet operator read', () => {
  it('reads RestArkProvider.getInfo and derives a contract against the live signer', async () => {
    const info = await readOperatorInfo('https://mutinynet.arkade.sh')
    expect(info.network).toBe('mutinynet')
    expect(info.signerPubkey.length).toBeGreaterThan(0)
    const { escrow } = await setupEscrow()
    expect(escrow.address.startsWith('tark1')).toBe(true)
  })
})
