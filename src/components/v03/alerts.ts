import { CHAT_TEXT_TYPE } from '../../protocol/v03/chat'
import { offerAlertsReady, showTradeNotification } from '../../lib/notifications'
import { loadJson, saveJson } from '../../lib/storage'
import type { TradeSummary } from '../../state/v03/desk'
import { viewerCopy, viewerStateOf } from './words'

const KEY = 'v03Alerts'
const HOUR = 3600
/** Hours before the last day. Each one alerts once, also after a restart. */
const WARN_HOURS = [6, 24, 48]

interface Seen { stage: string; chats: number; warned?: number }
type SeenMap = Record<string, Seen>
export interface TradeAlert { id: string; title: string; body: string }

/**
 * Compares each trade with what this device saw last. It returns the alerts and the new picture.
 * A trade that is new on this device alerts only for an offer, so a restore is silent.
 * No alert names the item, the price or a person, because a lock screen can show it to others.
 */
export function alertsFor(before: SeenMap, trades: TradeSummary[], now: number, restoring = false): { alerts: TradeAlert[]; seen: SeenMap } {
  const seen: SeenMap = {}
  const alerts: TradeAlert[] = []
  for (const { record, trade } of trades) {
    const { stage } = viewerCopy(record.role, viewerStateOf({ record, trade, restoring }))
    const chats = record.received.filter((message) => message.type === CHAT_TEXT_TYPE).length
    const old = before[record.id]
    const next: Seen = { stage: stage.key, chats, ...(old?.warned ? { warned: old.warned } : {}) }
    const say = (title: string, body: string) => alerts.push({ id: record.id, title, body })

    if (old ? old.stage !== stage.key : stage.key === 'offer-answer') {
      if (stage.alert) say(stage.alert.title, stage.alert.body)
    } else if (old && chats > old.chats) say('You have a message', 'Open BFire to read it.')

    if (trade.state === 'locked' && trade.agreement) {
      const deadline = trade.profile.deadline(trade.agreement)
      const left = (deadline - now) / HOUR
      const due = left > 0 ? WARN_HOURS.find((hours) => left <= hours) : undefined
      const mark = due === undefined ? undefined : deadline - due * HOUR
      if (mark !== undefined && (next.warned ?? 0) < mark) {
        say('Your trade ends soon', `${Math.max(1, Math.floor(left))} hours left. Finish it, or you lose what you put in.`)
        next.warned = mark
      }
    }
    seen[record.id] = next
  }
  return { alerts, seen }
}

function isOnScreen(id: string): boolean {
  return document.visibilityState === 'visible' && window.location.pathname === `/v03/${id}`
}

export function alertForTrades(user: string, trades: TradeSummary[]): void {
  const key = `${KEY}:${user}`
  const before = loadJson<SeenMap>(key, {})
  const { alerts, seen } = alertsFor(before, trades, Math.floor(Date.now() / 1000))
  if (JSON.stringify(before) !== JSON.stringify(seen)) saveJson(key, seen)
  if (!offerAlertsReady()) return
  for (const alert of alerts) {
    if (!isOnScreen(alert.id)) void showTradeNotification(alert.title, alert.body, `v03-${alert.id}`, `/v03/${alert.id}`).catch(() => {})
  }
}
