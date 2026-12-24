export const PROTOCOL_VERSION = '0.1'
export const LISTING_KIND = 30402
export const HANDLER_KIND = 31990
export const BACKUP_KIND = 30078
export const DEFAULT_BOND_RATIO = 1
export const DEFAULT_TIMEOUT_SEC = 60 * 60 * 48
export const FLAKE_SEC = 10 * 60
export const BATCH_SAFETY_SEC = 48 * 60 * 60
export const DEFAULT_FORFEIT = 'opensats@npub.cash'
export const DEFAULT_ARK_SERVER = 'https://mutinynet.arkade.sh'
export const DEFAULT_RELAYS = [
  'wss://relay.primal.net',
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.ditto.pub',
  'wss://nostr.bitcoiner.social',
  'wss://offchain.pub',
]
/** Previous app defaults, including the relay that now fails the TLS handshake. */
export const LEGACY_DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.nostr.band',
  'wss://relay.primal.net',
]
export const APP_NAME = 'BFire'
export const HANDLER_D = 'bfire'
/** Stay under typical public-relay event caps (~64 KB) with room for JSON overhead. */
export const MAX_LISTING_EVENT_BYTES = 48_000
/** Compressed JPEG budget so a listing with a photo still fits in MAX_LISTING_EVENT_BYTES. */
export const MAX_LISTING_PHOTO_BYTES = 14_000
