import type { TradeRecord } from '../state/v03/record'

export interface V03ProtocolLog {
  protocol: 'v0.3'
  tradeId: string
  role: string
  place: string
  fault: string | null
  closed: boolean
  sent: string[]
  received: string[]
}

let snapshots: V03ProtocolLog[] = []

function rumorType(content: string): string | null {
  try {
    const parsed = JSON.parse(content) as { type?: unknown }
    return typeof parsed.type === 'string' ? parsed.type : null
  } catch {
    return null
  }
}

/** Redacted v0.3 trade snapshot for tester uploads. No keys, rumors, or message bodies. */
export function rememberV03Trades(records: TradeRecord[]): void {
  snapshots = records.slice(-8).map((record) => ({
    protocol: 'v0.3',
    tradeId: record.id,
    role: record.role,
    place: record.place.kind,
    fault: record.fault ?? null,
    closed: Boolean(record.closed),
    sent: record.sent.map(({ rumor }) => rumorType(rumor.content)).filter((type): type is string => Boolean(type)),
    received: record.received.map(({ type }) => type),
  }))
}

export function v03ProtocolLogs(): V03ProtocolLog[] {
  return snapshots
}

export function resetV03ProtocolLogsForTests(): void {
  snapshots = []
}
