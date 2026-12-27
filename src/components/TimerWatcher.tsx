import { useEffect, useRef } from 'react'
import { flakeSweep } from '../sandbox/engine'
import { useAppState } from '../state/AppState'
import {
  alertCopy,
  hasFiredAlert,
  markFiredAlert,
  notificationPermission,
  showTimerNotification,
  stepAlertCopy,
  timerAlertsEnabled,
} from '../lib/notifications'
import { boardingExpired, dueAlertThresholds, liveNow, lockedWindowSec, offerExpired, readTradeTimer } from '../lib/timers'
import { dueStepAlert, readTradeSchedule } from '../lib/tradeSchedule'
import { diagLog } from '../lib/diagLog'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { liveFundingCommitted } from '../ark/liveEscrow'
import { arkadeNetwork } from '../ark/config'
import { executeLiveTimeoutForfeit, liveSettlementRequired } from '../protocol/liveSettlement'
import { publishSettlementWrap } from '../nostr/tradeSync'

const FORFEIT_RETRY_MS = 30_000

export function TimerWatcher() {
  const { trades, upsertTrade, session, customRelays } = useAppState()
  const tradesRef = useRef(trades)

  useEffect(() => {
    tradesRef.current = trades
  }, [trades])

  useEffect(() => {
    let cancelled = false
    let ticking = false
    const forfeitRetryAt = new Map<string, number>()

    async function tick() {
      // A tick can wait on the operator for longer than the interval. Never submit the same forfeit twice.
      if (ticking) return
      ticking = true
      try {
        await checkTrades()
      } finally {
        ticking = false
      }
    }

    async function checkTrades() {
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
          if (!stored.demo && !trade.sandbox && liveFundingCommitted(stored)) {
            if (stored.trade.settleArkTxid || !session) continue
            if (!liveSettlementRequired(stored)) continue
            if (Date.now() < (forfeitRetryAt.get(stored.id) ?? 0)) continue
            try {
              const role = roleForStoredTrade(stored, session)
              const finished = await executeLiveTimeoutForfeit({
                stored,
                session,
                role,
                network: arkadeNetwork(),
                now: liveNow(trade),
              })
              upsertTrade(finished.stored)
              await publishSettlementWrap(session, finished.stored, finished.complete, customRelays)
            } catch (error) {
              forfeitRetryAt.set(stored.id, Date.now() + FORFEIT_RETRY_MS)
              diagLog(
                'arkade',
                'forfeit',
                { tradeId: stored.id, error: error instanceof Error ? error.message : 'forfeit propose failed' },
                'error',
              )
            }
            continue
          }
          if (!stored.demo && !trade.sandbox) {
            // Live escrow stays open until submitTimeoutForfeit returns an operator Ark txid.
            continue
          }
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
        const url = `${window.location.origin}/trades/${stored.id}`
        const schedule = readTradeSchedule(trade)
        const stepAlert = schedule ? dueStepAlert(schedule, roleForStoredTrade(stored, session)) : null
        if (schedule && stepAlert && !hasFiredAlert(stored.id, stepAlert, schedule.dueAt)) {
          const copy = stepAlertCopy(stepAlert, schedule.title, trade.listing.title)
          markFiredAlert(stored.id, stepAlert, schedule.dueAt)
          await showTimerNotification(copy.title, copy.body, `${stored.id}:${stepAlert}`, url)
        }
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
            url,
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
  }, [upsertTrade, session, customRelays])

  return null
}
