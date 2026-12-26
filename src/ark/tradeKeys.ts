import {
  createTradeArkBackup,
  deriveTradeArkKeypair,
  randomTradeArkKeypair,
  restoreTradeArkBackup,
  type TradeArkKeypair,
} from './keys'
import { loadTradeArkBackups, upsertTradeArkBackup } from './recoveryStore'
import type { Session } from '../types'

export async function ensureTradeArkKeypair(input: {
  tradeId: string
  session: Session
}): Promise<TradeArkKeypair> {
  const existing = loadTradeArkBackups().find((item) => item.tradeId === input.tradeId)
  if (existing && input.session.secretHex) {
    const restored = restoreTradeArkBackup({
      ciphertext: existing.ciphertext,
      nostrSecretHex: input.session.secretHex,
      nostrPubkey: input.session.pubkey,
    })
    return {
      tradeId: restored.tradeId,
      secretHex: restored.secretHex,
      pubkey: restored.pubkey,
      source: 'derived',
    }
  }
  const keypair = input.session.secretHex
    ? await deriveTradeArkKeypair({ tradeId: input.tradeId, nostrSecretHex: input.session.secretHex })
    : await randomTradeArkKeypair(input.tradeId)
  if (input.session.secretHex) {
    const backup = createTradeArkBackup({
      keypair,
      nostrSecretHex: input.session.secretHex,
      nostrPubkey: input.session.pubkey,
    })
    upsertTradeArkBackup({
      tradeId: input.tradeId,
      ciphertext: backup.ciphertext,
      createdAt: backup.createdAt,
    })
  }
  return keypair
}

export function restoreTradeArkKeypairFromBackup(input: {
  tradeId: string
  session: Session
}): TradeArkKeypair | null {
  if (!input.session.secretHex) return null
  const existing = loadTradeArkBackups().find((item) => item.tradeId === input.tradeId)
  if (!existing) return null
  const restored = restoreTradeArkBackup({
    ciphertext: existing.ciphertext,
    nostrSecretHex: input.session.secretHex,
    nostrPubkey: input.session.pubkey,
  })
  return {
    tradeId: restored.tradeId,
    secretHex: restored.secretHex,
    pubkey: restored.pubkey,
    source: 'derived',
  }
}
