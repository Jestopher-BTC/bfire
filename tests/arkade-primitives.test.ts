import { LIVE_TESTS } from './setup/operatorFixtures'
import {
  ArkAddress,
  SingleKey,
  Transaction,
  networks,
  toXOnly,
} from '@arkade-os/sdk'
import { describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../src/lib/bytes'
import { randomSecretHex } from '../src/nostr/keys'
import { arkadeRuntimeConfig, parseArkadeRuntimeMode } from '../src/ark/config'
import {
  createTradeArkBackup,
  deriveTradeArkKeypair,
  randomTradeArkKeypair,
  restoreTradeArkBackup,
} from '../src/ark/keys'
import {
  assertEscrowTimeout,
  buildMadEscrowVtxo,
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
  verifyEscrowContract,
  walletVtxoScript,
} from '../src/ark/madVtxo'
import { buildAtomicFundingTx, coSignFundingTx, selectCoveringCoins } from '../src/ark/funding'
import { buildCooperativeSettleTx, coSignSettleTx } from '../src/ark/settle'
import { buildTimeoutForfeitTx, buildUnilateralExitSpend, signUnilateralExit } from '../src/ark/forfeit'
import { countTapScriptSigs } from '../src/ark/offchain'
import { checkArkadeHealth } from '../src/ark/health'
import { createSwapAdapter } from '../src/ark/swap'
import { buildMadEscrowScript } from '../src/protocol/madEscrow'
import { ARKADE_NETWORK, operatorUrlFor } from '../src/protocol/constants'
import type { ArkadeNetworkName } from '../src/protocol/constants'

const PRICE = 10_000
const BOND = 5_000
const TIMEOUT_AT = 1_800_000_000
const TOTAL = PRICE + 2 * BOND

async function party(secretByte: string) {
  const identity = SingleKey.fromHex(secretByte.repeat(32))
  return {
    identity,
    pubkey: bytesToHex(await identity.xOnlyPublicKey()),
  }
}

async function liveFixture(network: ArkadeNetworkName = 'bitcoin') {
  const info = await readLiveOperator(network)
  const serverPubkey = operatorXOnlyHex(info.signerPubkey)
  const exitDelay = exitDelayFromOperator(info)
  const buyer = await party('11')
  const seller = await party('22')
  const forfeitKey = hexToBytes('33'.repeat(32))
  const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
  const buyerAddress = new ArkAddress(operator, hexToBytes(buyer.pubkey), networks[network].hrp).encode()
  const sellerAddress = new ArkAddress(operator, hexToBytes(seller.pubkey), networks[network].hrp).encode()
  const forfeitAddress = new ArkAddress(operator, forfeitKey, networks[network].hrp).encode()
  const escrow = await buildMadEscrowVtxo({
    buyerPubkey: buyer.pubkey,
    sellerPubkey: seller.pubkey,
    serverPubkey,
    timeoutAt: TIMEOUT_AT,
    exitDelay,
    forfeitDestination: forfeitAddress,
    priceSats: PRICE,
    bondSats: BOND,
    buyerAddress,
    sellerAddress,
    network,
    batchExpiry: TIMEOUT_AT + 48 * 60 * 60 + 10,
  })
  return { info, buyer, seller, buyerAddress, sellerAddress, forfeitAddress, escrow, exitDelay, serverPubkey, network }
}

function syntheticPrevout(script: Uint8Array, value: number) {
  const prev = new Transaction()
  prev.addOutput({ script, amount: BigInt(value) })
  return prev
}

describe('Arkade runtime config', () => {
  it('defaults to live Bitcoin mainnet and treats demo flags as offline mode', () => {
    expect(ARKADE_NETWORK).toBe('bitcoin')
    expect(operatorUrlFor()).toBe('https://arkade.computer')
    expect(parseArkadeRuntimeMode(undefined)).toBe('live')
    expect(parseArkadeRuntimeMode('demo')).toBe('demo')
    const mainnet = arkadeRuntimeConfig({ mode: 'live' })
    expect(mainnet.network).toBe('bitcoin')
    expect(mainnet.operatorUrl).toBe('https://arkade.computer')
    const mutinynet = arkadeRuntimeConfig({ network: 'mutinynet', mode: 'live' })
    expect(mutinynet.operatorUrl).toBe('https://mutinynet.arkade.sh')
    expect(arkadeRuntimeConfig({ mode: 'demo' }).mode).toBe('demo')
  })
})

describe('trade Arkade keys and NIP-44 backup', () => {
  it('derives a stable trade key from the Nostr session and restores a NIP-44 backup', async () => {
    const nostrSecretHex = randomSecretHex()
    const { getPublicKey } = await import('nostr-tools/pure')
    const nostrPubkey = getPublicKey(hexToBytes(nostrSecretHex))
    const first = await deriveTradeArkKeypair({ tradeId: 'trade-1', nostrSecretHex })
    const second = await deriveTradeArkKeypair({ tradeId: 'trade-1', nostrSecretHex })
    const other = await deriveTradeArkKeypair({ tradeId: 'trade-2', nostrSecretHex })
    expect(first.secretHex).toBe(second.secretHex)
    expect(first.pubkey).toBe(second.pubkey)
    expect(other.secretHex).not.toBe(first.secretHex)

    const backup = createTradeArkBackup({ keypair: first, nostrSecretHex, nostrPubkey })
    const restored = restoreTradeArkBackup({
      ciphertext: backup.ciphertext,
      nostrSecretHex,
      nostrPubkey,
    })
    expect(restored.secretHex).toBe(first.secretHex)
    expect(restored.pubkey).toBe(first.pubkey)
    expect(restored.tradeId).toBe('trade-1')
  })

  it('creates a random trade key that is not derived from the session', async () => {
    const keypair = await randomTradeArkKeypair('trade-random')
    expect(keypair.source).toBe('random')
    expect(keypair.secretHex).toHaveLength(64)
    expect(keypair.pubkey).toHaveLength(64)
  })
})

describe('3-leaf MadEscrowVtxo', () => {
  it('derives an ark1 address with an arkade-only timeout forfeit leaf and verifies independently', async () => {
    const fixture = await liveFixture()
    const protocol = buildMadEscrowScript({
      buyerPubkey: fixture.buyer.pubkey,
      sellerPubkey: fixture.seller.pubkey,
      serverPubkey: fixture.serverPubkey,
      timeoutAt: TIMEOUT_AT,
      exitDelay: fixture.exitDelay,
      network: 'bitcoin',
    })
    expect(fixture.escrow.address.startsWith('ark1')).toBe(true)
    expect(fixture.escrow.address).not.toBe(protocol.address)
    expect(fixture.escrow.leaves.settle.keys).toHaveLength(3)
    expect(fixture.escrow.leaves.forfeit.keys).toEqual([fixture.escrow.forfeitTweakedPubkey])
    expect(fixture.escrow.leaves.forfeit.keys).not.toEqual([fixture.serverPubkey])
    expect(fixture.escrow.leaves.unilateral.keys).toEqual([fixture.buyer.pubkey, fixture.seller.pubkey])
    expect(fixture.escrow.leaves.forfeit.scriptHex.startsWith('20')).toBe(true)
    expect(fixture.escrow.leaves.forfeit.scriptHex.endsWith('ac')).toBe(true)

    const verified = await verifyEscrowContract({
      advertisedAddress: fixture.escrow.address,
      advertisedPkScript: fixture.escrow.pkScriptHex,
      params: {
        buyerPubkey: fixture.buyer.pubkey,
        sellerPubkey: fixture.seller.pubkey,
        serverPubkey: fixture.serverPubkey,
        timeoutAt: TIMEOUT_AT,
        exitDelay: fixture.exitDelay,
        forfeitDestination: fixture.forfeitAddress,
        priceSats: PRICE,
        bondSats: BOND,
        buyerAddress: fixture.buyerAddress,
        sellerAddress: fixture.sellerAddress,
        network: 'bitcoin',
      },
    })
    expect(verified.address).toBe(fixture.escrow.address)
  })

  it('rejects a buyer verification when timeoutAt or the advertised address changes', async () => {
    const fixture = await liveFixture()
    await expect(
      verifyEscrowContract({
        advertisedAddress: fixture.escrow.address,
        params: {
          buyerPubkey: fixture.buyer.pubkey,
          sellerPubkey: fixture.seller.pubkey,
          serverPubkey: fixture.serverPubkey,
          timeoutAt: TIMEOUT_AT + 1,
          exitDelay: fixture.exitDelay,
          forfeitDestination: fixture.forfeitAddress,
          priceSats: PRICE,
          bondSats: BOND,
          buyerAddress: fixture.buyerAddress,
          sellerAddress: fixture.sellerAddress,
          network: 'bitcoin',
        },
      }),
    ).rejects.toThrow(/mismatch/)
  })

  it('enforces timeoutAt <= batchExpiry - 48h', () => {
    expect(() => assertEscrowTimeout(1_800_000_000, 1_800_000_000 + 47 * 60 * 60)).toThrow(/48h/)
    expect(() => assertEscrowTimeout(1_800_000_000, 1_800_000_000 + 48 * 60 * 60)).not.toThrow()
  })
})

describe('atomic funding and cooperative settlement', () => {
  it('builds a 2-input funding tx and round-trips seller then buyer signatures', async () => {
    const fixture = await liveFixture()
    const sellerScript = walletVtxoScript({
      ownerPubkey: fixture.seller.pubkey,
      serverPubkey: fixture.serverPubkey,
      exitDelay: fixture.exitDelay,
    })
    const buyerScript = walletVtxoScript({
      ownerPubkey: fixture.buyer.pubkey,
      serverPubkey: fixture.serverPubkey,
      exitDelay: fixture.exitDelay,
    })
    const sellerPrev = syntheticPrevout(sellerScript.pkScript, BOND + 400)
    const buyerPrev = syntheticPrevout(buyerScript.pkScript, PRICE + BOND + 500)
    const built = buildAtomicFundingTx({
      escrow: fixture.escrow,
      seller: {
        role: 'seller',
        pubkey: fixture.seller.pubkey,
        address: fixture.sellerAddress,
        amountSats: BOND,
        coins: [
          {
            txid: sellerPrev.id,
            vout: 0,
            value: BOND + 400,
            tapLeafScript: sellerScript.forfeit(),
            tapTree: sellerScript.encode(),
          },
        ],
      },
      buyer: {
        role: 'buyer',
        pubkey: fixture.buyer.pubkey,
        address: fixture.buyerAddress,
        amountSats: PRICE + BOND,
        coins: [
          {
            txid: buyerPrev.id,
            vout: 0,
            value: PRICE + BOND + 500,
            tapLeafScript: buyerScript.forfeit(),
            tapTree: buyerScript.encode(),
          },
        ],
      },
      priceSats: PRICE,
      bondSats: BOND,
      exitDelay: fixture.exitDelay,
      operator: fixture.info,
    })
    expect(built.unsigned.arkTx.inputsLength).toBe(2)
    expect(Number(built.unsigned.arkTx.getOutput(0)?.amount)).toBe(TOTAL)
    expect(built.sellerChange).toBe(400)
    expect(built.buyerChange).toBe(500)

    const signed = await coSignFundingTx(built, fixture.seller.identity, fixture.buyer.identity, 1, 1)
    expect(countTapScriptSigs(signed.arkTx, 0)).toBeGreaterThan(0)
    expect(countTapScriptSigs(signed.arkTx, 1)).toBeGreaterThan(0)
  })

  it('builds and co-signs close, cancel, partial, and rollover settlements', async () => {
    const fixture = await liveFixture()
    const prev = syntheticPrevout(fixture.escrow.pkScript, TOTAL)
    const coin = { txid: prev.id, vout: 0, value: TOTAL }

    for (const action of ['close', 'cancel', 'partial', 'rollover'] as const) {
      const built = await buildCooperativeSettleTx({
        action,
        escrow: fixture.escrow,
        coin,
        priceSats: PRICE,
        bondSats: BOND,
        buyerAddress: fixture.buyerAddress,
        sellerAddress: fixture.sellerAddress,
        operator: fixture.info,
        partialDelta: action === 'partial' ? 1_000 : undefined,
        nextTimeoutAt: action === 'rollover' ? TIMEOUT_AT + 3_600 : undefined,
        batchExpiry: TIMEOUT_AT + 10 * 24 * 60 * 60,
        exitDelay: fixture.exitDelay,
      })
      const signed = await coSignSettleTx(built, fixture.buyer.identity, fixture.seller.identity)
      expect(countTapScriptSigs(signed.arkTx, 0)).toBe(2)
      if (action === 'close') {
        expect(built.outputs[0]?.sats).toBe(PRICE + BOND)
        expect(built.outputs[1]?.sats).toBe(BOND)
      }
      if (action === 'cancel') {
        expect(built.outputs[0]?.sats).toBe(PRICE + BOND)
        expect(built.outputs[1]?.sats).toBe(BOND)
      }
      if (action === 'partial') {
        expect(built.outputs[0]?.sats).toBe(PRICE + BOND - 1_000)
        expect(built.outputs[1]?.sats).toBe(BOND + 1_000)
      }
      if (action === 'rollover') {
        expect(built.nextEscrow?.timeoutAt).toBe(TIMEOUT_AT + 3_600)
        expect(built.nextEscrow?.address).not.toBe(fixture.escrow.address)
      }
    }
  })

  it('selects covering coins and rejects a shortfall', () => {
    expect(
      selectCoveringCoins(
        [
          { txid: 'a', vout: 0, value: 100, tapLeafScript: {} as never, tapTree: new Uint8Array() },
          { txid: 'b', vout: 0, value: 50, tapLeafScript: {} as never, tapTree: new Uint8Array() },
        ],
        120,
        30,
      ),
    ).toHaveLength(2)
    expect(() =>
      selectCoveringCoins(
        [{ txid: 'a', vout: 0, value: 10, tapLeafScript: {} as never, tapTree: new Uint8Array() }],
        11,
      ),
    ).toThrow(/Need 11/)
  })
})

describe('timeout forfeit and unilateral exit', () => {
  it('builds an arkade-only forfeit after timeout and rejects an early or redirected spend', async () => {
    const fixture = await liveFixture()
    const prev = syntheticPrevout(fixture.escrow.pkScript, TOTAL)
    const coin = { txid: prev.id, vout: 0, value: TOTAL, sourceTx: prev.toBytes(true) }
    const built = await buildTimeoutForfeitTx({
      escrow: fixture.escrow,
      coin,
      priceSats: PRICE,
      bondSats: BOND,
      operator: fixture.info,
      now: TIMEOUT_AT,
    })
    expect(built.unsigned.arkTx.outputsLength).toBe(3)
    expect(Number(built.unsigned.arkTx.getOutput(0)?.amount)).toBe(TOTAL)
    expect(countTapScriptSigs(built.unsigned.arkTx, 0)).toBe(0)
    await expect(
      buildTimeoutForfeitTx({
        escrow: fixture.escrow,
        coin,
        priceSats: PRICE,
        bondSats: BOND,
        operator: fixture.info,
        now: TIMEOUT_AT - 1,
      }),
    ).rejects.toThrow(/before timeoutAt/)
    await expect(
      buildTimeoutForfeitTx({
        escrow: fixture.escrow,
        coin,
        priceSats: PRICE,
        bondSats: BOND,
        operator: fixture.info,
        now: TIMEOUT_AT,
        destinationAddress: fixture.buyerAddress,
      }),
    ).rejects.toThrow(/pinned address/)
  })

  it('builds a CSV unilateral exit and collects buyer plus seller signatures', async () => {
    const fixture = await liveFixture()
    const prev = syntheticPrevout(fixture.escrow.pkScript, TOTAL)
    const built = buildUnilateralExitSpend({
      escrow: fixture.escrow,
      coin: { txid: prev.id, vout: 0, value: TOTAL },
      destinationAddress: fixture.buyerAddress,
      priceSats: PRICE,
      bondSats: BOND,
    })
    expect(built.sequence).toBeGreaterThan(0)
    const signed = await signUnilateralExit(built, fixture.buyer.identity, fixture.seller.identity)
    expect(countTapScriptSigs(signed, 0)).toBe(2)
  })
})

describe('health and swap adapter', () => {
  it.runIf(LIVE_TESTS)('reads live Bitcoin mainnet operator and Lightning solver health', async () => {
    const health = await checkArkadeHealth({ mode: 'live' })
    expect(health.network).toBe('bitcoin')
    expect(health.operatorUrl).toBe('https://arkade.computer')
    expect(health.operatorReachable).toBe(true)
    expect(health.operatorNetwork).toBe('bitcoin')
    expect(health.signerPubkey).toBeTruthy()
    expect(health.vtxoMinAmount).toBe('330')
    expect(health.swapPair).toBe('BTC/lightning:BTC')
    expect(health.swapperReachable).toBe(true)
  })

  it.runIf(LIVE_TESTS)('lists the live mainnet Lightning pair and gets a quote without funding', async () => {
    const { SingleKey, Wallet, InMemoryWalletRepository, InMemoryContractRepository } = await import('@arkade-os/sdk')
    const { createSwapClient, InMemoryAssetSwapRepository } = await import('@arkade-os/swap')
    const { MAINNET_LIGHTNING_CARD, swapDiscoveryFor } = await import('../src/ark/swap')
    const wallet = await Wallet.create({
      identity: SingleKey.fromRandomBytes(),
      service: { operatorUrl: 'https://arkade.computer' },
      storage: {
        walletRepository: new InMemoryWalletRepository(),
        contractRepository: new InMemoryContractRepository(),
      },
      settlementConfig: false,
    })
    const client = createSwapClient({
      wallet,
      repository: new InMemoryAssetSwapRepository(),
      discovery: swapDiscoveryFor('bitcoin'),
    })
    await client.ready
    const markets = await client.markets()
    expect(markets.some((market) => market.pair === 'BTC/lightning:BTC')).toBe(true)
    expect(MAINNET_LIGHTNING_CARD.name).toBe('beta-solver')
    const quote = await client.quote({ via: 'lightning', amount: 10_000n, amountOn: 'take' })
    expect(quote.market.pair).toBe('BTC/lightning:BTC')
    expect(quote.take.amount).toBe(10_000n)
    expect(quote.artifact?.kind).toBe('invoice')
    if (quote.artifact?.kind === 'invoice') {
      expect(quote.artifact.bolt11.startsWith('lnbc')).toBe(true)
    }
    await client.stop()
    await wallet.dispose()
  }, 30_000)

  it.runIf(LIVE_TESTS)('keeps Mutinynet available as an optional live network', async () => {
    const health = await checkArkadeHealth({ network: 'mutinynet', mode: 'live' })
    expect(health.operatorReachable).toBe(true)
    expect(health.operatorNetwork).toBe('mutinynet')
    expect(health.vtxoMinAmount).toBe('1')
  })

  it('uses the mock swap adapter only in demo mode', async () => {
    const health = await checkArkadeHealth({ mode: 'demo' })
    expect(health.mode).toBe('demo')
    expect(health.operatorReachable).toBe(false)
    const adapter = await createSwapAdapter({ mode: 'mock' })
    expect(adapter.network).toBe('bitcoin')
    const receive = await adapter.receiveLightning(1_000)
    expect(receive.mode).toBe('mock')
    expect(receive.invoice.startsWith('lnbcrt')).toBe(true)
    const paid = await adapter.payLightning(receive.invoice, 1_000)
    expect(paid.mode).toBe('mock')
    await adapter.dispose()
    await expect(createSwapAdapter({ mode: 'live' })).rejects.toThrow(/wallet/)
  })
})
