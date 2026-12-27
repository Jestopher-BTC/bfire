/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  isLiveListing,
  liveListingNeedsLiveOffer,
  liveOfferAccountReady,
  isSafeOnboardingReturnPath,
  liveOfferCtaLabel,
  liveTradeSessionReady,
  rememberOnboardingReturn,
  peekOnboardingReturn,
} from '../src/lib/liveOfferGate'
import { markOnboardingComplete } from '../src/lib/onboarding'
import { sampleListings } from '../src/sandbox/samples'
import type { Session } from '../src/types'

const liveListing = { sample: false }
const sample = sampleListings()[0]!

const readySession = {
  pubkey: 'aa'.repeat(32),
  vaultUnlocked: true,
  tradePubkey: 'bb'.repeat(32),
  tradeSecretHex: 'cc'.repeat(32),
} as Session

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

describe('live offer gate', () => {
  it('treats sample listings as practice listings and everything else as live', () => {
    expect(isLiveListing(sample)).toBe(false)
    expect(isLiveListing(liveListing)).toBe(true)
  })

  it('blocks a live listing in Practice mode even with no account', () => {
    expect(liveListingNeedsLiveOffer(liveListing, true, null)).toBe(true)
    expect(liveListingNeedsLiveOffer(sample, true, null)).toBe(false)
  })

  it('blocks a live listing in Live mode until a vault-ready session exists', () => {
    expect(liveTradeSessionReady(null)).toBe(false)
    expect(liveOfferAccountReady(null)).toBe(false)
    expect(liveListingNeedsLiveOffer(liveListing, false, null)).toBe(true)
    expect(liveListingNeedsLiveOffer(liveListing, false, readySession)).toBe(true)
    markOnboardingComplete(readySession.pubkey)
    expect(liveOfferAccountReady(readySession)).toBe(true)
    expect(liveListingNeedsLiveOffer(liveListing, false, readySession)).toBe(false)
  })

  it('picks a one-tap CTA for switching or creating a live account', () => {
    expect(liveOfferCtaLabel({ sandbox: true, session: null, accountReady: false })).toBe(
      'Create an account to make an offer',
    )
    expect(liveOfferCtaLabel({ sandbox: true, session: readySession, accountReady: true })).toBe(
      'Leave practice and make an offer',
    )
  })

  it('remembers an in-app return path after Live account setup', () => {
    expect(isSafeOnboardingReturnPath('/listings')).toBe(true)
    expect(isSafeOnboardingReturnPath(`/l/${'a'.repeat(64)}/old-lamp`)).toBe(true)
    expect(isSafeOnboardingReturnPath('https://evil.example')).toBe(false)
    expect(isSafeOnboardingReturnPath('/welcome')).toBe(false)
    rememberOnboardingReturn('/listings')
    expect(peekOnboardingReturn()).toBe('/listings')
  })
})
