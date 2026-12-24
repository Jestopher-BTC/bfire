import { bytesToHex, hexToBytes, utf8 } from '../lib/bytes'
import { DEFAULT_FORFEIT } from './constants'
import type { MadEscrowContract } from '../types'

export interface DeriveEscrowInput {
  buyerPubkey: string
  sellerPubkey: string
  timeoutAt: number
  forfeitDestination?: string
  serverPubkey?: string
  exitDelay?: { type: 'seconds' | 'blocks'; value: bigint }
}

function xonly(pubkey: string): string {
  const clean = pubkey.toLowerCase()
  if (clean.length === 66) return clean.slice(2)
  return clean
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = utf8(text)
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return bytesToHex(new Uint8Array(digest))
}

export async function forfeitScriptFor(destination: string): Promise<string> {
  return sha256Hex(`bfire-forfeit:${destination}`)
}

async function fallbackContract(input: DeriveEscrowInput, reason: string): Promise<MadEscrowContract> {
  const buyer = xonly(input.buyerPubkey)
  const seller = xonly(input.sellerPubkey)
  const server = xonly(input.serverPubkey ?? '11'.repeat(32))
  const destination = input.forfeitDestination ?? DEFAULT_FORFEIT
  const pin = await forfeitScriptFor(destination)
  const settle = await sha256Hex(`settle:${buyer}:${seller}:${server}`)
  const forfeit = await sha256Hex(`forfeit:${input.timeoutAt}:${server}:${pin}`)
  const unilateral = await sha256Hex(`unilateral:${buyer}:${seller}`)
  const addressSeed = await sha256Hex(`${settle}${forfeit}${unilateral}`)
  return {
    address: `tark1fallback${addressSeed.slice(0, 52)}`,
    pkScript: `5120${addressSeed}`,
    buyerPubkey: buyer,
    sellerPubkey: seller,
    serverPubkey: server,
    timeoutAt: input.timeoutAt,
    exitDelay: {
      type: input.exitDelay?.type ?? 'blocks',
      value: String(input.exitDelay?.value ?? 2048n),
    },
    forfeitDestination: destination,
    forfeitScript: pin,
    outputPin: {
      rule: 'tx.outputs[0].script == forfeitScript',
      outputIndex: 0,
      script: pin,
    },
    leaves: {
      settle: {
        script: settle,
        keys: [buyer, seller, server],
        asm: 'buyer CHECKSIGVERIFY seller CHECKSIGVERIFY server CHECKSIG',
      },
      forfeit: {
        script: forfeit,
        keys: [server],
        asm: `${input.timeoutAt} CHECKLOCKTIMEVERIFY DROP server CHECKSIG; outputs[0] pinned`,
      },
      unilateral: {
        script: unilateral,
        keys: [buyer, seller],
        asm: 'exitDelay CHECKSEQUENCEVERIFY DROP buyer CHECKSIGVERIFY seller CHECKSIG',
      },
    },
    source: 'fallback',
    notes: [
      reason,
      'Fallback derivation is for inspector continuity only. Live spends need the Arkade SDK path.',
    ],
  }
}

export async function deriveMadEscrow(input: DeriveEscrowInput): Promise<MadEscrowContract> {
  try {
    const sdk = await import('@arkade-os/sdk')
    let serverPubkey = input.serverPubkey
    let exitDelay = input.exitDelay
    if (!serverPubkey || !exitDelay) {
      const provider = new sdk.RestArkProvider(sdk.OPERATOR_URL.mutinynet)
      const info = await provider.getInfo()
      const compressed = hexToBytes(info.signerPubkey)
      serverPubkey = bytesToHex(compressed.length === 33 ? compressed.slice(1) : compressed)
      exitDelay = sdk.sequenceToTimelock(Number(info.unilateralExitDelay))
    }

    const buyer = hexToBytes(xonly(input.buyerPubkey))
    const seller = hexToBytes(xonly(input.sellerPubkey))
    const server = hexToBytes(xonly(serverPubkey))
    const destination = input.forfeitDestination ?? DEFAULT_FORFEIT
    const pin = await forfeitScriptFor(destination)

    const settleLeaf = sdk.MultisigTapscript.encode({ pubkeys: [buyer, seller, server] })
    const forfeitLeaf = sdk.CLTVMultisigTapscript.encode({
      absoluteTimelock: BigInt(input.timeoutAt),
      pubkeys: [server],
    })
    const unilateralLeaf = sdk.CSVMultisigTapscript.encode({
      pubkeys: [buyer, seller],
      timelock: exitDelay,
    })
    const escrow = new sdk.VtxoScript([settleLeaf.script, forfeitLeaf.script, unilateralLeaf.script])
    const address = escrow.address(sdk.networks.mutinynet.hrp, server).encode()

    return {
      address,
      pkScript: bytesToHex(escrow.pkScript),
      buyerPubkey: bytesToHex(buyer),
      sellerPubkey: bytesToHex(seller),
      serverPubkey: bytesToHex(server),
      timeoutAt: input.timeoutAt,
      exitDelay: { type: exitDelay.type, value: String(exitDelay.value) },
      forfeitDestination: destination,
      forfeitScript: pin,
      outputPin: {
        rule: 'tx.outputs[0].script == forfeitScript',
        outputIndex: 0,
        script: pin,
      },
      leaves: {
        settle: {
          script: bytesToHex(settleLeaf.script),
          keys: [bytesToHex(buyer), bytesToHex(seller), bytesToHex(server)],
          asm: 'Buyer + Seller + Server collaborative settle',
        },
        forfeit: {
          script: bytesToHex(forfeitLeaf.script),
          keys: [bytesToHex(server)],
          asm: `${input.timeoutAt} CLTV + serverSig; client refuses any forfeit whose outputs[0] is not the donation script`,
        },
        unilateral: {
          script: bytesToHex(unilateralLeaf.script),
          keys: [bytesToHex(buyer), bytesToHex(seller)],
          asm: `CSV ${exitDelay.value} ${exitDelay.type} + Buyer + Seller on-chain exit`,
        },
      },
      source: 'arkade-sdk',
      notes: [
        'Leaves follow Arkade operator shapes: Multisig, CLTV+server, CSV exit.',
        'Output pinning is enforced by the BFire client and recorded in the contract params. A future Arkade Script covenant can pin outputs[0] on the operator path.',
        'Invariant: timeoutAt <= batchExpiry - 48h.',
      ],
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Arkade SDK unavailable'
    return fallbackContract(input, reason)
  }
}
