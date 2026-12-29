import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CombinedCache, DiskCache, MemoryLru, SingleFlight } from '../src/cache.ts'

describe('cache and single-flight', () => {
  it('expires memory entries and stays under the byte cap', () => {
    const lru = new MemoryLru(10, 50)
    lru.set('a', Buffer.from('12345'), 1_000)
    lru.set('b', Buffer.from('67890'), 1_000)
    expect(lru.get('a', 1_010)?.toString()).toBe('12345')
    lru.set('c', Buffer.from('zzzzz'), 1_010)
    expect(lru.sizeBytes).toBeLessThanOrEqual(10)
    expect(lru.get('a', 1_080)).toBeNull()
  })

  it('reads disk cache until TTL and evicts when over the disk cap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bfire-og-cache-'))
    const disk = new DiskCache(dir, 12, 60_000)
    await disk.set('one', Buffer.from('aaaaaa'))
    await disk.set('two', Buffer.from('bbbbbb'))
    expect((await disk.get('one'))?.toString()).toBe('aaaaaa')
    await disk.set('three', Buffer.from('cccccc'))
    const remaining = [await disk.get('one'), await disk.get('two'), await disk.get('three')].filter(Boolean)
    expect(remaining.length).toBeLessThan(3)
  })

  it('promotes disk hits into memory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bfire-og-combo-'))
    const cache = new CombinedCache(new MemoryLru(1024, 60_000), new DiskCache(dir, 1024, 60_000))
    await cache.set('card', Buffer.from('png-bytes'))
    cache.memory.delete('card')
    expect((await cache.get('card'))?.toString()).toBe('png-bytes')
    expect(cache.memory.get('card')?.toString()).toBe('png-bytes')
  })

  it('coalesces identical work and never renders more than one PNG at a time', async () => {
    const flight = new SingleFlight()
    let lookups = 0
    const lookup = () =>
      flight.run('listing', async () => {
        lookups += 1
        await new Promise((resolve) => setTimeout(resolve, 30))
        return 'ok'
      })
    const [a, b] = await Promise.all([lookup(), lookup()])
    expect(a).toBe('ok')
    expect(b).toBe('ok')
    expect(lookups).toBe(1)

    let concurrent = 0
    const render = () =>
      flight.render(async () => {
        concurrent += 1
        expect(concurrent).toBe(1)
        await new Promise((resolve) => setTimeout(resolve, 20))
        concurrent -= 1
        return 'png'
      })
    await Promise.all([render(), render(), render()])
    expect(flight.maxConcurrentRendersSeen).toBe(1)
  })

  it('ignores a stale disk file after TTL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bfire-og-ttl-'))
    const stale = new DiskCache(dir, 1024, 1)
    await stale.set('old', Buffer.from('stale'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await stale.get('old')).toBeNull()
    const fresh = new DiskCache(dir, 1024, 60_000)
    await writeFile(fresh.pathFor('fresh'), 'fresh')
    expect((await fresh.get('fresh'))?.toString()).toBe('fresh')
  })
})
