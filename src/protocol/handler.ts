import { finalizeEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { APP_NAME, HANDLER_D, HANDLER_KIND, LISTING_KIND } from './constants'

export function buildHandlerEvent(secretHex: string, origin: string): NostrEvent {
  const base = origin.replace(/\/$/, '')
  return finalizeEvent(
    {
      kind: HANDLER_KIND,
      created_at: Math.floor(Date.now() / 1000),
      content: JSON.stringify({
        name: APP_NAME,
        about: 'Peer-to-peer physical commerce with mutual-bond escrow.',
        lud16: 'opensats@npub.cash',
      }),
      tags: [
        ['d', HANDLER_D],
        ['k', String(LISTING_KIND)],
        ['web', `${base}/item/<bech32>`, 'naddr'],
        ['web', `${base}/p/<bech32>`, 'nprofile'],
        ['alt', 'BFire NIP-89 handler for NIP-99 listings'],
      ],
    },
    hexToBytes(secretHex),
  )
}
