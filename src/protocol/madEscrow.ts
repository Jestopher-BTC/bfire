import {
  CLTVMultisigTapscript,
  CSVMultisigTapscript,
  MultisigTapscript,
  RestOperatorProvider,
  VtxoScript,
  networks,
} from '@arkade-os/sdk'
import { exitDelayFromOperator } from '../ark/madVtxo'
import { bytesToHex, hexToBytes, utf8 } from '../lib/bytes'
import {
  ARKADE_NETWORK,
  DEFAULT_FORFEIT,
  addressPrefixFor,
  operatorUrlFor,
  type ArkadeNetworkName,
} from './constants'
import type { MadEscrowContract } from '../types'
import { diagLog } from '../lib/diagLog'

export interface DeriveEscrowInput {
  buyerPubkey: string
  sellerPubkey: string
  timeoutAt: number
  forfeitDestination?: string
  serverPubkey?: string
  exitDelay?: { type: 'seconds' | 'blocks'; value: bigint }
}

export interface MadEscrowScript {
  script: VtxoScript
  address: string
  pkScript: string
  buyerPubkey: string
  sellerPubkey: string
  serverPubkey: string
  timeoutAt: number
  exitDelay: { type: 'seconds' | 'blocks'; value: bigint }
  leaves: {
    settle: { script: string; keys: string[] }
    forfeit: { script: string; keys: string[] }
    unilateral: { script: string; keys: string[] }
  }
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

/**
 * Shared MAD escrow tapscript builder.
 * `deriveMadEscrow` and live funding/balance reads must use this so they encode the same address
 * for `networks[ARKADE_NETWORK].hrp`.
 *
 * Funding, cooperative settlement, timeout forfeit, and unilateral exit builders live in `src/ark`.
 */
export function buildMadEscrowScript(input: {
  buyerPubkey: string
  sellerPubkey: string
  serverPubkey: string
  timeoutAt: number
  exitDelay: { type: 'seconds' | 'blocks'; value: bigint }
  network?: ArkadeNetworkName
}): MadEscrowScript {
  const network = input.network ?? ARKADE_NETWORK
  const buyer = hexToBytes(xonly(input.buyerPubkey))
  const seller = hexToBytes(xonly(input.sellerPubkey))
  const server = hexToBytes(xonly(input.serverPubkey))
  const settleLeaf = MultisigTapscript.encode({ pubkeys: [buyer, seller, server] })
  const forfeitLeaf = CLTVMultisigTapscript.encode({
    absoluteTimelock: BigInt(input.timeoutAt),
    pubkeys: [server],
  })
  const unilateralLeaf = CSVMultisigTapscript.encode({
    pubkeys: [buyer, seller],
    timelock: input.exitDelay,
  })
  const script = new VtxoScript([settleLeaf.script, forfeitLeaf.script, unilateralLeaf.script])
  return {
    script,
    address: script.address(networks[network].hrp, server).encode(),
    pkScript: bytesToHex(script.pkScript),
    buyerPubkey: bytesToHex(buyer),
    sellerPubkey: bytesToHex(seller),
    serverPubkey: bytesToHex(server),
    timeoutAt: input.timeoutAt,
    exitDelay: input.exitDelay,
    leaves: {
      settle: {
        script: bytesToHex(settleLeaf.script),
        keys: [bytesToHex(buyer), bytesToHex(seller), bytesToHex(server)],
      },
      forfeit: {
        script: bytesToHex(forfeitLeaf.script),
        keys: [bytesToHex(server)],
      },
      unilateral: {
        script: bytesToHex(unilateralLeaf.script),
        keys: [bytesToHex(buyer), bytesToHex(seller)],
      },
    },
  }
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
    address: `${addressPrefixFor()}fallback${addressSeed.slice(0, 52)}`,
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
  const started = Date.now()
  try {
    let serverPubkey = input.serverPubkey
    let exitDelay = input.exitDelay
    if (!serverPubkey || !exitDelay) {
      const provider = new RestOperatorProvider(operatorUrlFor())
      const info = await provider.getInfo()
      const compressed = hexToBytes(info.signerPubkey)
      serverPubkey = bytesToHex(compressed.length === 33 ? compressed.slice(1) : compressed)
      exitDelay = exitDelayFromOperator(info)
    }

    const built = buildMadEscrowScript({
      buyerPubkey: input.buyerPubkey,
      sellerPubkey: input.sellerPubkey,
      serverPubkey,
      timeoutAt: input.timeoutAt,
      exitDelay,
    })
    const destination = input.forfeitDestination ?? DEFAULT_FORFEIT
    const pin = await forfeitScriptFor(destination)

    const contract: MadEscrowContract = {
      address: built.address,
      pkScript: built.pkScript,
      buyerPubkey: built.buyerPubkey,
      sellerPubkey: built.sellerPubkey,
      serverPubkey: built.serverPubkey,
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
          script: built.leaves.settle.script,
          keys: built.leaves.settle.keys,
          asm: 'Buyer + Seller + Server collaborative settle',
        },
        forfeit: {
          script: built.leaves.forfeit.script,
          keys: built.leaves.forfeit.keys,
          asm: `${input.timeoutAt} CLTV + serverSig; client refuses any forfeit whose outputs[0] is not the donation script`,
        },
        unilateral: {
          script: built.leaves.unilateral.script,
          keys: built.leaves.unilateral.keys,
          asm: `CSV ${exitDelay.value} ${exitDelay.type} + Buyer + Seller on-chain exit`,
        },
      },
      source: 'arkade-sdk',
      notes: [
        'Leaves follow Arkade operator shapes: Multisig, CLTV+server, CSV exit.',
        'Output pinning is enforced by the BFire client and recorded in the contract params. A future Arkade Script covenant can pin outputs[0] on the operator path.',
        'Invariant: timeoutAt <= batchExpiry - 48h.',
        'Two-device co-signing uses the Arkade primitives in src/ark/funding.ts and src/ark/settle.ts.',
      ],
    }
    diagLog('arkade', 'escrow-derive', {
      source: contract.source,
      timeoutAt: contract.timeoutAt,
      durationMs: Date.now() - started,
    })
    return contract
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Arkade SDK unavailable'
    const fallback = await fallbackContract(input, reason)
    diagLog(
      'arkade',
      'escrow-derive',
      { source: fallback.source, error: reason, durationMs: Date.now() - started },
      'warn',
    )
    return fallback
  }
}
