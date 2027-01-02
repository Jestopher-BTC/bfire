import { useEffect, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools/pure'
import { lockBlocker } from '../../protocol/v03/consent'
import { DELIVERY_ARRIVED_TYPE, type DeliveryView } from '../../protocol/v03/delivery'
import { readV03Listing } from '../../protocol/v03/listing'
import type { Proposal } from '../../protocol/v03/trade'
import type { Role } from '../../protocol/v03/types'
import { bondEscrow1, BOND_ESCROW_1, bondParams, lockedTotal } from '../../ark/bondEscrow1/terms'
import { deadlineWhenWords, extensionHeadroomWords, latestDeadlineSec } from '../../ark/bondEscrow1/deadlineCap'
import { v03BackupSaved } from '../../lib/v03Backup'
import { v03WatcherUrl } from '../../lib/v03Watcher'
import { messageOf } from '../../state/v03/outbox'
import type { Place } from '../../state/v03/record'
import type { TradeSummary } from '../../state/v03/desk'
import { NotifyPrompt } from '../NotifyPrompt'
import { NotifySwitch } from '../NotifySwitch'
import { TradeConfirmModal } from '../TradeConfirmModal'
import { Amount } from './Amount'
import { BitcoinPayoutHook } from './BitcoinPayoutHook'
import { ChangeSheet, type ChangeAction } from './ChangeSheet'
import { chatLines, ChatPanel, hasChat } from './ChatPanel'
import { ConsentCard } from './ConsentCard'
import { DeliveryFacts, HAND_OFF_FORM, HandOffForm, PLACE_FORM, PlaceForm } from './DeliveryPanel'
import { listingDifferences, listingPriceSats, listingTitle, readListingBond, termsView } from './offerTerms'
import { Fact, MoneyRow, Strip, Timeline, TradeProgress, type TimelineItem } from './parts'
import { PayoutRows, ProposalBody, StartAgainFacts } from './ProposalCard'
import { reofferState, sellerAgreedReoffer } from './reofferView'
import { sellerSignedTopUp, topUpApprovalUntil, topUpCoinsListed, topUpOf } from './topUpView'
import { useV03 } from './runtime'
import { SaveCopyCard } from './SaveCopyCard'
import { deliveryOf, handOverOf, incomingProposal, otherRole, sameAllocation, type HandOver, type Stage } from './stage'
import { markTradeSeen } from '../../lib/tradePending'
import { TradeScreenSkeleton } from '../ListingSkeletons'
import { v03TradeActivityAt } from '../../lib/tradesList'
import { Disclosure } from '../Section'
import { TermsCard } from './TermsCard'
import { useConnection, type Connection } from './useConnection'
import { errorWords, faultWords, leftWords, viewerCopy, viewerStateOf, whenWords } from './words'

const DAY = 86_400
/** A restart of the payment network takes some seconds. Say nothing before this. */
const NETWORK_AWAY_SEC = 60
/** A send takes some seconds on a slow connection. */
const UNSENT_SEC = 15
const QUIET_SEC = 2 * DAY

type View = 'trade' | 'chat' | 'change'

export function V03TradeScreen() {
  const { id = '' } = useParams()
  const runtime = useV03()
  const [loaded, setLoaded] = useState<{ id: string; summary: TradeSummary | null } | null>(null)
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))

  useEffect(() => {
    let cancelled = false
    async function load() {
      if (!runtime.desk) return
      const summary = await runtime.desk.get(id).catch(() => undefined)
      if (cancelled) return
      setNow(Math.floor(Date.now() / 1000))
      // A failed read keeps the last good view. A trade must never vanish for a moment.
      if (summary !== undefined) setLoaded({ id, summary })
    }
    void load()
    const timer = window.setInterval(() => void load(), 3_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [id, runtime.desk, runtime.trades])

  const summary = loaded?.id === id ? loaded.summary : runtime.trades.find(({ record }) => record.id === id)
  useEffect(() => {
    if (!summary) return
    markTradeSeen(summary.record.id, v03TradeActivityAt(summary))
  }, [summary])
  if (summary) {
    return (
      <TradeBody
        summary={summary}
        now={now}
        onReload={async () => {
          if (runtime.desk) setLoaded({ id, summary: await runtime.desk.get(id) })
          await runtime.refresh()
        }}
      />
    )
  }
  if (!runtime.desk || summary === undefined) return <TradeScreenSkeleton />
  return (
    <section className="stack">
      <h1>This trade is not on this device</h1>
      <p>If you started it on another device, open BFire there.</p>
      <Link className="primary tap" to="/trades">Back to trades</Link>
    </section>
  )
}

function TradeBody({ summary, now, onReload }: { summary: TradeSummary; now: number; onReload: () => Promise<void> }) {
  const runtime = useV03()
  const connection = useConnection(runtime.relays)
  const [params, setParams] = useSearchParams()
  const [paying, setPaying] = useState(false)
  const [hasItem, setHasItem] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)

  const { record, trade } = summary
  const { desk, refresh, markBackupNeeded } = runtime
  const role = record.role
  const them = otherRole(role)
  const terms = trade.agreement ?? { price: trade.offer.price, params: trade.offer.params }
  const money = termsView(terms)
  const handOver = handOverOf(trade)
  const delivery = deliveryOf(record, trade)
  const { stage: base, status } = viewerCopy(role, viewerStateOf({ record, trade, restoring: runtime.restoring }))
  const open = trade.state === 'locked'
  // A buyer can have the item before the seller marks it as sent.
  const checking = hasItem && role === 'buyer' && (base.key === 'send' || base.key === 'on-its-way' || base.key === 'place')
  const checked = hasItem && role === 'buyer'
  const stage: Stage = checking ? { ...base, key: 'check', step: 4, label: 'Check and pay', turn: 'you', lead: null } : base
  const view: View = params.get('view') === 'chat' && hasChat(trade) ? 'chat' : params.get('view') === 'change' && open ? 'change' : 'trade'
  const offline = connection === 'offline'
  const placeTxid = txidOf(record.place)

  useEffect(() => {
    if (role === 'seller' && trade.state === 'offered' && !record.opened) {
      void desk?.open(record.id).then(() => refresh()).catch(() => {})
    }
  }, [record.id, role, record.opened, trade.state, desk, refresh])

  useEffect(() => {
    if (role !== 'seller' || trade.state !== 'offered' || !desk?.startOwnCoinRefresh) return
    desk.startOwnCoinRefresh()
    const tick = () => {
      setRefreshing(desk.refreshingCoins())
      setRefreshFailed(desk.coinRefreshFailed())
    }
    tick()
    const timer = window.setInterval(tick, 400)
    return () => window.clearInterval(timer)
  }, [role, trade.state, desk])

  useEffect(() => {
    if ((record.place.kind === 'locked' || record.place.kind === 'published') && placeTxid && !v03BackupSaved(placeTxid)) markBackupNeeded()
  }, [record.place.kind, placeTxid, markBackupNeeded])

  function show(next: View) {
    setError('')
    setParams(next === 'trade' ? {} : { view: next }, { replace: next === 'trade' })
    window.scrollTo?.(0, 0)
  }

  async function run(task: () => Promise<unknown>): Promise<boolean> {
    if (!desk) {
      setError('BFire is still opening your wallet. Try again in a moment.')
      return false
    }
    setError('')
    setBusy(true)
    try {
      await task()
      await onReload()
      return true
    } catch (caught) {
      setError(errorWords(caught instanceof Error ? caught.message : 'That step failed'))
      return false
    } finally {
      setBusy(false)
    }
  }

  const live = trade.proposals.filter((item) => !item.rejected)
  const incoming = open ? incomingProposal(role, live, money.release) : undefined
  const mine = open && stage.key !== 'finishing' && stage.key !== 'refunded' ? live.find((item) => item.from === role && !item.approved) : undefined
  const topUp = open ? live.find((item) => topUpOf(item) > 0 && item.approved) : undefined
  const agreedChange = open && live.some((item) => item.approved && item.action.kind === 'amend' && !topUpOf(item))
  const reoffer = reofferState(summary, now)
  const fault = faultWords(record.fault)
  const title = <p className="kicker v03-item">{listingTitle(record.listing)}</p>
  const errorLine = error ? <p className="error" role="alert">{error}</p> : null
  const strip = (
    <StatusStrip
      connection={connection}
      now={now}
      open={open}
      deadline={money.deadline}
      awaySince={record.operatorAway}
      unsentSince={view === 'chat' ? undefined : unsentSince(summary)}
      quietSince={stage.turn === 'them' && (open || trade.state === 'accepted') ? lastHeard(summary) : undefined}
      them={them}
    />
  )
  const toTrade = <button type="button" className="quiet-link tap" onClick={() => show('trade')}>Back to the trade</button>

  if (view === 'chat') {
    return <section className="stack v03-trade" data-v03-trade={record.id}>{title}{strip}<ChatPanel record={record} trade={trade} onSent={onReload} />{toTrade}</section>
  }
  if (view === 'change') {
    return (
      <section className="stack v03-trade" data-v03-trade={record.id}>
        {title}
        {strip}
        <ChangeSheet
          summary={summary}
          sent={Boolean(delivery.handoff)}
          busy={busy}
          offline={offline}
          onAsk={(action: ChangeAction, note) => void run(() => desk!.propose(record.id, action, note || undefined)).then((ok) => { if (ok) show('trade') })}
          onStartAgain={reoffer.pending || reoffer.agreed ? undefined : (price) => void run(() => desk!.askReoffer(record.id, price)).then((ok) => { if (ok) show('trade') })}
        />
        {errorLine}
        {toTrade}
      </section>
    )
  }

  const act = (label: string, task: () => void, primary = true) => (
    <button type="button" className={primary ? 'primary tap' : 'quiet-link tap'} disabled={busy || offline} onClick={task}>
      {offline && primary ? `${label}. Needs internet` : busy && primary ? 'One moment…' : label}
    </button>
  )
  const submit = (label: string, form: string) => (
    <button type="submit" form={form} className="primary tap" disabled={busy || offline}>{offline ? 'Needs internet' : busy ? 'Sending…' : label}</button>
  )
  // The coins named in a top-up go back to the wallet first, so that the old plan can never finish.
  const cancelTopUp = (proposal: Proposal) => void run(async () => {
    if (role === 'buyer' && topUpCoinsListed(summary, proposal)) await desk!.withdrawTopUp(record.id, proposal.id)
    await desk!.reject(record.id, proposal.id)
  })
  const send = (type: string, body: Record<string, unknown>) => void run(() => desk!.send(record.id, type, body))
  const needChange = (label: string) => <button type="button" className="quiet-link tap" onClick={() => show('change')}>{label}</button>
  const blocker = trade.state === 'accepted' ? lockBlocker(trade, now) : null

  let body: ReactNode = null
  let actions: ReactNode = null
  switch (stage.key) {
    case 'offer-sent':
      body = (
        <>
          <Timeline items={timelineOf(summary, delivery, handOver)} />
          <NotifyPrompt waitingFor="the seller answers" />
        </>
      )
      actions = <><Link className="primary tap" to="/listings">Keep shopping</Link>{act('Withdraw offer', () => void run(() => desk!.reject(record.id)), false)}</>
      break
    case 'offer-answer':
      body = (
        <>
          <p className="due warn">Answer by {whenWords(trade.offer.expires)}</p>
          {sellerAgreedReoffer(runtime.trades, summary, now) ? <p className="notice" data-v03-agreed-price="true">This is the new price that you asked for.</p> : null}
          {differences(summary).map((line) => <p key={line} className="notice" data-v03-listing-diff="true">{line}</p>)}
          <ConsentCard terms={terms} role={role} now={now} />
          {refreshing ? <p className="notice" data-v03-refreshing-coins="true">Refreshing your coins…</p> : null}
          {refreshFailed && !refreshing ? <p className="muted" data-v03-refresh-fallback="true">Your coins were not refreshed. Deadline extensions may be shorter.</p> : null}
        </>
      )
      actions = <>{act('Accept the offer', () => void run(() => desk!.accept(record.id)))}{act('Decline', () => void run(() => desk!.reject(record.id)), false)}</>
      break
    case 'check-again':
      body = role === 'buyer' ? <ConsentCard terms={terms} role={role} now={now} asksAgain /> : null
      actions = role === 'buyer'
        ? <>{act('Yes, start the trade', () => void run(() => desk!.approveLock(record.id)))}{act('No, stop here', () => void run(() => desk!.reject(record.id)), false)}</>
        : act('Stop this trade', () => void run(() => desk!.reject(record.id)), false)
      break
    case 'locking':
      body = (
        <>
          <Timeline items={timelineOf(summary, delivery, handOver)} />
          {blocker ? <p className="notice" data-v03-lock-blocker="true">{errorWords(blocker)}</p> : null}
          <div className="v03-facts">
            <Fact icon="shield" tone="good">Both sides lock at the same moment. If one side cannot, nothing is taken.</Fact>
            <Fact icon="clock">If it does not lock before {whenWords(money.lastLockTime)}, the trade ends and nothing is taken.</Fact>
            <Fact icon="person">Use BFire on one device at a time.</Fact>
          </div>
          <NotifyPrompt waitingFor="the money is locked" />
        </>
      )
      actions = act('Stop this trade', () => void run(() => desk!.reject(record.id)), false)
      break
    case 'place':
      body = role === 'buyer'
        ? <PlaceForm handOver={handOver} onSend={send} />
        : null
      actions = role === 'buyer'
        ? submit(handOver === 'ship' ? 'Send my address' : 'Send the place', PLACE_FORM)
        : <>{hasChat(trade) ? <button type="button" className="primary tap" onClick={() => show('chat')}>Ask in chat</button> : null}{needChange('I need something changed')}</>
      break
    case 'send':
      body = <DeliveryFacts view={delivery} canCopy={role === 'seller'} />
      if (role === 'seller' && handOver === 'none') {
        actions = <><Link className="primary tap" to="/trades">Back to trades</Link>{needChange('I need something changed')}</>
      } else if (role === 'seller') {
        body = <>{body}<HandOffForm handOver={handOver} onSend={send} /></>
        actions = <>{submit(handOver === 'meet' ? 'I handed it over' : 'I sent it', HAND_OFF_FORM)}{needChange('I need something changed')}</>
      } else {
        actions = handOver === 'ship'
          ? <><Link className="primary tap" to="/trades">Back to trades</Link><button type="button" className="quiet-link tap" onClick={() => setHasItem(true)}>I already have it</button></>
          : <><button type="button" className="primary tap" onClick={() => setHasItem(true)}>I have it</button>{needChange('Something is wrong')}</>
      }
      break
    case 'on-its-way':
      body = <DeliveryFacts view={delivery} canCopy={role === 'seller'} />
      actions = role === 'buyer'
        ? <>{act('It arrived', () => send(DELIVERY_ARRIVED_TYPE, {}))}{needChange('Something is wrong')}</>
        : <><Link className="primary tap" to="/trades">Back to trades</Link>{needChange('I need something changed')}</>
      break
    case 'check':
      if (role === 'buyer') {
        body = (
          <>
            <CheckList />
            <p>Not right? Keep the money locked and tell the seller. You can agree on a lower price or a full refund.</p>
          </>
        )
        actions = <>{act('It is good, pay the seller', () => setPaying(true))}{needChange('Something is wrong')}</>
      } else actions = <><Link className="primary tap" to="/trades">Back to trades</Link>{needChange('I need something changed')}</>
      break
    case 'answer':
      if (!incoming) break
      body = <ProposalBody proposal={incoming} trade={trade} role={role} />
      actions = (
        <>
          {role === 'seller' && incoming.action.kind === 'settle' && delivery.handoff
            ? <Fact icon="clock" tone="warn"><strong>You already sent the item.</strong> Get it back first, then agree.</Fact>
            : null}
          {act(incoming.action.kind === 'settle' ? 'Agree and end the trade' : 'Agree to the change', () => void run(() => desk!.approve(record.id, incoming.id)))}
          {act('Say no', () => void run(() => desk!.reject(record.id, incoming.id)), false)}
        </>
      )
      break
    case 'on-bitcoin':
      body = <>{checked && !record.signedPayout ? <CheckList /> : null}<BitcoinPayoutHook record={record} /></>
      actions = record.signedPayout
        ? null
        : <>{role !== 'buyer' ? null : checked || delivery.arrived
          ? act('It is good, pay the seller', () => setPaying(true))
          : <button type="button" className="primary tap" onClick={() => setHasItem(true)}>I have it</button>}{needChange('I need something changed')}</>
      break
    case 'start-again':
      body = <StartAgainFacts role={role} />
      actions = role === 'seller'
        ? act('Refund and start again', () => void run(() => desk!.sendReofferRefund(record.id)))
        : <Link className="primary tap" to="/trades">Back to trades</Link>
      break
    case 'reoffer':
      body = (
        <>
          <dl className="panel money-lines" data-v03-reoffer="true">
            <MoneyRow label="Price now" sats={terms.price} />
            <MoneyRow label="New price" sats={reoffer.pending!.price} total />
          </dl>
          <StartAgainFacts role="buyer" />
        </>
      )
      actions = <>{act('End and get my money back', () => void run(() => desk!.agreeReoffer(record.id)))}{act('No, keep existing terms', () => void run(() => desk!.declineReoffer(record.id)), false)}</>
      break
    case 'top-up': {
      const ready = live.find((item) => topUpOf(item) > 0 && item.approved && sellerSignedTopUp(summary, item))
      if (!ready) break
      body = <ProposalBody proposal={ready} trade={trade} role={role} last />
      actions = (
        <>
          <button type="button" className="primary tap" data-v03-complete-topup="true" disabled={busy || offline} onClick={() => void run(() => desk!.completeTopUp(record.id, ready.id))}>
            {offline ? 'Needs internet' : busy ? 'One moment…' : <>Add <Amount sats={topUpOf(ready)} /></>}
          </button>
          {act('Do not add money', () => cancelTopUp(ready), false)}
        </>
      )
      break
    }
    case 'refunded':
    case 'finishing':
      actions = <Link className="primary tap" to="/trades">Back to trades</Link>
      break
    case 'paid':
    case 'canceled':
    case 'split':
      body = record.place.kind === 'settled' ? <PayoutRows role={role} allocation={record.place.allocation} done /> : null
      if (stage.key === 'canceled' && role === 'buyer' && reoffer.agreed && itemPath(summary)) {
        body = <>{body}<p>Do you still want it? The seller now asks <Amount sats={reoffer.agreed} />. Nothing is held until a new offer locks.</p></>
        actions = <><Link className="primary tap" data-v03-reoffer-next="true" to={itemPath(summary)!}><span>Offer <Amount sats={reoffer.agreed} /></span></Link><Link className="quiet-link tap" to="/listings">Back to Market</Link></>
        break
      }
      actions = <Link className="primary tap" to={role === 'seller' ? '/wallet' : '/listings'}>{role === 'seller' ? 'Open my wallet' : 'Back to Market'}</Link>
      break
    case 'expired':
      body = (
        <dl className="panel money-lines">
          <MoneyRow label="You put in" sats={role === 'buyer' ? money.buyerLocks : money.sellerLocks} />
          <MoneyRow label={`The ${them} put in`} sats={role === 'buyer' ? money.sellerLocks : money.buyerLocks} />
          <MoneyRow label="Went to the BFire maintainers" sats={lockedTotal(terms)} total />
        </dl>
      )
      actions = <Link className="primary tap" to="/trades">Back to trades</Link>
      break
    case 'ended':
    case 'stopped':
      actions = <Link className="primary tap" to="/listings">Back to Market</Link>
      break
    case 'unknown':
      break
  }

  const waitingInTrade = open && ['place', 'send', 'on-its-way', 'check'].includes(stage.key)
  const lastLine = hasChat(trade) ? chatLines(record, trade).at(-1) : undefined
  const backup = runtime.backupNeeded && (record.place.kind === 'locked' || record.place.kind === 'published')

  return (
    <section className="stack v03-trade" data-v03-trade={record.id} data-v03-stage={stage.key}>
      {title}
      {strip}
      <TradeProgress stage={stage} />
      <h1 data-v03-status="true">{checking ? 'You have it. Check it before you pay' : status}</h1>
      {stage.lead ? <p>{stage.lead}</p> : null}
      {fault ? (
        <div className="notice" data-v03-fault="true">
          <p>{fault}</p>
          <Disclosure title="Details for support"><p className="break">{record.fault}</p></Disclosure>
        </div>
      ) : null}
      {mine ? <MyRequest proposal={mine} summary={summary} busy={busy || offline} onTakeBack={() => (topUpOf(mine) ? cancelTopUp(mine) : void run(() => desk!.reject(record.id, mine.id)))} /> : null}
      {agreedChange ? <p className="notice" role="status" data-v03-agreed-change="true">You both agreed to the change. Keep BFire open while it updates this trade.</p> : null}
      {topUp && stage.key !== 'top-up' ? (
        <TopUpWaiting
          role={role}
          sats={topUpOf(topUp)}
          busy={busy || offline}
          until={role === 'seller' && trade.agreement ? topUpApprovalUntil(summary, topUp, bondParams(trade.agreement).deadline) : null}
          onCancel={role === 'buyer' ? () => cancelTopUp(topUp) : role === 'seller' ? () => void run(() => desk!.reject(record.id, topUp.id)) : undefined}
        />
      ) : null}
      {open && role === 'seller' ? (
        <StartAgainAsked
          state={reoffer}
          busy={busy || offline}
          onWithdraw={() => void run(() => desk!.withdrawReoffer(record.id))}
        />
      ) : null}
      {open && role === 'buyer' && reoffer.agreed ? (
        <p className="notice" data-v03-start-again-agreed="true">You agreed to start again. Waiting for the seller to refund.</p>
      ) : null}

      {body}
      {errorLine}
      {actions ? <div className="v03-actions">{actions}</div> : null}

      {waitingInTrade ? <Timeline items={timelineOf(summary, delivery, handOver, checking)} /> : null}
      {hasChat(trade) ? (
        <button type="button" className="v03-goal tap" data-v03-open-chat="true" onClick={() => show('chat')}>
          <span><strong>Chat with the {them}</strong><span className="muted">{lastLine ? lastLine.text : 'No messages yet'}</span></span>
        </button>
      ) : null}
      {open && stage.key !== 'unknown' ? (
        <div className="v03-facts">
          <Fact icon="lock">You have <Amount sats={role === 'buyer' ? money.buyerLocks : money.sellerLocks} /> in this trade. No one can move it alone.</Fact>
          {money.deadline - now <= 2 * DAY ? null : <Fact icon="clock"><strong>Finish by {whenWords(money.deadline)}.</strong> {leftWords(money.deadline, now)} After that, you both lose what you put in.</Fact>}
          {record.fundsExpireAt && Number.isSafeInteger(record.fundsExpireAt) ? (
            <>
              <p className="muted" data-v03-escrow-expiry="true">Locked coins expire {deadlineWhenWords(record.fundsExpireAt)}.</p>
              <p className="muted" data-v03-extend-headroom="true">{extensionHeadroomWords(latestDeadlineSec(record.fundsExpireAt), money.deadline)}</p>
            </>
          ) : null}
        </div>
      ) : null}
      {backup ? <SaveCopyCard /> : null}
      {(open && stage.key !== 'unknown') || stage.key === 'offer-answer' || stage.key === 'check-again' ? <NotifySwitch /> : null}
      {open ? (
        <Disclosure className="v03-more" title="All the terms">
          <TermsCard terms={terms} role={role} now={now} />
          {v03WatcherUrl() ? null : <p className="muted" data-v03-no-watcher="true">This version has no extra guard on a server. Open BFire at least once a day, so that this device can check the trade.</p>}
        </Disclosure>
      ) : null}

      {paying ? (
        <TradeConfirmModal
          title="Pay the seller?"
          confirmLabel="Pay the seller"
          cancelLabel="Not yet"
          busy={busy}
          confirmDisabled={offline}
          onCancel={() => setPaying(false)}
          onConfirm={() => void run(() => desk!.release(record.id)).then(() => setPaying(false))}
        >
          <PayoutRows role={role} allocation={bondEscrow1.release(trade.agreement!)} />
          <p>This ends the trade. You cannot undo it. Check the item first.</p>
        </TradeConfirmModal>
      ) : null}
    </section>
  )
}

/** One strip at most, and the most urgent one. Each says where the money is. */
function StatusStrip({ connection, now, open, deadline, awaySince, unsentSince: unsent, quietSince, them }: {
  connection: Connection
  now: number
  open: boolean
  deadline: number
  awaySince?: number
  unsentSince?: number
  quietSince?: number
  them: string
}) {
  const locked = open ? ' Your money is still locked. No one can move it alone.' : ''
  if (connection === 'offline') {
    return <Strip id="offline" tone="dark" title="You are offline">BFire reconnects by itself.{locked}</Strip>
  }
  if (connection === 'reconnecting') {
    return <Strip id="reconnecting" tone="warn" title="Reconnecting">What you see can be old. Your messages are saved and go out when BFire is back.{locked}</Strip>
  }
  if (open && now >= deadline) {
    return <Strip id="late" tone="dark" title="The last day has passed">The money can leave this trade at any moment. If you both agree, finish it now.</Strip>
  }
  if (unsent !== undefined && now - unsent >= UNSENT_SEC) {
    return <Strip id="unsent" tone="warn" title="Your last step is not sent yet">BFire keeps trying. Keep it open until this message goes away.{locked}</Strip>
  }
  if (open && awaySince !== undefined && now - awaySince >= NETWORK_AWAY_SEC) {
    return <Strip id="network-away" tone="warn" title="The payment network is not answering">BFire keeps trying, so you will not pay twice.{locked}</Strip>
  }
  if (open && deadline - now <= 2 * DAY) {
    return <Strip id="deadline" tone="warn" title={`Finish by ${whenWords(deadline)}`}>{leftWords(deadline, now)} After that, you both lose what you put in.</Strip>
  }
  if (quietSince !== undefined && now - quietSince >= QUIET_SEC) {
    return <Strip id="quiet" tone="warn" title={`No word from the ${them} for ${Math.floor((now - quietSince) / DAY)} days`}>Your connection is fine. Send a message, or ask for a change.</Strip>
  }
  return null
}

function MyRequest({ proposal, summary, busy, onTakeBack }: { proposal: Proposal; summary: TradeSummary; busy: boolean; onTakeBack: () => void }) {
  const them = otherRole(summary.record.role)
  const { agreement, profile } = summary.trade
  // The buyer's app signs a full refund without a question.
  const refunds = summary.record.role === 'seller' && proposal.action.kind === 'settle' && Boolean(agreement) && sameAllocation(proposal.action.allocation, profile.refund(agreement!))
  return (
    <Disclosure
      className="panel v03-request"
      data-v03-my-request={proposal.id}
      title={
        <>
          <strong>{refunds ? 'You refunded the buyer' : proposal.action.kind === 'settle' ? 'You asked to end this trade' : 'You asked for a change'}</strong>
          <span className="muted">{refunds ? 'It finishes when the buyer next opens BFire.' : `Waiting for the ${them} to answer. Until then, nothing changes.`}</span>
        </>
      }
    >
      <ProposalBody proposal={proposal} trade={summary.trade} role={summary.record.role} />
      <button type="button" className="ghost tap" disabled={busy} onClick={onTakeBack}>Take it back</button>
    </Disclosure>
  )
}

function CheckList() {
  return (
    <div className="panel v03-facts">
      <Fact icon="check" tone="good">It is the item in the photos</Fact>
      <Fact icon="check" tone="good">It works</Fact>
      <Fact icon="check" tone="good">Nothing is missing or broken</Fact>
    </div>
  )
}

/** Both agreed to add money, and the other person's app has the next step. */
function TopUpWaiting({ role, sats, busy, until, onCancel }: { role: Role; sats: number; busy: boolean; until?: number | null; onCancel?: () => void }) {
  return (
    <div className="panel stack" data-v03-topup-waiting="true">
      <p>
        <strong>{role === 'buyer' ? 'You agreed to add' : 'The buyer adds'} <Amount sats={sats} />.</strong>{' '}
        {role === 'buyer' ? 'The seller must open BFire once more. Then you add the money.' : 'We tell you when the money is in.'} Until then, nothing changes.
      </p>
      {role === 'seller' && until ? <p data-v03-topup-approval-until="true">Approval open until {whenWords(until)}</p> : null}
      {onCancel ? <button type="button" className="ghost tap" disabled={busy} onClick={onCancel}>{role === 'seller' ? 'Withdraw' : 'Do not add money'}</button> : null}
    </div>
  )
}

/** The seller asked to start again at a new price. */
function StartAgainAsked({ state, busy, onWithdraw }: {
  state: ReturnType<typeof reofferState>
  busy: boolean
  onWithdraw: () => void
}) {
  if (state.agreed) {
    return (
      <div className="panel" data-v03-start-again-agreed="true">
        <strong>The buyer agreed to start again at <Amount sats={state.agreed} /></strong>
        <p className="muted">Nothing moves until you refund.</p>
      </div>
    )
  }
  if (state.pending) {
    return (
      <div className="panel stack" data-v03-start-again-asked="true">
        <strong>You asked to end this trade and start again at <Amount sats={state.pending.price} /></strong>
        <p className="muted">
          Waiting for the buyer to answer. Until then, nothing changes.
          {state.timedOut ? ' If they do not see your question, they need a newer version of BFire. You can write to them in chat.' : ''}
        </p>
        <button type="button" className="quiet-link tap" disabled={busy} onClick={onWithdraw}>Take back the request</button>
      </div>
    )
  }
  return state.declined ? <p className="notice" data-v03-start-again-declined="true">The buyer keeps the existing terms. This trade continues as it was.</p> : null
}

function itemPath({ record }: TradeSummary): string | null {
  const event = record.listing as NostrEvent | undefined
  const d = event?.tags?.find((tag) => tag[0] === 'd')?.[1]
  return event?.pubkey && d ? `/l/${event.pubkey}/${encodeURIComponent(d)}` : null
}

/** When the newest step of this user was made, if no relay took it yet. The lock steps repeat by themselves and have their own screen. */
function unsentSince({ record, trade }: TradeSummary): number | undefined {
  if (trade.state === 'settled' || trade.state === 'expired') return undefined
  const last = record.sent.filter((item) => messageOf(item).type !== 'lock').at(-1)
  return last && last.sentAt <= 0 ? last.rumor.created_at : undefined
}

function lastHeard({ record }: TradeSummary): number | undefined {
  const times = record.received.map((message) => message.createdAt)
  return times.length ? Math.max(...times) : undefined
}

function differences({ record, trade }: TradeSummary): string[] {
  const event = record.listing as NostrEvent | undefined
  const listing = event?.tags ? readV03Listing(event, 0) : null
  const contract = listing?.contracts.find((item) => item.id === BOND_ESCROW_1)
  const bond = contract ? readListingBond(contract.params) : null
  return bond && event ? listingDifferences(bond, { price: trade.offer.price, params: trade.offer.params }, listingPriceSats(event), record.role) : []
}

/** The steps that are done, the one that is open now, and what comes next. */
export function timelineOf({ record, trade }: TradeSummary, delivery: DeliveryView, handOver: HandOver, checking = false): TimelineItem[] {
  const buyer = record.role === 'buyer'
  if (trade.state === 'offered') {
    return [
      { at: 'done', title: 'You sent your offer' },
      { at: 'now', title: 'The seller answers', note: `By ${whenWords(trade.offer.expires)}` },
      { at: 'next', title: 'Both sides put money in', note: 'BFire does this for you' },
    ]
  }
  if (trade.state === 'accepted') {
    const signed = record.attempts.some((item) => item.signedAt && !item.dead)
    return [
      { at: 'done', title: buyer ? 'The seller said yes' : 'You accepted the offer' },
      signed
        ? { at: 'now', title: 'Locking the money', note: 'Almost done' }
        : { at: 'now', title: `Waiting for the ${buyer ? 'seller' : 'buyer'}`, note: 'They need to have BFire open too' },
      { at: 'next', title: 'Money locked', note: buyer ? 'Then you say where it goes' : 'Then you send the item' },
    ]
  }
  const steps: Array<{ title: string; was?: string; note?: string; done: boolean }> = [{ title: 'Money locked', done: true }]
  if (handOver === 'ship' || handOver === 'meet') {
    const place = handOver === 'ship' ? 'address' : 'place to meet'
    steps.push({
      title: buyer ? `You send your ${place}` : `The buyer sends a${handOver === 'ship' ? 'n' : ''} ${place}`,
      was: buyer ? `You sent your ${place}` : `The buyer sent a${handOver === 'ship' ? 'n' : ''} ${place}`,
      done: delivery.details.length > 0 || Boolean(delivery.handoff) || checking })
  }
  if (handOver !== 'none') {
    const over = handOver === 'meet'
    steps.push({ title: buyer ? (over ? 'You meet the seller' : 'The seller sends it') : over ? 'You meet and hand it over' : 'You send it', was: buyer ? (over ? 'You met the seller' : 'The seller sent it') : over ? 'You handed it over' : 'You sent it', done: Boolean(delivery.handoff) || checking })
  }
  if (handOver === 'ship') steps.push({ title: 'It arrives', was: 'It arrived', note: buyer ? 'Tell us when you have it' : undefined, done: Boolean(delivery.arrived) || checking })
  steps.push({ title: buyer ? 'You check it, then pay' : 'The buyer checks it and pays', note: buyer ? 'Take your time' : 'You get paid', done: false })
  const open = steps.findIndex((step) => !step.done)
  return steps.map(({ title, was, note, done }, index) => ({ title: done ? was ?? title : title, note: done ? undefined : note, at: done ? 'done' : index === open ? 'now' : 'next' }))
}

function txidOf(place: Place): string {
  return 'txid' in place ? place.txid : ''
}
