import { decrypt, encrypt, getConversationKey } from 'nostr-tools/nip44'
import { finalizeEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { BACKUP_KIND, PROTOCOL_VERSION } from '../protocol/constants'
import type { Session } from '../types'

export interface WalletBackupPlain {
  bf: typeof PROTOCOL_VERSION
  type: 'wallet.backup'
  nostrSecretHex?: string
  arkSecretHex: string
  lud16: string
  createdAt: number
}

export function createBackupEvent(session: Session): NostrEvent {
  if (!session.secretHex) {
    throw new Error('Self-encrypted backup needs a local Nostr key. Export from an ephemeral session, or paste a backup created earlier.')
  }
  const secret = hexToBytes(session.secretHex)
  const conversation = getConversationKey(secret, session.pubkey)
  const plain: WalletBackupPlain = {
    bf: PROTOCOL_VERSION,
    type: 'wallet.backup',
    nostrSecretHex: session.secretHex,
    arkSecretHex: session.arkSecretHex,
    lud16: session.lud16,
    createdAt: Math.floor(Date.now() / 1000),
  }
  return finalizeEvent(
    {
      kind: BACKUP_KIND,
      created_at: plain.createdAt,
      content: encrypt(JSON.stringify(plain), conversation),
      tags: [
        ['d', 'bfire-wallet'],
        ['alt', 'BFire NIP-44 self-encrypted wallet backup'],
      ],
    },
    secret,
  )
}

export function restoreBackupEvent(event: NostrEvent, secretHex: string): WalletBackupPlain {
  const secret = hexToBytes(secretHex)
  const conversation = getConversationKey(secret, event.pubkey)
  const plain = JSON.parse(decrypt(event.content, conversation)) as WalletBackupPlain
  if (plain.bf !== PROTOCOL_VERSION || plain.type !== 'wallet.backup') {
    throw new Error('Not a BFire wallet backup')
  }
  return plain
}
