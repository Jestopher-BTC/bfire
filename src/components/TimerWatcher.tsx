import { useEffect, useRef } from 'react'
import { flakeSweep } from '../sandbox/engine'
import { useAppState } from '../state/AppState'
import {
  alertCopy,
  hasFiredAlert,
  markFiredAlert,
  notificationPermission,
  showTimerNotification,
  timerAlertsEnabled,
} from '../lib/notifications'
import { boardingExpired, dueAlertThresholds, liveNow, lockedWindowSec, offerExpired, readTradeTimer } from '../lib/timers'
import { diagLog } from '../lib/diagLog'

export function TimerWatcher() {
  const { trades, upsertTrade } = useAppState()
  const tradesRef = useRef(trades)

  useEffect(() => {
    tradesRef.current = trades
  }, [trades])

  useEffect(() => {
    let cancelled = false

    async function tick() {
      const current = tradesRef.current
      for (const stored of current) {
        if (cancelled) return
        const trade = stored.trade
        if (offerExpired(trade)) {
          upsertTrade({
            ...stored,
            trade: {
              ...trade,
              stage: 'withdrawn',
              log: [...trade.log, 'The offer expired. No sats moved.'],
            },
          })
          continue
        }

        if (
          trade.timeoutAt &&
          liveNow(trade) >= trade.timeoutAt &&
          (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled')
        ) {
          upsertTrade({
            ...stored,
            trade: {
              ...trade,
              stage: 'forfeit',
              payouts: { donation: trade.listing.forfeit },
              log: [...trade.log, 'Timeout elapsed. Locked sats follow the forfeit beneficiary.'],
            },
          })
          continue
        }

        if (boardingExpired(trade)) {
          const sweepNow = liveNow(trade)
          diagLog(
            'trade',
            'flake-sweep',
            {
              tradeId: stored.id,
              stage: trade.stage,
              buyerBoarded: trade.buyerBoarded,
              sellerBoarded: trade.sellerBoarded,
              flakeDeadline: trade.flakeDeadline,
              liveNow: sweepNow,
            },
            'warn',
          )
          try {
            const swept = await flakeSweep({ ...trade, clock: sweepNow, clockAt: Math.floor(Date.now() / 1000) })
            upsertTrade({ ...stored, trade: swept })
          } catch {
            // Another tick or a just-locked trade can race this sweep.
          }
          continue
        }

        if (!timerAlertsEnabled() || notificationPermission() !== 'granted') continue
        const timer = readTradeTimer(trade)
        if (!timer) continue
        for (const threshold of dueAlertThresholds(timer, lockedWindowSec(trade))) {
          if (hasFiredAlert(stored.id, threshold, timer.deadline)) continue
          const copy = alertCopy(threshold, timer.label, trade.listing.title)
          markFiredAlert(stored.id, threshold, timer.deadline)
          await showTimerNotification(
            copy.title,
            copy.body,
            `${stored.id}:${threshold}`,
            `${window.location.origin}/trades/${stored.id}`,
          )
        }
      }
    }

    void tick()
    const id = window.setInterval(() => {
      void tick()
    }, 1000)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [upsertTrade])

  return null
}
