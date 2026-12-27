import { needsOnboarding } from './onboarding'
import type { Listing, Session } from '../types'

export const LIVE_LISTING_DEMO_OFFER_MESSAGE =
  'This is a real live listing. Switch to Live mode and use a live account before sending an offer. A practice offer stays on this device and never reaches the seller.'

const ONBOARDING_RETURN_KEY = 'bfire:onboardingReturn'

/** Built-in practice listings are the only listings that may take a local demo offer. */
export function isSampleListing(listing: Pick<Listing, 'sample'> | null | undefined): boolean {
  return Boolean(listing?.sample)
}

export function isLiveListing(listing: Pick<Listing, 'sample'> | null | undefined): boolean {
  return Boolean(listing) && !listing?.sample
}

export function liveTradeSessionReady(
  session: Pick<Session, 'pubkey' | 'vaultUnlocked' | 'tradePubkey' | 'tradeSecretHex'> | null | undefined,
): boolean {
  return Boolean(session?.pubkey && session.vaultUnlocked && session.tradePubkey && session.tradeSecretHex)
}

/** Live offers need a finished account: vault unlocked and onboarding completed. */
export function liveOfferAccountReady(
  session: Pick<Session, 'pubkey' | 'vaultUnlocked' | 'tradePubkey' | 'tradeSecretHex'> | null | undefined,
): boolean {
  return liveTradeSessionReady(session) && !needsOnboarding(session ?? null)
}

export const LIVE_OFFER_ACCOUNT_MESSAGE =
  'Create or connect a BFire account before starting a live offer. You will come back to this listing when the account is ready.'

/** Real live listings cannot take a practice/demo offer, even if the visitor has no account yet. */
export function liveListingNeedsLiveOffer(
  listing: Pick<Listing, 'sample'> | null | undefined,
  sandbox: boolean,
  session: Pick<Session, 'pubkey' | 'vaultUnlocked' | 'tradePubkey' | 'tradeSecretHex'> | null | undefined,
): boolean {
  if (!isLiveListing(listing)) return false
  if (sandbox) return true
  return !liveOfferAccountReady(session)
}

export function liveOfferCtaLabel(options: {
  sandbox: boolean
  session: Pick<Session, 'pubkey'> | null | undefined
  accountReady: boolean
}): string {
  if (!options.accountReady && options.session?.pubkey) return 'Unlock your account to make an offer'
  if (!options.session?.pubkey) return 'Create an account to make an offer'
  if (options.sandbox) return 'Leave practice and make an offer'
  return 'Create an account to make an offer'
}

/** Keep post-onboarding returns on in-app paths so Welcome cannot bounce off-site. */
export function isSafeOnboardingReturnPath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/welcome')) return false
  return true
}

export function rememberOnboardingReturn(path: string): void {
  if (!isSafeOnboardingReturnPath(path)) return
  try {
    sessionStorage.setItem(ONBOARDING_RETURN_KEY, path)
  } catch {
    // Ignore private-mode storage failures; Welcome still falls back to Market.
  }
}

export function peekOnboardingReturn(): string | null {
  try {
    const path = sessionStorage.getItem(ONBOARDING_RETURN_KEY)
    return path && isSafeOnboardingReturnPath(path) ? path : null
  } catch {
    return null
  }
}

export function takeOnboardingReturn(): string | null {
  const path = peekOnboardingReturn()
  try {
    sessionStorage.removeItem(ONBOARDING_RETURN_KEY)
  } catch {
    // Ignore storage failures after a successful read.
  }
  return path
}
