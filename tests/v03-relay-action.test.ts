import { describe, expect, it } from 'vitest'
import { v03ActionPhase } from '../src/lib/relayAction'
import { v03ChatTick } from '../src/lib/v03RelayAction'
import type { TradeRecord } from '../src/state/v03/record'

describe('v0.3 relay action', () => {
  it('stays sending until publish returns, then sent only after the v0.3 rule', () => {
    expect(v03ActionPhase(1, false)).toBe('sending')
    expect(v03ActionPhase(2, false)).toBe('sending')
    expect(v03ActionPhase(2, true)).toBe('sent')
    expect(v03ActionPhase(1, true)).toBe('sent')
    expect(v03ActionPhase(0, true)).toBe('failed')
  })

  it('shows a chat tick only after the message was accepted under that rule', () => {
    const record = {
      sent: [{ rumor: { id: 'msg-1' }, tries: 0, sentAt: 0, nextAt: 0 }],
      received: [],
    } as unknown as TradeRecord
    expect(v03ChatTick(record, 'msg-1', true)).toBeNull()
    record.sent[0]!.sentAt = 10
    expect(v03ChatTick(record, 'msg-1', true)).toBe('sent')
    record.received = [{ re: 'msg-1' }] as TradeRecord['received']
    expect(v03ChatTick(record, 'msg-1', true)).toBe('seen')
    expect(v03ChatTick(record, 'msg-1', false)).toBeNull()
  })
})
