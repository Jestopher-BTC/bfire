import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../../src/styles.css', import.meta.url), 'utf8')

describe('v0.3 trade card padding', () => {
  it('gives every panel trade card the shared panel padding', () => {
    expect(css).toMatch(/\.trade-row\.panel\s*\{\s*padding:\s*18px/)
    expect(css).not.toMatch(/\.listing-trades \.trade-row\.panel\s*\{\s*padding:\s*18px/)
  })
})
