import { describe, expect, it } from 'vitest'
import { formatRequestLog, truncateLogField } from '../src/log.ts'

describe('request logging', () => {
  it('formats one concise crawler line', () => {
    expect(
      formatRequestLog({
        method: 'GET',
        path: '/l/abc/listing',
        status: 200,
        durationMs: 142.4,
        cache: 'miss',
        userAgent: 'Twitterbot/1.0',
      }),
    ).toBe('GET /l/abc/listing 200 142ms cache=miss ua="Twitterbot/1.0"')
  })

  it('truncates long paths and user agents cleanly', () => {
    expect(truncateLogField('a'.repeat(20), 8)).toBe('aaaaaaa…')
    const line = formatRequestLog({
      method: 'GET',
      path: `/l/${'a'.repeat(200)}`,
      status: 200,
      durationMs: 9,
      cache: 'hit',
      userAgent: `Twitterbot/1.0 ${'x'.repeat(200)}`,
    })
    expect(line.length).toBeLessThan(240)
    expect(line).toContain('…')
    expect(line).toContain('cache=hit')
  })
})
