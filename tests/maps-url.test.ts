import { describe, expect, it } from 'vitest'
import { detectMapsApp, mapsLinkProps, mapsUrl } from '../src/lib/mapsUrl'

const ANDROID = {
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  platform: 'Linux armv8l',
  maxTouchPoints: 5,
}
const IPHONE = {
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  platform: 'iPhone',
  maxTouchPoints: 5,
}
const IPAD_LEGACY = {
  userAgent:
    'Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1',
  platform: 'iPad',
  maxTouchPoints: 5,
}
const IPADOS_DESKTOP_UA = {
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  platform: 'MacIntel',
  maxTouchPoints: 5,
}
const MAC_DESKTOP = { ...IPADOS_DESKTOP_UA, maxTouchPoints: 0 }
const WINDOWS_DESKTOP = {
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  platform: 'Win32',
  maxTouchPoints: 0,
}

describe('maps platform detection', () => {
  it('detects Android, iPhone, iPad, and iPadOS desktop UA', () => {
    expect(detectMapsApp(ANDROID)).toBe('android')
    expect(detectMapsApp(IPHONE)).toBe('apple')
    expect(detectMapsApp(IPAD_LEGACY)).toBe('apple')
    expect(detectMapsApp(IPADOS_DESKTOP_UA)).toBe('apple')
  })

  it('treats desktop Macs and other desktops as web', () => {
    expect(detectMapsApp(MAC_DESKTOP)).toBe('web')
    expect(detectMapsApp(WINDOWS_DESKTOP)).toBe('web')
    expect(detectMapsApp({})).toBe('web')
  })
})

describe('Android geo: links', () => {
  it('pins coordinates with a label', () => {
    expect(mapsUrl({ lat: 34.0522, lon: -118.2437, label: 'Grand Central Market' }, ANDROID)).toBe(
      'geo:34.0522,-118.2437?q=34.0522,-118.2437(Grand%20Central%20Market)',
    )
  })

  it('pins coordinates without a label', () => {
    expect(mapsUrl({ lat: 34.0522, lon: -118.2437 }, ANDROID)).toBe('geo:34.0522,-118.2437?q=34.0522,-118.2437')
  })

  it('searches a text-only query', () => {
    expect(mapsUrl({ query: 'Blue Bottle Coffee, LA' }, ANDROID)).toBe('geo:0,0?q=Blue%20Bottle%20Coffee%2C%20LA')
  })

  it('opens in the same tab so no blank tab is left behind', () => {
    const href = mapsUrl({ lat: 1, lon: 2 }, ANDROID)!
    expect(mapsLinkProps(href)).toEqual({})
  })
})

describe('iOS / iPadOS Apple Maps links', () => {
  for (const [name, platform] of [
    ['iPhone', IPHONE],
    ['iPadOS', IPADOS_DESKTOP_UA],
  ] as const) {
    it(`${name}: pins coordinates with a label`, () => {
      expect(mapsUrl({ lat: 34.0522, lon: -118.2437, label: 'Grand Central Market' }, platform)).toBe(
        'https://maps.apple.com/?ll=34.0522,-118.2437&q=Grand%20Central%20Market',
      )
    })

    it(`${name}: pins coordinates without a label`, () => {
      expect(mapsUrl({ lat: 34.0522, lon: -118.2437 }, platform)).toBe(
        'https://maps.apple.com/?ll=34.0522,-118.2437&q=34.0522%2C-118.2437',
      )
    })

    it(`${name}: searches a text-only query`, () => {
      expect(mapsUrl({ query: 'Blue Bottle Coffee, LA' }, platform)).toBe(
        'https://maps.apple.com/?q=Blue%20Bottle%20Coffee%2C%20LA',
      )
    })
  }

  it('opens https links in a new tab', () => {
    const href = mapsUrl({ lat: 1, lon: 2 }, IPHONE)!
    expect(mapsLinkProps(href)).toEqual({ target: '_blank', rel: 'noopener noreferrer' })
  })
})

describe('desktop Google Maps links', () => {
  it('searches coordinates', () => {
    expect(mapsUrl({ lat: 34.0522, lon: -118.2437, label: 'Grand Central Market' }, WINDOWS_DESKTOP)).toBe(
      'https://www.google.com/maps/search/?api=1&query=34.0522%2C-118.2437',
    )
    expect(mapsUrl({ lat: 34.0522, lon: -118.2437 }, MAC_DESKTOP)).toBe(
      'https://www.google.com/maps/search/?api=1&query=34.0522%2C-118.2437',
    )
  })

  it('searches a text-only query', () => {
    expect(mapsUrl({ query: 'Blue Bottle Coffee, LA' }, WINDOWS_DESKTOP)).toBe(
      'https://www.google.com/maps/search/?api=1&query=Blue%20Bottle%20Coffee%2C%20LA',
    )
  })

  it('opens https links in a new tab', () => {
    const href = mapsUrl({ lat: 1, lon: 2 }, WINDOWS_DESKTOP)!
    expect(mapsLinkProps(href)).toEqual({ target: '_blank', rel: 'noopener noreferrer' })
  })
})

describe('maps URL fallbacks', () => {
  it('falls back to the label as a text query when coordinates are missing or invalid', () => {
    expect(mapsUrl({ label: 'Union Station' }, ANDROID)).toBe('geo:0,0?q=Union%20Station')
    expect(mapsUrl({ lat: Number.NaN, lon: 5, query: 'Union Station' }, IPHONE)).toBe(
      'https://maps.apple.com/?q=Union%20Station',
    )
    expect(mapsUrl({ lat: 120, lon: 5, query: 'Union Station' }, WINDOWS_DESKTOP)).toBe(
      'https://www.google.com/maps/search/?api=1&query=Union%20Station',
    )
  })

  it('returns null when there is nothing to link', () => {
    expect(mapsUrl({}, ANDROID)).toBeNull()
    expect(mapsUrl({ query: '   ' }, IPHONE)).toBeNull()
  })

  it('never links to OpenStreetMap', () => {
    for (const platform of [ANDROID, IPHONE, WINDOWS_DESKTOP]) {
      expect(mapsUrl({ lat: 34.0522, lon: -118.2437 }, platform)).not.toContain('openstreetmap')
    }
  })
})
