import { useCallback, useEffect, useRef, useState } from 'react'
import { RestIndexerProvider } from '@arkade-os/sdk'
import { Link, useParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { withTradeWriteLock } from '../protocol/tradeWriteLock'
import { runLiveEscrowExclusively } from '../ark/liveEscrowRun'
import { ProtocolSyncLog } from '../components/ProtocolSyncLog'
import { deliveryLabel, latestTradeDelivery } from '../protocol/tradeOutbox'
import { relayConnectionSnapshot } from '../lib/protocolSyncLog'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { agreedTradeTimeoutAt, applyLocalAction, offerBodyFor } from '../protocol/tradeRuntime'
import { sellerTopUpError } from '../protocol/payoutAdjust'
import { TradeStepper } from '../components/TradeStepper'
import { TradeChat } from '../components/TradeChat'
import { TradeLedgerStrip } from '../components/TradeLedgerStrip'
import { TradeTimeline } from '../components/TradeTimeline'
import { randomId } from '../nostr/keys'
import { TradeTimerCard } from '../components/TradeTimerCard'
import { TradeHeader } from '../components/TradeHeader'
import { GavinCoach } from '../components/GavinCoach'
import { isGavinTrade } from '../lib/gavin'
import type { OfferDraft } from '../components/OfferBuilder'
import { applyOfferTerms } from '../protocol/offerTerms'
import {
  LIVE_LISTING_DEMO_OFFER_MESSAGE,
  LIVE_OFFER_ACCOUNT_MESSAGE,
  isLiveListing,
  liveOfferAccountReady,
} from '../lib/liveOfferGate'
import { listingSharePath } from '../lib/lightning'
import { LowTimerBanner } from '../components/LowTimerBanner'
import { liveNow, readTradeTimer } from '../lib/timers'
import { readTradeSchedule } from '../lib/tradeSchedule'
import { isTradeFinished, roleLabel, tradeHasLockedSats } from '../lib/tradeGuide'
import {
  desiredListingStatusForTrade,
  isBondedTradeStage,
  isCompletedSaleStage,
} from '../lib/markListingSold'
import { listingPublishedStatus } from '../protocol/listing'
import { sessionUsesLocalKey } from '../nostr/auth'
import { SellerReputation } from '../components/SellerReputation'
import { TradeReceiptPrompt } from '../components/TradeReceiptPrompt'
import { useSellerReputation } from '../hooks/useSellerReputation'
import { currentUserStep } from '../lib/tradeGuide'
import { scrollWindowToTop, tradeProgressKey } from '../lib/tradeScroll'
import { computeTermsHash, termsFromListing } from '../protocol/tradeEnvelope'
import { confirmedSettlementTxid } from '../lib/tradeReceiptPublish'
import { activeRelays } from '../nostr/relayList'
import { ARRIVED_KIND, trimCancelNote } from '../protocol/tradeReducer'
import { useNow } from '../hooks/useNow'
import { useEscrowCheck } from '../hooks/useEscrowCheck'
import { EscrowCheckBanner, ESCROW_UNCONFIRMED_MESSAGE } from '../components/EscrowCheckBanner'
import { escrowNeedsCheck } from '../ark/verifyLive'
import { assertSafeDeadline, assertSafeLiveTerms, assertSettleableSplit } from '../ark/liveTerms'
import { applyPracticeAction, nextPracticeAction } from '../sandbox/practiceScript'
import { practiceScenarioFor } from '../sandbox/samples'
import { isBtcListing, listingPaymentRail, paymentRailLabel } from '../lib/btcOffers'
import type { HandoffMode, ListingStatus, OfferMethod, Role, StoredTrade } from '../types'
import { ARKADE_NETWORK, operatorUrlFor } from '../protocol/constants'
import { readLiveOperator } from '../ark/madVtxo'
import {
  collectLiveFundingShare,
  buildLiveEscrowContext,
  buildLiveFundingTx,
  signLiveFundingShare,
  mergeLiveFundingSignatures,
  signedFromShare,
  liveFundingFinalizeBody,
  recoverLiveFundingFromIndexer,
} from '../ark/liveTrade'
import {
  assertLiveForfeitDestination,
  fundingShareBody,
  currentFundingAttemptId,
  fundingAttemptIdOf,
  latestFundingShare,
  liveFundingCommitted,
  liveTradeUsesRealEscrow,
  nextFundingAttemptId,
} from '../ark/liveEscrow'
import { assertFundingCoinsOutliveDeadline } from '../ark/coinLife'
import { submitFundingTx } from '../ark/funding'
import { arkadeNetwork } from '../ark/config'
import {
  beginLiveSettlement,
  executeLiveTimeoutForfeit,
  liveSettlementRequired,
  type SettlementAction,
} from '../protocol/liveSettlement'
import { publishSettlementWrap } from '../nostr/tradeSync'
import { LightningFundingPanel } from '../components/LightningFundingPanel'
import { WithdrawNowPrompt } from '../components/WithdrawNowPrompt'
import { withdrawableWalletSats, WITHDRAW_NOW_BODY } from '../lib/withdrawNow'
import { myLockAmount } from '../lib/tradeLedger'
import { canLockWithBalance } from '../ark/partialFill'
import { ForfeitBeneficiary } from '../components/ForfeitBeneficiary'
import { useActionFeedback } from '../state/ActionFeedback'

function sellerActionForStatus(status: ListingStatus): { button: string; waiting: string; done: string } | null {
  if (status === 'pending') {
    return {
      button: 'Hide listing on relays',
      waiting: 'Waiting for your signer…',
      done: 'This listing is hidden while the trade is in escrow.',
    }
  }
  if (status === 'sold') {
    return {
      button: 'Mark listing sold on relays',
      waiting: 'Waiting for your signer…',
      done: 'This listing is marked sold and is off the market.',
    }
  }
  if (status === 'active') {
    return {
      button: 'Relist on relays',
      waiting: 'Waiting for your signer…',
      done: 'This listing is active on the market again.',
    }
  }
  return null
}

function TradeRelayStatus({
  tradeId,
  customRelays,
  epoch,
  onRetry,
  onReconnect,
}: {
  tradeId: string
  customRelays: string[]
  epoch: number
  onRetry: () => void
  onReconnect: () => void
}) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 2000)
    return () => window.clearInterval(timer)
  }, [])
  const relays = relayConnectionSnapshot(customRelays)
  const connected = relays.filter((relay) => relay.connected).length
  const delivery = latestTradeDelivery(tradeId)
  void epoch
  void tick
  return (
    <div className="relay-status" data-relay-status="true">
      <span>
        Relays: {connected} of {relays.length} connected
      </span>
      <button type="button" className="quiet-link tap" onClick={onReconnect}>
        Reconnect
      </button>
      {delivery ? <span data-delivery-state="true">{deliveryLabel(delivery)}</span> : null}
      {delivery?.status === 'failed' ? (
        <button type="button" className="quiet-link tap" onClick={onRetry}>
          Retry
        </button>
      ) : null}
      <ul className="relay-status-list">
        {relays.map((relay) => (
          <li key={relay.url}>
            {relay.url.replace(/^wss:\/\//, '')}: {relay.connected ? 'connected' : relay.lastError || 'disconnected'}
          </li>
        ))}
      </ul>
    </div>
  )
}

const FUNDING_RECOVERY_RETRY_MS = [750, 1500, 3000]

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function TradePage() {
  const { id = '' } = useParams()
  const { trades, listings, upsertTrade, getStoredTrade, setTrade, session, markTradesRead, tradeSyncStatus, setListingStatus, customRelays, arkWallet, arkStatus, sandbox, refreshArkWallet, displayName, outboxEpoch, retryTradeDelivery, reconnectRelays } =
    useAppState()
  const [offerPreviewMethod, setOfferPreviewMethod] = useState<OfferMethod | null>(null)
  const onOfferDraftChange = useCallback((draft: { method: OfferMethod | null }) => {
    setOfferPreviewMethod(draft.method)
  }, [])
  const [lockReady, setLockReady] = useState(true)
  const [payingToLock, setPayingToLock] = useState(false)
  const { notify } = useActionFeedback()
  const stored = trades.find((item) => item.id === id)
  const resolvedRole = stored ? roleForStoredTrade(stored, session) : 'buyer'
  const [demoRole, setDemoRole] = useState<Role>(stored?.userRole ?? 'buyer')
  const role = stored?.demo ? demoRole : resolvedRole
  const [error, setErrorState] = useState('')
  const fundingCommitted = stored ? liveFundingCommitted(stored) : false
  const wasFundingCommitted = useRef(fundingCommitted)
  useEffect(() => {
    // A funding error raised while the lock was still in progress is stale once the escrow is committed.
    if (fundingCommitted && !wasFundingCommitted.current) setError('')
    wasFundingCommitted.current = fundingCommitted
  }, [fundingCommitted])
  useEffect(() => {
    if (!stored || stored.demo || sandbox) return
    if (fundingCommitted || isTradeFinished(stored.trade)) void refreshArkWallet()
  }, [fundingCommitted, stored?.demo, stored?.trade.stage, stored?.trade.settleArkTxid, sandbox, refreshArkWallet])
  // Whether the trade was already finished when the current error was raised. Errors raised
  // before a trade ends (e.g. funding failures) are stale once it ends and must not linger.
  const [errorRaisedAfterEnd, setErrorRaisedAfterEnd] = useState(false)
  function setError(message: string) {
    const latest = getStoredTrade(id)
    setErrorRaisedAfterEnd(Boolean(message) && Boolean(latest && isTradeFinished(latest.trade)))
    setErrorState(message)
  }
  const [busy, setBusy] = useState(false)
  const [statusBusy, setStatusBusy] = useState(false)
  const [statusError, setStatusError] = useState('')
  const now = useNow()
  const escrowUnconfirmed = useEscrowCheck(stored, getStoredTrade, upsertTrade)
  const tradeStep = stored ? currentUserStep(stored.trade) : 1
  const progressKey = stored ? tradeProgressKey(stored.trade) : ''
  const progressRef = useRef<{ tradeId: string; key: string } | null>(null)
  useEffect(() => {
    if (!stored || !progressKey) return
    const previous = progressRef.current
    const navigated = !previous || previous.tradeId !== stored.id
    const progressed = Boolean(previous && previous.tradeId === stored.id && previous.key !== progressKey)
    progressRef.current = { tradeId: stored.id, key: progressKey }
    if (navigated || progressed) scrollWindowToTop()
  }, [stored?.id, progressKey])
  const reputationAttached = Boolean(
    stored && stored.trade.listing.reputationAttached !== false && !stored.trade.listing.sample && !stored.demo,
  )
  const { reputation, loading: reputationLoading } = useSellerReputation(
    stored?.trade.listing.pubkey,
    customRelays,
    Boolean(reputationAttached && stored && (tradeStep === 1 || tradeStep === 2) && !isTradeFinished(stored.trade)),
  )

  useEffect(() => {
    if (!stored) return
    setTrade(stored.trade)
    markTradesRead(stored.id)
  }, [stored, setTrade, markTradesRead])

  useEffect(() => {
    const next = trades.find((item) => item.id === id)
    if (next?.demo) setDemoRole(next.userRole)
  }, [id])

  useEffect(() => {
    if (!stored?.demo) return
    const scenario = practiceScenarioFor(stored.trade.listing)
    if (!scenario) return
    const timer = window.setTimeout(() => {
      const latest = trades.find((item) => item.id === id)
      if (!latest?.demo) return
      if (
        latest.trade.timeoutAt &&
        liveNow(latest.trade) >= latest.trade.timeoutAt &&
        (latest.trade.stage === 'locked' || latest.trade.stage === 'handoff' || latest.trade.stage === 'rolled')
      ) {
        upsertTrade(applyPracticeAction(latest, { kind: 'timeout' }))
        return
      }
      const action = nextPracticeAction(latest, latest.userRole)
      if (!action) return
      try {
        upsertTrade(applyPracticeAction(latest, action))
      } catch {
        // Scripted steps can race a manual action; the next tick retries.
      }
    }, 450)
    return () => window.clearTimeout(timer)
  }, [id, stored, trades, upsertTrade])

  async function continueLiveEscrow(snapshot: StoredTrade): Promise<StoredTrade> {
    const current = getStoredTrade(snapshot.id) ?? snapshot
    if (current.demo || current.trade.sandbox || !session?.arkSecretHex) return current
    if (!liveTradeUsesRealEscrow(current) || liveFundingCommitted(current)) return current
    const buyerShare = latestFundingShare(current, 'buyer')
    const sellerShare = latestFundingShare(current, 'seller')
    if (!buyerShare?.coins.length || !sellerShare?.coins.length) return current
    if (fundingAttemptIdOf(buyerShare) !== fundingAttemptIdOf(sellerShare)) {
      const attempt = currentFundingAttemptId(current)
      const mine = latestFundingShare(current, role)
      const attemptDeadline = agreedTradeTimeoutAt(current)
      if (mine && fundingAttemptIdOf(mine) < attempt && arkWallet && session.arkPubkey && attemptDeadline) {
        const amount = role === 'buyer' ? current.trade.payoff.buyerLock : current.trade.payoff.sellerBond
        const share = await collectLiveFundingShare({
          wallet: arkWallet,
          role,
          amountSats: amount,
          pubkey: session.arkPubkey,
          fundingAttemptId: attempt,
          timeoutAt: attemptDeadline,
        })
        return writeLocal(current, 'trade.fund_psbt', fundingShareBody(share))
      }
      return current
    }
    const timeoutAt = agreedTradeTimeoutAt(current)
    if (!timeoutAt) return current
    const operator = await readLiveOperator(ARKADE_NETWORK)
    const context = await buildLiveEscrowContext({
      stored: current,
      timeoutAt,
      network: ARKADE_NETWORK,
      operator,
    })
    const recoveredTxid = await recoverLiveFundingFromIndexer({ context })
    if (recoveredTxid) {
      return writeLocal(current, 'trade.fund_finalize', liveFundingFinalizeBody({ context, fundingTxid: recoveredTxid }))
    }
    // Signing is automatic from here, so check the terms again before this device commits sats.
    assertSafeLiveTerms(current.trade.listing)
    assertSafeDeadline(timeoutAt)
    await assertFundingCoinsOutliveDeadline({
      buyerCoins: context.buyer.coins,
      sellerCoins: context.seller.coins,
      timeoutAt,
      indexer: new RestIndexerProvider(operatorUrlFor(ARKADE_NETWORK)),
    })
    const built = buildLiveFundingTx(context)
    let next = current
    const mine = latestFundingShare(next, role)
    if (mine && !mine.signedArkTxPsbt) {
      const signed = await signLiveFundingShare({
        built,
        role,
        secretHex: session.arkSecretHex,
        sellerInputCount: context.seller.coins.length,
        buyerInputCount: context.buyer.coins.length,
      })
      next = await writeLocal(next, 'trade.fund_psbt', {
        ...fundingShareBody({
          ...mine,
          signedArkTxPsbt: signed.arkTxPsbt,
          signedCheckpointPsbts: signed.checkpointPsbts,
        }),
      })
    }
    const buyerSigned = latestFundingShare(next, 'buyer')
    const sellerSigned = latestFundingShare(next, 'seller')
    if (buyerSigned?.signedArkTxPsbt && sellerSigned?.signedArkTxPsbt && !liveFundingCommitted(next)) {
      const merged = mergeLiveFundingSignatures({
        built,
        buyer: signedFromShare(buyerSigned)!,
        seller: signedFromShare(sellerSigned)!,
      })
      try {
        const fundingTxid = await submitFundingTx({ signed: merged, operatorUrl: operatorUrlFor(ARKADE_NETWORK) })
        next = await writeLocal(next, 'trade.fund_finalize', liveFundingFinalizeBody({ context, fundingTxid }))
      } catch (error) {
        // The other device submits the same funding transaction. When it wins the race, this
        // submit fails (inputs already spent) while the escrow is being indexed. Look again for
        // a short while, and stop if the lock was recorded meanwhile, before treating it as a failure.
        let recoveredTxid = await recoverLiveFundingFromIndexer({ context })
        for (const wait of FUNDING_RECOVERY_RETRY_MS) {
          if (recoveredTxid) break
          const latest = getStoredTrade(current.id)
          if (latest && liveFundingCommitted(latest)) return latest
          await delay(wait)
          recoveredTxid = await recoverLiveFundingFromIndexer({ context })
        }
        const latestAfterSubmit = getStoredTrade(current.id)
        if (latestAfterSubmit && liveFundingCommitted(latestAfterSubmit)) return latestAfterSubmit
        if (recoveredTxid) {
          return writeLocal(next, 'trade.fund_finalize', liveFundingFinalizeBody({ context, fundingTxid: recoveredTxid }))
        }
        if (!arkWallet || !session.arkPubkey) throw error
        const amount = role === 'buyer' ? next.trade.payoff.buyerLock : next.trade.payoff.sellerBond
        const share = await collectLiveFundingShare({
          wallet: arkWallet,
          role,
          amountSats: amount,
          pubkey: session.arkPubkey,
          operator,
          fundingAttemptId: nextFundingAttemptId(next),
          timeoutAt,
        })
        next = await writeLocal(next, 'trade.fund_psbt', fundingShareBody(share))
        setError(error instanceof Error ? error.message : 'Funding was rejected. Retrying with fresh wallet outputs.')
      }
    }
    return next
  }

  useEffect(() => {
    if (!stored || stored.demo || liveFundingCommitted(stored) || !liveTradeUsesRealEscrow(stored)) return
    const tradeId = stored.id
    void runLiveEscrowExclusively(
      tradeId,
      () => continueLiveEscrow(getStoredTrade(tradeId) ?? stored),
      () => getStoredTrade(tradeId) ?? stored,
    )
      .then((next) => {
        if (next !== stored) upsertTrade(next)
        if (liveFundingCommitted(next)) void refreshArkWallet()
      })
      .catch((err: unknown) => {
        // Another pass (or the other device) may have finished the lock meanwhile.
        const latest = getStoredTrade(tradeId)
        if (latest && liveFundingCommitted(latest)) return
        setError(err instanceof Error ? err.message : 'Could not continue escrow funding.')
      })
    // continueLiveEscrow closes over the current trade snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored?.id, stored?.events?.length, stored?.trade.stage])

  const mustLock = Boolean(
    stored &&
      !stored.demo &&
      !sandbox &&
      currentUserStep(stored.trade) === 2 &&
      !isTradeFinished(stored.trade) &&
      !(role === 'buyer' ? stored.trade.buyerBoarded : stored.trade.sellerBoarded),
  )
  const walletCoversLock = Boolean(
    stored && canLockWithBalance({ lockSats: myLockAmount(stored.trade, role), balanceSats: arkStatus?.balanceSats ?? 0 }),
  )
  useEffect(() => {
    if (!payingToLock) return
    // The user confirmed this exact lock before paying. Any request or exit that opened since then cancels it.
    if (!mustLock || stored?.trade.cancelRequest || stored?.trade.splitRequest) {
      setPayingToLock(false)
      return
    }
    if (!walletCoversLock || busy) return
    setPayingToLock(false)
    void lockDeposit()
    // lockDeposit closes over the current trade, like the funding effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payingToLock, mustLock, walletCoversLock, busy, stored?.trade.cancelRequest, stored?.trade.splitRequest])

  const tradeFinished = Boolean(stored && isTradeFinished(stored.trade))
  useEffect(() => {
    if (tradeFinished && !errorRaisedAfterEnd) setErrorState('')
  }, [tradeFinished, errorRaisedAfterEnd, stored?.id])

  if (!stored) {
    return (
      <section className="stack">
        <h1>Trade not found</h1>
        <Link className="primary tap" to="/trades">
          Back to Your Trades
        </Link>
      </section>
    )
  }

  const trade = stored.trade
  const finished = isTradeFinished(trade)
  const timer = readTradeTimer(trade, now)
  const schedule = readTradeSchedule(trade, now)
  const currentListing =
    listings.find(
      (item) => item.id === trade.listing.id || (item.d === trade.listing.d && item.pubkey === trade.listing.pubkey),
    ) ?? trade.listing
  const sellerLiveTrade =
    !stored.demo && Boolean(session?.pubkey && currentListing.pubkey === session.pubkey)
  const desiredStatus = sellerLiveTrade ? desiredListingStatusForTrade(stored, currentListing) : null
  const publishedDesired = desiredStatus ? listingPublishedStatus(currentListing, desiredStatus) : false
  const actionCopy = desiredStatus ? sellerActionForStatus(desiredStatus) : null
  const needsRelayStatusPublish =
    Boolean(desiredStatus && actionCopy && session && !sessionUsesLocalKey(session) && !publishedDesired)
  const showStatusConfirmation = Boolean(
    sellerLiveTrade &&
      actionCopy &&
      publishedDesired &&
      (isBondedTradeStage(trade.stage) || isCompletedSaleStage(trade.stage) || trade.stage === 'canceled'),
  )

  async function commit(next: StoredTrade) {
    upsertTrade(next)
  }

  async function writeLocal(
    current: StoredTrade,
    type: Parameters<typeof applyLocalAction>[3],
    body: Record<string, unknown> = {},
  ): Promise<StoredTrade> {
    return withTradeWriteLock(current.id, () => {
      const latest = getStoredTrade(current.id) ?? current
      const result = applyLocalAction(latest, session, role, type, body)
      if (!result.applied) throw new Error(result.reason || 'That step was not accepted.')
      upsertTrade(result.stored)
      return result.stored
    })
  }

  async function act(type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) {
    setBusy(true)
    setError('')
    try {
      const current = getStoredTrade(stored!.id) ?? stored!
      let payload = body
      if (
        (type === 'trade.fulfill' || type === 'trade.delivery_info' || type === 'trade.release') &&
        escrowNeedsCheck(current)
      ) {
        throw new Error(ESCROW_UNCONFIRMED_MESSAGE)
      }
      if (type === 'trade.split_propose') {
        const sellerSats = Number(body.sellerSats)
        if (body.amendRelease !== true) {
          const topUpError = sellerTopUpError(current.trade, sellerSats)
          if (topUpError) throw new Error(topUpError)
        }
        if (liveSettlementRequired(current)) {
          assertSettleableSplit(current.trade.listing, Number(body.buyerSats))
        }
      }
      if (!current.demo && type === 'trade.fund_psbt') {
        if (!arkWallet || !session?.arkPubkey) throw new Error('Open the live Arkade wallet before locking deposits.')
        assertLiveForfeitDestination(current.trade.listing)
        assertSafeLiveTerms(current.trade.listing)
        const timeoutAt = agreedTradeTimeoutAt(current)
        assertSafeDeadline(timeoutAt)
        if (!timeoutAt) throw new Error('This trade has no agreed deadline yet.')
        const amount = role === 'buyer' ? current.trade.payoff.buyerLock : current.trade.payoff.sellerBond
        const share = await collectLiveFundingShare({
          wallet: arkWallet,
          role,
          amountSats: amount,
          pubkey: session.arkPubkey,
          fundingAttemptId: currentFundingAttemptId(current),
          timeoutAt,
        })
        payload = fundingShareBody(share)
      }
      if (
        !current.demo &&
        liveSettlementRequired(current) &&
        (type === 'trade.release' || type === 'trade.cancel_approve' || type === 'trade.split_accept')
      ) {
        if (!(type === 'trade.split_accept' && current.trade.splitRequest?.amendRelease)) {
          const action: SettlementAction =
            type === 'trade.release'
              ? current.trade.agreedReleaseSplit
                ? 'partial'
                : 'close'
              : type === 'trade.cancel_approve'
                ? 'cancel'
                : 'partial'
          await settleLive(action)
          return
        }
      }
      let next = await writeLocal(current, type, payload)
      if (next.demo || next.trade.sandbox || !liveTradeUsesRealEscrow(next)) {
        if (
          (next.trade.buyerBoarded && next.trade.sellerBoarded && next.trade.stage === 'boarded') ||
          next.trade.stage === 'boarded'
        ) {
          const timeoutAt = agreedTradeTimeoutAt(next)
          if (timeoutAt) next = await writeLocal(next, 'trade.fund_finalize', { timeoutAt })
        }
      } else {
        const beforeEscrow = next
        next = await runLiveEscrowExclusively(
          beforeEscrow.id,
          () => continueLiveEscrow(getStoredTrade(beforeEscrow.id) ?? beforeEscrow),
          () => getStoredTrade(beforeEscrow.id) ?? beforeEscrow,
        )
        await commit(next)
        if (liveFundingCommitted(next) || isTradeFinished(next.trade)) await refreshArkWallet()
      }
      if (type !== 'trade.chat') notify('Updated ✓')
    } catch (err) {
      const message = err instanceof Error ? err.message : 'That step failed. Try again.'
      setError(message)
      notify(message, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function sendOffer(draft: OfferDraft) {
    try {
      if (stored!.demo && isLiveListing(stored!.trade.listing)) {
        throw new Error(LIVE_LISTING_DEMO_OFFER_MESSAGE)
      }
      if (!stored!.demo && !liveOfferAccountReady(session)) {
        throw new Error(LIVE_OFFER_ACCOUNT_MESSAGE)
      }
      if (!stored!.demo) assertSafeLiveTerms(applyOfferTerms(stored!.trade.listing, draft.terms))
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Check the offer and try again.'
      setError(message)
      notify(message, 'error')
      return
    }
    await act('trade.offer', offerBodyFor(stored!, session, { ...draft, buyerDisplayName: displayName || stored!.trade.buyerDisplayName }))
    if (draft.message) await act('trade.chat', { text: draft.message, msgId: randomId('msg') })
  }

  async function lockDeposit() {
    const { payoff } = stored!.trade
    await act('trade.fund_psbt', { role, sats: role === 'buyer' ? payoff.buyerLock : payoff.sellerBond })
  }

  async function settleLive(action: SettlementAction) {
    if (!stored) return
    setBusy(true)
    setError('')
    try {
      if (!liveSettlementRequired(stored)) {
        if (action === 'close') await act('trade.release')
        else if (action === 'partial') await act('trade.split_accept')
        else if (action === 'cancel') await act('trade.cancel_approve')
        return
      }
      if (!session) throw new Error('Unlock this device before settling the escrow.')
      const current = getStoredTrade(stored.id) ?? stored
      if (action !== 'forfeit' && escrowNeedsCheck(current)) {
        throw new Error(ESCROW_UNCONFIRMED_MESSAGE)
      }
      if (action === 'partial' && current.trade.splitRequest && !current.trade.splitRequest.amendRelease) {
        const topUpError = sellerTopUpError(current.trade, current.trade.splitRequest.sellerSats)
        if (topUpError) throw new Error(topUpError)
      }
      if (action === 'partial' && !current.trade.splitRequest && current.trade.agreedReleaseSplit) {
        const topUpError = sellerTopUpError(current.trade, current.trade.agreedReleaseSplit.sellerSats)
        if (topUpError) throw new Error(topUpError)
      }
      if (action === 'forfeit') {
        const finished = await executeLiveTimeoutForfeit({
          stored,
          session,
          role,
          network: arkadeNetwork(),
          now: liveNow(stored.trade),
        })
        await commit(finished.stored)
        await refreshArkWallet()
        await publishSettlementWrap(session, finished.stored, finished.complete, customRelays)
        return
      }
      const started = await beginLiveSettlement({
        stored: current,
        session,
        role,
        action,
        network: arkadeNetwork(),
      })
      await commit(started.stored)
      await refreshArkWallet()
      await publishSettlementWrap(session, started.stored, started.proposal, customRelays)
      notify('Updated ✓')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settlement failed. The escrow is still locked.')
    } finally {
      setBusy(false)
    }
  }

  const canWithdrawSettled = withdrawableWalletSats({ balanceSats: arkStatus?.balanceSats, trades, session }) > 0
  const completeCopy =
    trade.stage === 'closed'
      ? canWithdrawSettled
        ? `This trade is settled. Withdraw now to your Lightning Address. ${WITHDRAW_NOW_BODY}`
        : 'This trade is settled.'
      : trade.stage === 'partial'
        ? canWithdrawSettled
          ? `This trade finished with a split both sides accepted. Withdraw now to your Lightning Address. ${WITHDRAW_NOW_BODY}`
          : 'This trade finished with a split both sides accepted.'
        : null
  const receiptTermsHash =
    trade.termsHash || computeTermsHash(termsFromListing(trade.listing, trade.timeoutAt ?? 0))
  const receiptCounterparty = role === 'buyer' ? trade.listing.pubkey : stored.actors.buyerPubkey
  const showReceiptPrompt =
    !stored.demo &&
    !stored.trade.sandbox &&
    !sandbox &&
    trade.listing.reputationAttached !== false &&
    !trade.listing.sample &&
    (trade.stage === 'closed' || trade.stage === 'partial') &&
    Boolean(receiptCounterparty && receiptTermsHash && confirmedSettlementTxid(stored))

  return (
    <section className="trade-screen">

      {needsRelayStatusPublish && desiredStatus && actionCopy ? (
        <div className="panel sold-actions listing-status-banner" data-listing-status-banner="true">
          <p className="kicker">Listing status</p>
          <h2>
            {desiredStatus === 'sold'
              ? 'Mark this listing sold'
              : desiredStatus === 'pending'
                ? 'Hide this listing while the trade is open'
                : 'Relist this item'}
          </h2>
          <p className="muted">
            {desiredStatus === 'active'
              ? 'This listing is available on this phone again. Publish the active status so it returns to the market on relays.'
              : 'This listing is hidden on this phone. Publish the new status so it comes down on relays.'}
          </p>
          <button
            type="button"
            className="primary tap"
            disabled={statusBusy}
            onClick={() => {
              setStatusBusy(true)
              setStatusError('')
              void setListingStatus(currentListing, desiredStatus)
                .catch((err) => {
                  setStatusError(err instanceof Error ? err.message : 'Could not update this listing.')
                })
                .finally(() => setStatusBusy(false))
            }}
          >
            {statusBusy ? actionCopy.waiting : actionCopy.button}
          </button>
          {statusError ? <p className="error">{statusError}</p> : null}
        </div>
      ) : null}
      {showStatusConfirmation && actionCopy ? <p className="sold-note">{actionCopy.done}</p> : null}

      {stored.demo && isLiveListing(stored.trade.listing) ? (
        <p className="error" role="alert">
          {LIVE_LISTING_DEMO_OFFER_MESSAGE}{' '}
          <Link to={listingSharePath(stored.trade.listing)}>Open the live listing</Link>
        </p>
      ) : null}

      {stored.demo && isGavinTrade(trade) ? <GavinCoach trade={trade} role={role} /> : null}

      {stored.demo && !isGavinTrade(trade) ? (
        <div className="role-switch demo-roles" role="group" aria-label="Viewing as">
          <span className="muted">Viewing as</span>
          {(['buyer', 'seller'] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={role === item ? 'chip on tap' : 'chip tap'}
              aria-pressed={role === item}
              onClick={() => setDemoRole(item)}
            >
              {roleLabel(item)}
            </button>
          ))}
        </div>
      ) : null}

      <TradeHeader trade={trade} previewOfferMethod={trade.stage === 'idle' ? offerPreviewMethod : null} />
      {!stored.demo && !sandbox ? (
        <TradeRelayStatus
          tradeId={stored.id}
          customRelays={customRelays}
          epoch={outboxEpoch}
          onRetry={() => void retryTradeDelivery(stored.id)}
          onReconnect={() => reconnectRelays()}
        />
      ) : null}
      {timer && !finished && (!schedule || timer.runningLow) ? (
        <p className={`timer-pill ${timer.urgency}`} role="timer" aria-live="polite">
          {timer.label}
        </p>
      ) : null}

      {timer && !finished ? <LowTimerBanner timer={timer} busy={busy} /> : null}

      {mustLock ? (
        <LightningFundingPanel
          lockSats={myLockAmount(trade, role)}
          autoPay={payingToLock}
          onReadyChange={setLockReady}
          onStopAutoPay={() => setPayingToLock(false)}
        />
      ) : null}

      {error && (!finished || errorRaisedAfterEnd) ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {escrowUnconfirmed ? <EscrowCheckBanner check={stored.escrowCheck} /> : null}
      {stored.termsFromPeer && trade.stage === 'offered' && role === 'seller' ? (
        <p className="error" role="alert">
          This device has not seen the listing in this offer. The buyer supplied the title, price, and forfeit address.
          Compare them with your own listing before you accept.
        </p>
      ) : null}

      <TradeStepper
        trade={trade}
        role={role}
        busy={busy}
        demo={stored.demo}
        offerBlocked={(stored.demo && isLiveListing(stored.trade.listing)) || (!stored.demo && !liveOfferAccountReady(session))}
        lockReady={!mustLock || (lockReady && walletCoversLock)}
        payingToLock={payingToLock}
        escrowUnconfirmed={escrowUnconfirmed}
        schedule={schedule}
        finishedCard={
          completeCopy ? (
            <div className="trade-complete" data-trade-complete="true">
              <img src="/tutorial/art-arrival-firepit.webp" alt="" />
              <h2 className="whose-turn">Trade complete</h2>
              <p>{completeCopy}</p>
              {!sandbox && !stored.demo && canWithdrawSettled ? (
                <Link className="primary tap" to="/wallet">
                  Withdraw in Wallet
                </Link>
              ) : null}
            </div>
          ) : undefined
        }
        asking={currentListing === trade.listing ? null : currentListing}
        advisedBond={reputationAttached && !reputationLoading ? reputation.tier.bondRatio : 1}
        onOfferDraftChange={onOfferDraftChange}
        actions={{
          onSendOffer: (draft) => void sendOffer(draft),
          onArrived: () => void act('trade.chat', { text: 'It arrived.', msgId: randomId('msg'), kind: ARRIVED_KIND }),
          onAccept: () =>
            void act('trade.accept', {
              sellerArkPk: session?.arkPubkey || stored.actors.sellerArkPk,
              sellerLud16: session?.lud16 || stored.trade.sellerLud16,
              sellerDisplayName: displayName || stored.trade.sellerDisplayName || '',
            }),
          onDecline: () => void act('trade.decline'),
          onWithdraw: () => void act('trade.withdraw'),
          onLock: () => void lockDeposit(),
          onPayToLock: () => setPayingToLock(true),
          onDeliveryInfo: (mode: HandoffMode, details: string, extra) =>
            void act('trade.delivery_info', { mode, details, ...extra }),
          onHandoff: (mode: HandoffMode, details: string, photos?: string[]) =>
            void act('trade.fulfill', { mode, details, ...(photos ? { photos } : {}) }),
          onRelease: () =>
            void settleLive(
              liveSettlementRequired(stored) && trade.agreedReleaseSplit ? 'partial' : 'close',
            ),
          onProposeSplit: (buyerSats, sellerSats) => void act('trade.split_propose', { buyerSats, sellerSats }),
          onRequestShippingAmend: (extraSats, note) =>
            void act('trade.split_propose', {
              buyerSats: trade.payoff.happy.buyer - extraSats,
              sellerSats: trade.payoff.happy.seller + extraSats,
              amendRelease: true,
              note,
            }),
          onAcceptSplit: () =>
            trade.splitRequest?.amendRelease ? void act('trade.split_accept') : void settleLive('partial'),
          onDeclineSplit: () => void act('trade.split_decline'),
          onCancelRequest: (note = '') => {
            if (!tradeHasLockedSats(trade)) {
              if ((trade.stage === 'idle' || trade.stage === 'offered' || trade.stage === 'accepted') && role === 'buyer') {
                void act('trade.withdraw')
                return
              }
              if ((trade.stage === 'offered' || trade.stage === 'accepted') && role === 'seller') {
                void act('trade.decline')
                return
              }
              void act('trade.cancel_request', { note: '' })
              return
            }
            void act('trade.cancel_request', { note: trimCancelNote(note) })
          },
          onCancelApprove: () => void settleLive('cancel'),
          onCancelDecline: () => void act('trade.cancel_decline'),
        }}
      />

      {trade.stage === 'canceled' && !sandbox && !stored.demo && canWithdrawSettled ? (
        <WithdrawNowPrompt compact actionHref="/wallet" actionLabel="Withdraw in Wallet" />
      ) : null}
      {showReceiptPrompt ? (
        <TradeReceiptPrompt
          session={session}
          stored={stored}
          tradeId={trade.tradeId}
          termsHash={receiptTermsHash}
          counterpartyPubkey={receiptCounterparty}
          relays={activeRelays(customRelays)}
          sandbox={sandbox}
        />
      ) : null}

      <TradeChat
        trade={trade}
        role={role}
        busy={busy}
        localDisplayName={displayName}
        onSend={(text) => void act('trade.chat', { text, msgId: randomId('msg') })}
      />

      <details className="panel advanced-box trade-more" data-disclosure="trade-details">
        <summary>Money, safety and history</summary>
        <TradeLedgerStrip trade={trade} role={role} withdrawSettled={finished ? canWithdrawSettled : undefined} />
        <TradeTimeline trade={trade} />
        {stored.demo ? null : <p className="muted">You are the {role}.</p>}
        {isBtcListing(trade.listing) ? (
          <p className="muted trade-btc-note">
            Settle the {paymentRailLabel(listingPaymentRail(trade.listing))} payment in chat after both deposits lock.
            Mutual cancel, partial refund, and the countdown timers work the same as a goods trade.
          </p>
        ) : null}
        {(tradeStep === 1 || tradeStep === 2) && !finished ? (
          <SellerReputation
            reputation={reputation}
            listingBondRatio={trade.listing.bondRatio}
            attached={reputationAttached}
            loading={reputationLoading}
            compact
          />
        ) : null}
        {finished ? null : <ForfeitBeneficiary listing={trade.listing} compact />}
        {timer && !finished ? <TradeTimerCard timer={timer} tradeId={stored.id} title={trade.listing.title} compact /> : null}
        {tradeSyncStatus && !stored.demo ? <p className="muted">{tradeSyncStatus}</p> : null}
        <ProtocolSyncLog stored={stored} />
      </details>

    </section>
  )
}
