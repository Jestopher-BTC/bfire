import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')

describe('Open Graph and Twitter Card tags', () => {
  it('uses absolute https image URLs and the required share tags', () => {
    expect(html).toContain('property="og:image" content="https://bfire.org/og.jpg"')
    expect(html).toContain('property="og:url" content="https://bfire.org/"')
    expect(html).toContain('property="og:type" content="website"')
    expect(html).toContain('property="og:description"')
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
    expect(html).toContain('name="twitter:image" content="https://bfire.org/og.jpg"')
    expect(html).toContain('name="twitter:title"')
    expect(html).toContain('name="twitter:description"')
    expect(html).toContain('property="og:image:width" content="1200"')
    expect(html).toContain('property="og:image:height" content="630"')
    expect(html).not.toContain('property="og:image" content="/og.jpg"')
  })
})
