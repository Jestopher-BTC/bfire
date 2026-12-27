import { networks, OPERATOR_URL } from '@arkade-os/sdk'

export const PROTOCOL_VERSION = '0.2'
export const LISTING_KIND = 30402
export const RECEIPT_KIND = 30403
export const REVIEW_KIND = 30404
export const HANDLER_KIND = 31990
export const BACKUP_KIND = 30078
export const IDENTITY_KIND = 30078
export const IDENTITY_D = 'bfire:identity'
export const GIFT_WRAP_KIND = 1059
export const SEAL_KIND = 13
export const RUMOR_KIND = 14
export const DEFAULT_BOND_RATIO = 1
/** Bitcoin offers settle by bank or payment app, so they keep a short window. */
export const BTC_TIMEOUT_SEC = 48 * 60 * 60
export const DEFAULT_BTC_BOND_RATIO = 0.15
export const BTC_MARKET_TAG = 'bfire-btc'
/** Final escrow deadline for new listings. The app guides each step on a shorter schedule. */
export const DEFAULT_TIMEOUT_SEC = 14 * 24 * 60 * 60
/** Longest escrow window. Both people's apps must use the same value, or they build different escrows. */
export const MAX_TRADE_TIMEOUT_SEC = 14 * 24 * 60 * 60
/** The longest window before this app allowed 14 days. Trades already locked with it keep it. */
export const LEGACY_MAX_TIMEOUT_SEC = 7 * 24 * 60 * 60
/** For listings and saved trades that carry no window. Older apps read these as 48 hours too. */
export const UNSTATED_TIMEOUT_SEC = 48 * 60 * 60
export const FLAKE_SEC = 12 * 60 * 60

/** Human-readable lock/flake window, derived from `FLAKE_SEC` so copy cannot drift. */
export function flakeWindowPhrase(seconds: number = FLAKE_SEC): string {
  if (seconds > 0 && seconds % 3600 === 0) {
    const hours = seconds / 3600
    return hours === 1 ? '1 hour' : `${hours} hours`
  }
  if (seconds > 0 && seconds % 60 === 0) {
    const minutes = seconds / 60
    return minutes === 1 ? '1 minute' : `${minutes} minutes`
  }
  return `${Math.max(0, Math.floor(seconds))} seconds`
}

export function flakeWindowAdjective(seconds: number = FLAKE_SEC): string {
  if (seconds > 0 && seconds % 3600 === 0) {
    const hours = seconds / 3600
    return hours === 1 ? '1-hour' : `${hours}-hour`
  }
  if (seconds > 0 && seconds % 60 === 0) {
    const minutes = seconds / 60
    return minutes === 1 ? '1-minute' : `${minutes}-minute`
  }
  return `${Math.max(0, Math.floor(seconds))}-second`
}
export const OFFER_EXPIRE_SEC = 24 * 60 * 60
export const BATCH_SAFETY_SEC = 48 * 60 * 60

/** Hosted Arkade networks this app supports. */
export type ArkadeNetworkName = 'bitcoin' | 'mutinynet'

/** Official Mutinynet faucet return Lightning Address from https://faucet.mutinynet.com */
export const MUTINYNET_FORFEIT = 'refund@lnurl.mutinynet.com'
/** OpenSats donation Lightning Address, kept as a verified mainnet beneficiary. */
export const MAINNET_FORFEIT = 'opensats@npub.cash'
/** Placeholder Brink destination, ready for a later verified-registry update. */
export const BRINK_FORFEIT = 'donate@brink.dev'
/** Official ₿Fire protocol maintainer Lightning Address used as the default mainnet forfeit destination. */
export const BFIRE_MAINTAINER_LIGHTNING_ADDRESS = 'bfire@ambosspay.com'

function readMaintainerForfeit(): string {
  try {
    const fromEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_BFIRE_MAINTAINER_FORFEIT : undefined
    if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim().toLowerCase()
  } catch {
    // Fall through to the official maintainer Lightning Address.
  }
  return BFIRE_MAINTAINER_LIGHTNING_ADDRESS
}

/** Configurable mainnet maintainer destination, labeled ₿Fire Protocol Maintainers. */
export const BFIRE_MAINTAINERS_FORFEIT = readMaintainerForfeit()

/**
 * Official mainnet Arkade forfeit address for ₿Fire Protocol Maintainers (`bfire@ambosspay.com`)
 * on https://arkade.computer. `VITE_BFIRE_MAINTAINER_FORFEIT_ARK` overrides this when set.
 */
export const BFIRE_MAINTAINERS_FORFEIT_ARK =
  'ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame'

export function defaultForfeitForNetwork(network: ArkadeNetworkName): string {
  return network === 'bitcoin' ? BFIRE_MAINTAINERS_FORFEIT : MUTINYNET_FORFEIT
}

/**
 * Operator-advertised `vtxoMinAmount` from `/v1/info`.
 * Mainnet (`https://arkade.computer`) is 330 sats; Mutinynet (`https://mutinynet.arkade.sh`) is 1 sat.
 * Live operators still reject outputs below `dust` (330 sats on Mutinynet).
 */
export const ARKADE_MIN_SEND_SATS: Record<ArkadeNetworkName, number> = {
  bitcoin: 330,
  mutinynet: 1,
}

/** Fallback when `/v1/info` omits `dust`. Live Mutinynet currently advertises 330. */
export const ARKADE_DUST_SATS = 330

export function parseArkadeNetwork(value: string | undefined | null): ArkadeNetworkName {
  return value === 'mutinynet' ? 'mutinynet' : 'bitcoin'
}

export const ARKADE_NETWORK: ArkadeNetworkName = parseArkadeNetwork(
  typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ARKADE_NETWORK : undefined,
)

export const DEFAULT_FORFEIT = defaultForfeitForNetwork(ARKADE_NETWORK)

export function operatorUrlFor(network: ArkadeNetworkName = ARKADE_NETWORK): string {
  return OPERATOR_URL[network]
}

/** Bech32 Arkade address HRP without the `1` separator: `ark` or `tark`. */
export function addressHrpFor(network: ArkadeNetworkName = ARKADE_NETWORK): string {
  return networks[network].hrp
}

/** Expected Arkade address prefix, including the separator: `ark1` or `tark1`. */
export function addressPrefixFor(network: ArkadeNetworkName = ARKADE_NETWORK): string {
  return `${addressHrpFor(network)}1`
}

export function minSendAmountFor(network: ArkadeNetworkName = ARKADE_NETWORK): number {
  return ARKADE_MIN_SEND_SATS[network]
}

export function dustAmountFromOperator(
  info?: { dust?: bigint | number | string | null } | null,
  fallback = ARKADE_DUST_SATS,
): number {
  const raw = info?.dust
  const value = typeof raw === 'bigint' ? Number(raw) : typeof raw === 'string' ? Number(raw) : raw
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  return fallback
}

export function networkLabelFor(network: ArkadeNetworkName = ARKADE_NETWORK): string {
  return network === 'bitcoin' ? 'Mainnet' : 'Mutinynet'
}

export const DEFAULT_ARK_SERVER = operatorUrlFor()
export const DEFAULT_RELAYS = [
  'wss://relay.primal.net',
  'wss://nos.lol',
  'wss://relay.ditto.pub',
  'wss://nostr.bitcoiner.social',
  'wss://offchain.pub',
]
/** Public relays that must never be contacted, including from cached profile lists. */
export const RETIRED_RELAYS = ['wss://relay.damus.io', 'wss://relay.nostr.band']
/** Defaults from the live mainnet build that still listed the Damus relay now returning HTTP 503. */
export const PREVIOUS_DEFAULT_RELAYS = [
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
export const BLOSSOM_AUTH_KIND = 24242
export const MAX_LISTING_PHOTOS = 6
export const MAX_LISTING_PHOTO_FILE_BYTES = 10 * 1024 * 1024
export const LISTING_PHOTO_MAX_EDGE = 1600
/** Delivery proof photos stay inside the encrypted trade, never on public Blossom. */
export const MAX_DELIVERY_PHOTOS = 3
export const DELIVERY_PHOTO_MAX_EDGE = 800
export const MAX_DELIVERY_PHOTO_BYTES = 30_000
export const MAX_DELIVERY_PHOTOS_TOTAL_BYTES = 90_000
export const MAX_DELIVERY_PHOTO_FILE_BYTES = 10 * 1024 * 1024
/** Live-verified free public Blossom servers that accept browser uploads from https://bfire.org. */
export const DEFAULT_BLOSSOM_SERVERS = ['https://blossom.primal.net', 'https://cdn.nostrcheck.me'] as const
/** Previous defaults that reject fresh BFire uploads or browser CORS from https://bfire.org. */
export const RETIRED_BLOSSOM_SERVERS = ['https://cdn.satellite.earth'] as const
