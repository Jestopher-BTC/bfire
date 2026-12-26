import { ArkAddress, Extension, SingleKey, Transaction, getArkPsbtFields, networks, toXOnly, PrevArkTxField } from '@arkade-os/sdk'
import { describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../src/lib/bytes'
import {
  buildTimeoutForfeitTx,
  forfeitArtifactFromBuilt,
  restoreTimeoutForfeitArtifact,
} from '../src/ark/forfeit'
import { countTapScriptSigs, decodePsbt } from '../src/ark/offchain'
import {
  buildMadEscrowVtxo,
  exitDelayFromOperator,
  operatorXOnlyHex,
  readLiveOperator,
} from '../src/ark/madVtxo'
import { executeLiveTimeoutForfeit } from '../src/protocol/liveSettlement'
import { createOfferTrade } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { StoredTrade } from '../src/types'

const PRICE = 10_000
const BOND = 5_000
const TIMEOUT_AT = 1_800_000_000
const TOTAL = PRICE + 2 * BOND

async function party(secretByte: string) {
  const identity = SingleKey.fromHex(secretByte.repeat(32))
  return { identity, pubkey: bytesToHex(await identity.xOnlyPublicKey()) }
}

async function fixture() {
  const info = await readLiveOperator('mutinynet')
  const serverPubkey = operatorXOnlyHex(info.signerPubkey)
  const exitDelay = exitDelayFromOperator(info)
  const buyer = await party('11')
  const seller = await party('22')
  const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
  const buyerAddress = new ArkAddress(operator, hexToBytes(buyer.pubkey), networks.mutinynet.hrp).encode()
  const sellerAddress = new ArkAddress(operator, hexToBytes(seller.pubkey), networks.mutinynet.hrp).encode()
  const forfeitAddress = new ArkAddress(operator, hexToBytes('33'.repeat(32)), networks.mutinynet.hrp).encode()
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
    network: 'mutinynet',
  })
  const prev = new Transaction()
  prev.addOutput({ script: escrow.pkScript, amount: BigInt(TOTAL) })
  return { info, buyer, seller, buyerAddress, sellerAddress, forfeitAddress, escrow, prev }
}

describe('timeout forfeit arkade-only leaf', () => {
  it('builds an unsigned emulator forfeit after timeout, locked to the pinned destination', async () => {
    const live = await fixture()
    const built = await buildTimeoutForfeitTx({
      escrow: live.escrow,
      coin: { txid: live.prev.id, vout: 0, value: TOTAL, sourceTx: live.prev.toBytes(true) },
      priceSats: PRICE,
      bondSats: BOND,
      operator: live.info,
      now: TIMEOUT_AT,
    })
    expect(built.unsigned.arkTx.outputsLength).toBe(3)
    expect(bytesToHex(built.unsigned.arkTx.getOutput(0)!.script!)).toBe(
      bytesToHex(ArkAddress.decode(live.forfeitAddress).pkScript),
    )
    expect(countTapScriptSigs(built.unsigned.arkTx, 0)).toBe(0)
    expect(getArkPsbtFields(built.unsigned.arkTx, 0, PrevArkTxField).length).toBe(1)
    const packet = Extension.fromTx(built.unsigned.arkTx).getEmulatorPacket()
    expect(packet?.entries[0]?.vin).toBe(0)
    expect(bytesToHex(packet!.entries[0]!.script)).toBe(bytesToHex(live.escrow.forfeitArkadeScript))
    expect(live.escrow.leaves.forfeit.keys).toEqual([live.escrow.forfeitTweakedPubkey])
  })

  it('refuses forfeit before timeoutAt and refuses a redirected destination', async () => {
    const live = await fixture()
    const coin = { txid: live.prev.id, vout: 0, value: TOTAL, sourceTx: live.prev.toBytes(true) }
    await expect(
      buildTimeoutForfeitTx({
        escrow: live.escrow,
        coin,
        priceSats: PRICE,
        bondSats: BOND,
        operator: live.info,
        now: TIMEOUT_AT - 1,
      }),
    ).rejects.toThrow(/before timeoutAt/)
    await expect(
      buildTimeoutForfeitTx({
        escrow: live.escrow,
        coin,
        priceSats: PRICE,
        bondSats: BOND,
        operator: live.info,
        now: TIMEOUT_AT,
        destinationAddress: live.buyerAddress,
      }),
    ).rejects.toThrow(/pinned address/)
  })

  it('lets either party rebuild and submit the same forfeit artifact after reload', async () => {
    const live = await fixture()
    const built = await buildTimeoutForfeitTx({
      escrow: live.escrow,
      coin: { txid: live.prev.id, vout: 0, value: TOTAL, sourceTx: live.prev.toBytes(true) },
      priceSats: PRICE,
      bondSats: BOND,
      operator: live.info,
      now: TIMEOUT_AT,
    })
    const artifact = forfeitArtifactFromBuilt(built, live.forfeitAddress)
    const restored = restoreTimeoutForfeitArtifact(JSON.parse(JSON.stringify(artifact)))
    expect(restored?.arkTxPsbt).toBe(artifact.arkTxPsbt)
    expect(restored?.forfeitAddress).toBe(live.forfeitAddress)
    const recovered = decodePsbt(restored!.arkTxPsbt)
    expect(bytesToHex(recovered.getOutput(0)!.script!)).toBe(bytesToHex(ArkAddress.decode(live.forfeitAddress).pkScript))
    expect(Extension.fromTx(recovered).getEmulatorPacket()?.entries).toHaveLength(1)

    const listing = sampleListings()[0]
    const buyerSecret = generateSecretKey()
    const sellerSecret = generateSecretKey()
    const offer = createOfferTrade({
      listing: { ...listing, forfeitAddress: live.forfeitAddress, forfeit: live.forfeitAddress },
      tradeId: 'trade-forfeit-reload',
      session: null,
      demo: false,
      userRole: 'buyer',
      actors: {
        buyerSecret: bytesToHex(buyerSecret),
        sellerSecret: bytesToHex(sellerSecret),
        buyerPubkey: getPublicKey(buyerSecret),
        sellerPubkey: getPublicKey(sellerSecret),
        buyerArkSecret: '11'.repeat(32),
        sellerArkSecret: '22'.repeat(32),
        buyerArkPk: live.buyer.pubkey,
        sellerArkPk: live.seller.pubkey,
      },
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@wallet.com',
    })
    const stored: StoredTrade = {
      ...offer,
      forfeitArtifact: restored!,
      trade: {
        ...offer.trade,
        stage: 'forfeit',
        settleArkTxid: 'already-forfeited',
        timeoutAt: TIMEOUT_AT,
      },
    }
    const buyerReload = await executeLiveTimeoutForfeit({
      stored,
      session: null,
      role: 'buyer',
      network: 'mutinynet',
      now: TIMEOUT_AT,
    })
    const sellerReload = await executeLiveTimeoutForfeit({
      stored,
      session: null,
      role: 'seller',
      network: 'mutinynet',
      now: TIMEOUT_AT,
    })
    expect(buyerReload.complete.arkTxid).toBe('already-forfeited')
    expect(sellerReload.complete.arkTxid).toBe('already-forfeited')
    expect(stored.forfeitArtifact?.arkTxPsbt).toBe(artifact.arkTxPsbt)
  })
})
