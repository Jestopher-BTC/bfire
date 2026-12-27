import { describe, expect, it } from 'vitest'
import {
  TRADE_RESEND_COOLDOWN_MS,
  TRADE_RESYNC_COOLDOWN_MS,
  createTradeSyncPolicy,
} from '../src/protocol/tradeSyncPolicy'
import { resetLiveEscrowRunsForTests, runLiveEscrowExclusively } from '../src/ark/liveEscrowRun'
import type { StoredTrade } from '../src/types'

function clock(start = 1_000_000) {
  let now = start
  return { now: () => now, advance: (ms: number) => (now += ms) }
}

describe('deposit lock publish storm', () => {
  it('lets only one concurrent publisher claim the same rumor while its publish is in flight', async () => {
    const c = clock()
    const policy = createTradeSyncPolicy(c.now)
    // trade_b91ea8bcea6665d6: upserts and resync replies overlapped while relay publishes took seconds.
    const claims = [policy.beginSend('rumor-fund-psbt'), policy.beginSend('rumor-fund-psbt'), policy.beginSend('rumor-fund-psbt')]
    expect(claims).toEqual([true, false, false])
    expect(policy.shouldSend('rumor-fund-psbt')).toBe(false)
    policy.markPublished('rumor-fund-psbt')
    policy.endSend('rumor-fund-psbt')
    // Still inside the resend cooldown afterwards.
    expect(policy.beginSend('rumor-fund-psbt')).toBe(false)
    c.advance(TRADE_RESEND_COOLDOWN_MS)
    expect(policy.beginSend('rumor-fund-psbt')).toBe(true)
  })

  it('releases the claim when a publish throws so the event can be retried', () => {
    const policy = createTradeSyncPolicy()
    expect(policy.beginSend('rumor-a')).toBe(true)
    policy.endSend('rumor-a')
    expect(policy.beginSend('rumor-a')).toBe(true)
  })

  it('does not re-wrap an event in a resync reply while it is in flight or was just sent', () => {
    const c = clock()
    const policy = createTradeSyncPolicy(c.now)
    expect(policy.beginReplay('finalize')).toBe(true) // never sent: first reply may send it
    expect(policy.beginReplay('finalize')).toBe(false) // concurrent reply
    policy.markPublished('finalize')
    policy.endSend('finalize')
    // Burst of incoming trade.resync requests right after sending: no re-wrap storm.
    for (let i = 0; i < 10; i += 1) expect(policy.beginReplay('finalize')).toBe(false)
    c.advance(TRADE_RESEND_COOLDOWN_MS)
    expect(policy.beginReplay('finalize')).toBe(true)
    policy.markPublished('finalize')
    policy.endSend('finalize')
    // Replies are still possible later, even past the normal resend attempt cap.
    for (let i = 0; i < 4; i += 1) {
      c.advance(TRADE_RESEND_COOLDOWN_MS * 8)
      expect(policy.beginReplay('finalize')).toBe(true)
      policy.markPublished('finalize')
      policy.endSend('finalize')
    }
  })

  it('keeps the resync cooldown claimed across an await so concurrent emitters send one resync', async () => {
    const c = clock()
    const policy = createTradeSyncPolicy(c.now)
    const emitted: string[] = []
    async function emit(source: string) {
      if (!policy.shouldEmitResync('trade_b91ea8bcea6665d6')) return
      policy.markResync('trade_b91ea8bcea6665d6')
      await Promise.resolve() // write lock wait
      emitted.push(source)
    }
    await Promise.all([emit('ingest'), emit('ingest'), emit('refresh')])
    expect(emitted).toHaveLength(1)
    c.advance(TRADE_RESYNC_COOLDOWN_MS)
    await emit('later')
    expect(emitted).toHaveLength(2)
  })
})

describe('escrow funding single flight', () => {
  it('never overlaps runs for the same trade and coalesces bursts into one follow-up pass', async () => {
    resetLiveEscrowRunsForTests()
    const snapshot = { id: 'trade_b91ea8bcea6665d6' } as StoredTrade
    let active = 0
    let maxActive = 0
    let runs = 0
    const run = async () => {
      runs += 1
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return snapshot
    }
    const calls = Array.from({ length: 12 }, () => runLiveEscrowExclusively(snapshot.id, run, () => snapshot))
    await Promise.all(calls)
    expect(maxActive).toBe(1)
    // First run plus one coalesced follow-up for everything that arrived meanwhile.
    expect(runs).toBe(2)
  })

  it('runs trades independently and recovers after a failed run', async () => {
    resetLiveEscrowRunsForTests()
    const a = { id: 'a' } as StoredTrade
    const b = { id: 'b' } as StoredTrade
    await expect(
      runLiveEscrowExclusively('a', async () => {
        throw new Error('operator rejected')
      }, () => a),
    ).rejects.toThrow('operator rejected')
    await expect(runLiveEscrowExclusively('a', async () => a, () => a)).resolves.toBe(a)
    await expect(runLiveEscrowExclusively('b', async () => b, () => b)).resolves.toBe(b)
  })
})
