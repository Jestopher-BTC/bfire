import { appCommit, appVersion } from './appBuild'
import { sanitizeDiagValue } from './diagLog'
import { loadPendingSwaps } from '../ark/recoveryStore'
import { loadPayoutSweep } from '../ark/payoutSweep'
import { fundingTxidFromTrade } from '../ark/settlement'
import {
  buyerTradeKey,
  peerAckedSeq,
  pendingResend,
  reducedFromStored,
  sellerTradeKey,
} from '../protocol/tradeRuntime'
import { currentRelayPool, relayLastError } from '../nostr/relays'
import { relayConnected } from '../nostr/relayStatus'
import { activeRelays } from '../nostr/relayList'
import { deliveryLabel, tradeDeliveriesFor, type TradeDeliveryStatus } from '../protocol/tradeOutbox'
import type { StoredTrade } from '../types'

export interface ProtocolSyncLog {
  tradeId: string
  appVersion: string
  appCommit: string
  stage: string
  relays: Array<{ url: string; connected: boolean; lastError: string }>
  deliveries: Array<{
    rumorId: string
    type: string
    seq: number
    status: TradeDeliveryStatus
    okCount: number
    relayCount: number
    label: string
  }>
  sequences: {
    buyerSeq: number
    sellerSeq: number
    localSeq: number
    peerSeq: number
    needsResync: boolean
    buffered: number
    peerAckSeq: number
    pendingSeqs: number[]
    republishAttempts: number
  }
  arkade: {
    fundingTxid: string | null
    settlementTxid: string | null
    forfeitTxid: string | null
    settlementAction: string | null
  }
  lightning: Array<{
    id: string
    direction: string
    status: string
    amountSats: number
    feeSats?: number
  }>
  payoutChunks: Array<{
    id: string
    receiveSats: number
    status: string
    swapId?: string
  }>
}

const SECRET_KEY = /secret|nsec|privkey|private.?key|arksecrethex|seed|passphrase/i
const NSEC_RE = /nsec1[a-z0-9]+/gi

function redactText(value: string): string {
  return value.replace(NSEC_RE, '[redacted]')
}

export function redactProtocolSyncLog(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map((item) => redactProtocolSyncLog(item))
  if (!value || typeof value !== 'object') return sanitizeDiagValue(value)
  const output: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key.replace(/[^a-z0-9]/gi, ''))) {
      output[key] = '[redacted]'
      continue
    }
    output[key] = redactProtocolSyncLog(child)
  }
  return output
}

export function relayConnectionSnapshot(
  customRelays: string[] = [],
): Array<{ url: string; connected: boolean; lastError: string }> {
  const urls = activeRelays(customRelays)
  try {
    const status = currentRelayPool().listConnectionStatus()
    return urls.map((url) => {
      const connected = relayConnected(status, url)
      return {
        url,
        connected,
        lastError: connected ? '' : relayLastError(url) || 'disconnected',
      }
    })
  } catch (error) {
    const lastError = error instanceof Error ? error.message : 'relay status unavailable'
    return urls.map((url) => ({ url, connected: false, lastError }))
  }
}

export function buildProtocolSyncLog(input: {
  stored: StoredTrade
  customRelays?: string[]
  localTradePubkey?: string
}): ProtocolSyncLog {
  const reduced = reducedFromStored(input.stored)
  const seller = sellerTradeKey(input.stored)
  const buyer = buyerTradeKey(input.stored)
  const local = input.localTradePubkey || ''
  const peer = local && local === buyer ? seller : buyer
  const sweep = loadPayoutSweep()
  const log: ProtocolSyncLog = {
    tradeId: input.stored.id,
    appVersion: appVersion(),
    appCommit: appCommit(),
    stage: input.stored.trade.stage,
    relays: relayConnectionSnapshot(input.customRelays),
    deliveries: tradeDeliveriesFor(input.stored.id).map((record) => ({
      rumorId: record.rumorId,
      type: record.type,
      seq: record.seq,
      status: record.status,
      okCount: record.okCount,
      relayCount: record.relayCount,
      label: deliveryLabel(record),
    })),
    sequences: {
      buyerSeq: reduced.lastSeqByAuthor[buyer] ?? 0,
      sellerSeq: reduced.lastSeqByAuthor[seller] ?? 0,
      localSeq: local ? (reduced.lastSeqByAuthor[local] ?? 0) : 0,
      peerSeq: peer ? (reduced.lastSeqByAuthor[peer] ?? 0) : 0,
      needsResync: reduced.needsResync || (input.stored.bufferedEvents?.length ?? 0) > 0,
      buffered: input.stored.bufferedEvents?.length ?? reduced.buffered.length,
      peerAckSeq: local ? peerAckedSeq(input.stored, local) : (input.stored.peerAckSeq ?? 0),
      pendingSeqs: local ? pendingResend(input.stored, local).map((event) => event.envelope.seq) : [],
      republishAttempts: input.stored.republishAttempts ?? 0,
    },
    arkade: {
      fundingTxid: fundingTxidFromTrade(input.stored),
      settlementTxid: input.stored.trade.settleArkTxid ?? input.stored.settlement?.arkTxid ?? null,
      forfeitTxid:
        input.stored.trade.settlementAction === 'forfeit'
          ? (input.stored.trade.settleArkTxid ?? input.stored.settlement?.arkTxid ?? null)
          : null,
      settlementAction: input.stored.trade.settlementAction ?? input.stored.settlement?.action ?? null,
    },
    lightning: loadPendingSwaps().map((swap) => ({
      id: swap.id,
      direction: swap.direction,
      status: swap.status,
      amountSats: swap.amountSats,
      feeSats:
        typeof swap.netSats === 'number' && swap.amountSats >= swap.netSats ? swap.amountSats - swap.netSats : undefined,
    })),
    payoutChunks: (sweep?.chunks ?? []).map((chunk) => ({
      id: chunk.id,
      receiveSats: chunk.receiveSats,
      status: chunk.status === 'settled' ? 'paid' : chunk.status,
      swapId: chunk.swapId,
    })),
  }
  return redactProtocolSyncLog(log) as ProtocolSyncLog
}

export function exportProtocolSyncLog(input: {
  stored: StoredTrade
  customRelays?: string[]
  localTradePubkey?: string
}): string {
  const log = buildProtocolSyncLog(input)
  return JSON.stringify(log, null, 2)
}

export function protocolSyncLogContainsSecrets(exported: string): boolean {
  return /nsec1[a-z0-9]+/i.test(exported) || /arkSecretHex/i.test(exported) || /"secretHex"\s*:/i.test(exported)
}
