/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { bolt11AmountSats } from '../src/lib/bolt11'
import {
  SNAP_DEFAULT_L402_ENDPOINT,
  SNAP_L402_MULTI_SATS,
  SNAP_L402_SINGLE_SATS,
  SNAP_MIN_LISTING_SATS,
  applyPricing,
  canStartSnap,
  catalogFor,
  composeSellDescription,
  draftToSellFields,
  generateSnapDrafts,
  isPlausibleEndpointUrl,
  isPreviewMode,
  isValidZipPrefix,
  l402FeeSats,
  loadSnapEndpointUrl,
  loadSnapToListEnabled,
  mockBolt11,
  normalizeZipPrefix,
  parseTags,
  resetSnapEndpointUrl,
  saveSnapEndpointUrl,
  saveSnapToListEnabled,
  selectedDrafts,
  sellerBondSats,
  shippingEstimateSats,
  toggleKeep,
  updateDraft,
} from '../src/lib/snapToList'

beforeEach(() => {
  localStorage.clear()
})

describe('Snap-to-List draft mapper', () => {
  it('charges 200 sats for a single item and 500 sats for a multi-item batch', () => {
    expect(l402FeeSats('single')).toBe(SNAP_L402_SINGLE_SATS)
    expect(l402FeeSats('multi')).toBe(SNAP_L402_MULTI_SATS)
    expect(bolt11AmountSats(mockBolt11(200))).toBe(200)
    expect(bolt11AmountSats(mockBolt11(500))).toBe(500)
  })

  it('builds one draft for single-item mode and three for a table clear', () => {
    const single = generateSnapDrafts({
      mode: 'single',
      pricing: 'market',
      zipPrefix: '',
      photos: [],
      scenario: 'single-item',
    })
    const multi = generateSnapDrafts({
      mode: 'multi',
      pricing: 'market',
      zipPrefix: '',
      photos: [],
      scenario: 'clear-table',
    })
    expect(single).toHaveLength(1)
    expect(single[0]?.title).toMatch(/Canon AE-1/)
    expect(multi).toHaveLength(3)
    expect(multi.map((draft) => draft.id)).toEqual(['sony-xm4', 'keychron-k2', 'city-bike'])
    expect(catalogFor({ mode: 'multi', scenario: null })).toHaveLength(3)
  })

  it('uses uploaded photos on the draft and falls back to a placeholder in sample mode', () => {
    const sample = generateSnapDrafts({
      mode: 'single',
      pricing: 'quick',
      zipPrefix: '',
      photos: [],
      scenario: 'single-item',
    })
    expect(sample[0]?.images).toEqual(['/listings/camera.svg'])

    const uploaded = generateSnapDrafts({
      mode: 'single',
      pricing: 'quick',
      zipPrefix: '',
      photos: ['data:image/jpeg;base64,aaa', 'data:image/jpeg;base64,bbb'],
      scenario: null,
    })
    expect(uploaded[0]?.images).toEqual(['data:image/jpeg;base64,aaa', 'data:image/jpeg;base64,bbb'])
  })

  it('switches sats prices between Quick sale and Market price', () => {
    const drafts = generateSnapDrafts({
      mode: 'single',
      pricing: 'market',
      zipPrefix: '',
      photos: [],
      scenario: 'single-item',
    })
    expect(drafts[0]?.priceSats).toBe(drafts[0]?.marketSats)
    const quick = applyPricing(drafts, 'quick')
    expect(quick[0]?.priceSats).toBe(drafts[0]?.quickSats)
    expect(quick[0]!.priceSats).toBeLessThan(drafts[0]!.priceSats)
    expect(quick[0]!.priceSats).toBeGreaterThanOrEqual(SNAP_MIN_LISTING_SATS)
  })

  it('marks every sold-comp row as preview example data', () => {
    const drafts = generateSnapDrafts({
      mode: 'multi',
      pricing: 'market',
      zipPrefix: '941',
      photos: [],
      scenario: 'clear-table',
    })
    for (const draft of drafts) {
      expect(draft.comps.length).toBeGreaterThanOrEqual(2)
      expect(draft.comps.length).toBeLessThanOrEqual(3)
      expect(draft.comps.every((comp) => comp.preview === true)).toBe(true)
    }
  })

  it('adjusts shipping from a 3-digit ZIP prefix and keeps bulky items on local pickup', () => {
    expect(normalizeZipPrefix('94-1abc')).toBe('941')
    expect(isValidZipPrefix('')).toBe(true)
    expect(isValidZipPrefix('94')).toBe(false)
    expect(isValidZipPrefix('941')).toBe(true)
    expect(shippingEstimateSats(8400, '')).toBe(8400)
    expect(shippingEstimateSats(8400, '100')).toBeGreaterThan(shippingEstimateSats(8400, '606'))
    expect(shippingEstimateSats(0, '941')).toBe(0)

    const drafts = generateSnapDrafts({
      mode: 'multi',
      pricing: 'market',
      zipPrefix: '941',
      photos: [],
      scenario: 'clear-table',
    })
    const headphones = drafts.find((draft) => draft.id === 'sony-xm4')
    const bike = drafts.find((draft) => draft.id === 'city-bike')
    expect(headphones?.hazmat).toBe(true)
    expect(headphones?.hazmatNote).toMatch(/Ground only/)
    expect(headphones?.fulfillment).toBe('shipping')
    expect(bike?.fulfillment).toBe('meetup')
    expect(bike?.shippingSats).toBe(0)
    expect(bike?.weightLbs).toBeGreaterThan(20)
  })

  it('maps a draft into Sell form fields, including condition, tags, and photos', () => {
    const [draft] = generateSnapDrafts({
      mode: 'single',
      pricing: 'quick',
      zipPrefix: '',
      photos: ['https://blossom.primal.net/camera.jpg'],
      scenario: null,
    })
    const fields = draftToSellFields(draft!)
    expect(fields.title).toBe(draft!.title)
    expect(fields.priceSats).toBe(draft!.quickSats)
    expect(fields.images).toEqual(['https://blossom.primal.net/camera.jpg'])
    expect(fields.fulfillment).toBe('shipping')
    expect(fields.shippingRegion).toBe('us')
    expect(fields.description).toContain('Condition:')
    expect(fields.description).toContain('Tags:')
    expect(composeSellDescription(draft!)).toContain(draft!.description)
  })

  it('maps a bulky draft to meetup fulfillment', () => {
    const bike = generateSnapDrafts({
      mode: 'multi',
      pricing: 'market',
      zipPrefix: '',
      photos: [],
      scenario: 'clear-table',
    }).find((draft) => draft.id === 'city-bike')
    const fields = draftToSellFields(bike!)
    expect(fields.fulfillment).toBe('meetup')
  })

  it('keeps or skips drafts and only publishes selected complete cards', () => {
    let drafts = generateSnapDrafts({
      mode: 'multi',
      pricing: 'market',
      zipPrefix: '',
      photos: [],
      scenario: 'clear-table',
    })
    drafts = toggleKeep(drafts, 'keychron-k2')
    drafts = updateDraft(drafts, 'sony-xm4', { title: 'Sony XM4, edited' })
    expect(drafts.find((draft) => draft.id === 'sony-xm4')?.title).toBe('Sony XM4, edited')
    expect(selectedDrafts(drafts).map((draft) => draft.id)).toEqual(['sony-xm4', 'city-bike'])
  })

  it('requires photos or a demo scenario before the invoice step', () => {
    expect(canStartSnap({ photos: [], scenario: null, zipPrefix: '' })).toBe(false)
    expect(canStartSnap({ photos: [], scenario: 'single-item', zipPrefix: '' })).toBe(true)
    expect(canStartSnap({ photos: ['data:image/jpeg;base64,aaa'], scenario: null, zipPrefix: '941' })).toBe(true)
    expect(canStartSnap({ photos: ['data:image/jpeg;base64,aaa'], scenario: null, zipPrefix: '94' })).toBe(false)
  })

  it('keeps Snap to List experimental access off until it is turned on', () => {
    expect(loadSnapToListEnabled()).toBe(false)
    expect(saveSnapToListEnabled(true)).toBe(true)
    expect(loadSnapToListEnabled()).toBe(true)
    expect(saveSnapToListEnabled(false)).toBe(false)
    expect(loadSnapToListEnabled()).toBe(false)
  })

  it('defaults the L402 endpoint to the live Snap-to-List URL until the user customizes it', () => {
    expect(SNAP_DEFAULT_L402_ENDPOINT).toBe('https://snap.boltda.sh/v1/snap-to-list')
    expect(isPreviewMode('')).toBe(true)
    expect(loadSnapEndpointUrl()).toBe(SNAP_DEFAULT_L402_ENDPOINT)
    expect(isPreviewMode(loadSnapEndpointUrl())).toBe(false)
    expect(isPlausibleEndpointUrl('')).toBe(true)
    expect(isPlausibleEndpointUrl('not a url')).toBe(false)
    expect(isPlausibleEndpointUrl(SNAP_DEFAULT_L402_ENDPOINT)).toBe(true)
    expect(isPlausibleEndpointUrl('https://snap.example/l402')).toBe(true)
    expect(saveSnapEndpointUrl(' https://snap.example/l402 ')).toBe('https://snap.example/l402')
    expect(loadSnapEndpointUrl()).toBe('https://snap.example/l402')
    expect(isPreviewMode(loadSnapEndpointUrl())).toBe(false)
  })

  it('keeps an explicit empty endpoint override for local preview and can reset to the default', () => {
    expect(saveSnapEndpointUrl('')).toBe('')
    expect(loadSnapEndpointUrl()).toBe('')
    expect(isPreviewMode(loadSnapEndpointUrl())).toBe(true)
    expect(saveSnapEndpointUrl('   ')).toBe('')
    expect(loadSnapEndpointUrl()).toBe('')
    expect(resetSnapEndpointUrl()).toBe(SNAP_DEFAULT_L402_ENDPOINT)
    expect(loadSnapEndpointUrl()).toBe(SNAP_DEFAULT_L402_ENDPOINT)
    expect(isPreviewMode(loadSnapEndpointUrl())).toBe(false)
  })

  it('parses tags and previews a refundable seller bond', () => {
    expect(parseTags(' camera, film,  canon ')).toEqual(['camera', 'film', 'canon'])
    expect(sellerBondSats(240_000, 1)).toBe(240_000)
    expect(sellerBondSats(240_000, 0.5)).toBe(120_000)
  })
})
