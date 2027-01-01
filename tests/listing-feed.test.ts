import { describe, expect, it } from 'vitest'
import {
  checkedAgoLabel,
  listingFeedBusy,
  listingFeedLoadingCopy,
  nextListingRetryDelayMs,
} from '../src/lib/listingFeed'

describe('listing feed copy', () => {
  it('keeps the market busy until the feed is ready', () => {
    expect(listingFeedBusy({ phase: 'loading', answered: 2, total: 5 })).toBe(true)
    expect(listingFeedBusy({ phase: 'retrying', answered: 5, total: 5 })).toBe(true)
    expect(listingFeedBusy({ phase: 'ready', answered: 5, total: 5 })).toBe(false)
  })

  it('uses the loading and retry copy from the market request', () => {
    expect(listingFeedLoadingCopy({ phase: 'loading', answered: 2, total: 5 })).toBe(
      'Loading listings from relays… 2 of 5',
    )
    expect(listingFeedLoadingCopy({ phase: 'retrying', answered: 5, total: 5 })).toBe(
      "Couldn't reach the relays, retrying",
    )
  })

  it('backs off gently between listing retries', () => {
    expect(nextListingRetryDelayMs(0)).toBe(2_000)
    expect(nextListingRetryDelayMs(1)).toBe(4_000)
    expect(nextListingRetryDelayMs(2)).toBe(8_000)
    expect(nextListingRetryDelayMs(3)).toBe(16_000)
    expect(nextListingRetryDelayMs(9)).toBe(16_000)
  })

  it('labels a recent trade check', () => {
    expect(checkedAgoLabel(1_000, 1_000)).toBe('Checked just now')
    expect(checkedAgoLabel(1_000, 1_000 + 120_000)).toBe('Checked 2 min ago')
  })
})
