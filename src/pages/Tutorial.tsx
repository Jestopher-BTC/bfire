import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { DepositLedger, PartialRefundLedgers } from '../components/DepositLedger'
import { PriceAmount } from '../components/PriceAmount'
import { TutorialGlossaryTerm, TutorialGlossaryText } from '../components/TutorialGlossary'
import { formatSatsWithUsd } from '../lib/btcPrice'
import {
  SWAP_CANCEL_LINE,
  SWAP_COSIGN_LINE,
  SWAP_HAGGLE_REVIEW_LINE,
  SWAP_LOCK_LINE,
  SWAP_LOWBALL_DECLINE_LINE,
  SWAP_RELEASE_LINE,
  TRADER_LOOP_SRC,
  TRADER_LOOPS,
  TUTORIAL_BEATS,
  TUTORIAL_BITCOIN_WHY,
  TUTORIAL_BOND_WHY,
  TUTORIAL_ESCROW_WHY,
  TUTORIAL_HAGGLE_WHY,
  TUTORIAL_ITEMS,
  TUTORIAL_PRELOAD,
  TUTORIAL_SHOOTOUT_WHY,
  TUTORIAL_THUMBS_UP_MS,
  V03_ADD_FUNDS_LINE,
  V03_LOCK_LINE,
  V03_OFFER_SENT_LINE,
  V03_PAY_LINE,
  V03_RELEASE_LINE,
  V03_RELAY_LINE,
  V03_REVIEW_LINE,
  V03_SAVE_COPY_LINE,
  V03_TRAIL_LINE,
  escrowBeatLine,
  tutorialBondReturnLine,
  tutorialBondSats,
  tutorialDiscountSats,
  tutorialItemById,
  tutorialLockReassuranceLine,
  tutorialNetCostSats,
  tutorialThumbsUpBeat,
  tutorialTraderFrame,
  tutorialTraderLoop,
  type TraderFrame,
  type TraderLoop,
  type TutorialItem,
} from '../lib/tutorial'
import { glossaryIdsForSpokenLine } from '../lib/tutorialGlossary'
import { shouldShowTutorialScrollCue, tutorialScrollCueTarget } from '../lib/tutorialScrollCue'
import { useV03Trades } from '../lib/v03Trades'
import { useBtcPrice } from '../state/BtcPrice'
import { TutorialAddFunds, TutorialRelayConfirm } from '../components/TutorialV03Scenes'

type SwapTap = 1 | 2 | 3
type InspectChoice = 'as-is' | 'lowball' | 'discount' | 'cancel' | null

function scrollTutorialToTop() {
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  document.documentElement.scrollTop = 0
  document.body.scrollTop = 0
  for (const selector of ['main', '.page', '.app-main', '.tutorial-page']) {
    const node = document.querySelector(selector)
    if (node instanceof HTMLElement) node.scrollTop = 0
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

function subscribeReducedMotion(onStoreChange: () => void) {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  if (!media) return () => {}
  media.addEventListener?.('change', onStoreChange)
  return () => media.removeEventListener?.('change', onStoreChange)
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false)
}

function useTypewriter(text: string, resetKey: string, paused = false) {
  const [shown, setShown] = useState(() => (prefersReducedMotion() ? text : ''))
  const [done, setDone] = useState(() => prefersReducedMotion())
  const timerRef = useRef<number | null>(null)
  const indexRef = useRef(0)
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  function clearTimer() {
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }

  function startTimer() {
    if (pausedRef.current || prefersReducedMotion() || !text) return
    clearTimer()
    timerRef.current = window.setInterval(() => {
      if (pausedRef.current) return
      indexRef.current += 1
      setShown(text.slice(0, indexRef.current))
      if (indexRef.current >= text.length) {
        clearTimer()
        setDone(true)
      }
    }, 22)
  }

  useEffect(() => {
    clearTimer()
    indexRef.current = 0
    if (prefersReducedMotion()) {
      setShown(text)
      setDone(true)
      return
    }
    setShown('')
    setDone(false)
    if (!text) {
      setDone(true)
      return
    }
    startTimer()
    return () => clearTimer()
  }, [resetKey, text])

  useEffect(() => {
    if (done) return
    if (paused) {
      clearTimer()
      return
    }
    startTimer()
    return () => clearTimer()
  }, [paused, done, text])

  function finish() {
    clearTimer()
    indexRef.current = text.length
    setShown(text)
    setDone(true)
  }

  return { shown, done, finish }
}

const TRADER_FRAMES: TraderFrame[] = [1, 2, 3]

function useFleetingThumbsUp(beat: number, released: boolean): boolean {
  const reducedMotion = usePrefersReducedMotion()
  const active = !reducedMotion && tutorialThumbsUpBeat(beat, released)
  const token = `${beat}:${released ? '1' : '0'}`
  const [expiredToken, setExpiredToken] = useState<string | null>(null)

  useEffect(() => {
    if (!active) {
      setExpiredToken(null)
      return
    }
    const timer = window.setTimeout(() => setExpiredToken(token), TUTORIAL_THUMBS_UP_MS)
    return () => window.clearTimeout(timer)
  }, [active, token])

  return active && expiredToken !== token
}

function readFooterRect(node: HTMLElement) {
  const rect = node.getBoundingClientRect()
  return { top: rect.top, bottom: rect.bottom }
}

function useTutorialScrollCue(
  footerRef: RefObject<HTMLElement | null>,
  continueRef: RefObject<HTMLElement | null>,
  resetKey: string,
): boolean {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const target = tutorialScrollCueTarget(continueRef.current, footerRef.current)
    if (!target) {
      setVisible(false)
      return
    }

    let intersecting: boolean | undefined
    const update = () => {
      setVisible(
        shouldShowTutorialScrollCue({
          footer: readFooterRect(target),
          viewportHeight: window.innerHeight,
          footerIntersecting: intersecting,
        }),
      )
    }

    update()

    let observer: IntersectionObserver | undefined
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0]
          intersecting = Boolean(entry?.isIntersecting)
          update()
        },
        { threshold: 0 },
      )
      observer.observe(target)
    }

    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    const scroller = document.querySelector('.page, main, .app-main')
    scroller?.addEventListener('scroll', update, { passive: true })

    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      scroller?.removeEventListener('scroll', update)
    }
  }, [continueRef, footerRef, resetKey])

  return visible
}

function TutorialScrollCue({
  visible,
  onScrollDown,
}: {
  visible: boolean
  onScrollDown: () => void
}) {
  const reducedMotion = usePrefersReducedMotion()
  const cue = (
    <div className="tutorial-scroll-cue-wrap" aria-hidden={!visible}>
      <button
        type="button"
        className={visible ? 'tutorial-scroll-cue on' : 'tutorial-scroll-cue'}
        onClick={onScrollDown}
        tabIndex={visible ? 0 : -1}
        aria-label="Scroll down to Continue"
      >
        Scroll down
        <span
          className={reducedMotion ? 'tutorial-scroll-cue-chevron still' : 'tutorial-scroll-cue-chevron'}
          aria-hidden="true"
        >
          ↓
        </span>
      </button>
    </div>
  )

  if (typeof document === 'undefined' || !document.body) return cue
  return createPortal(cue, document.body)
}

function TraderPortrait({ frame, loop, thumbsUp }: { frame: TraderFrame; loop: TraderLoop; thumbsUp: boolean }) {
  const reducedMotion = usePrefersReducedMotion()
  const showThumbsUp = !reducedMotion && thumbsUp
  return (
    <div
      className={reducedMotion ? 'trader-portrait' : 'trader-portrait looping'}
      data-frame={reducedMotion ? String(frame) : showThumbsUp ? '3' : 'loop'}
      data-loop={reducedMotion ? undefined : showThumbsUp ? 'thumbs-up' : loop}
      role="img"
      aria-label="Gavin, Camp Leader"
    >
      {reducedMotion ? (
        TRADER_FRAMES.map((entry) => (
          <img
            key={entry}
            className={entry === frame ? 'trader-frame on' : 'trader-frame'}
            src={`/tutorial/trader-frame-${entry}.webp`}
            alt="Gavin, Camp Leader"
            aria-hidden="true"
          />
        ))
      ) : (
        <>
          {TRADER_LOOPS.map((entry) => (
            <img
              key={entry}
              className={entry === loop && !showThumbsUp ? 'trader-loop on' : 'trader-loop'}
              src={TRADER_LOOP_SRC[entry]}
              alt="Gavin, Camp Leader"
              aria-hidden="true"
            />
          ))}
          <img
            className={showThumbsUp ? 'trader-frame on' : 'trader-frame'}
            src="/tutorial/trader-frame-3.webp"
            alt="Gavin, Camp Leader"
            aria-hidden="true"
          />
        </>
      )}
      <span className="trader-who" aria-hidden="true">Gavin</span>
    </div>
  )
}

function EscrowPlate() {
  const reducedMotion = usePrefersReducedMotion()
  return (
    <figure className="tutorial-scene">
      {reducedMotion ? (
        <img
          src="/tutorial/art-mad-escrow-scene.webp"
          alt="Woodcut of two travelers dropping matching gold deposits into a shared lockbox"
          width={1280}
          height={720}
        />
      ) : (
        <img
          className="escrow-loop"
          src="/tutorial/escrow-loop.webp"
          alt="Woodcut of two travelers dropping matching gold deposits into a shared lockbox"
          width={720}
          height={408}
        />
      )}
    </figure>
  )
}

function SellerDeclinedBadge() {
  return (
    <p className="tutorial-seller-declined" role="status" data-tutorial-seller-declined="true">
      Seller declined
    </p>
  )
}

function SignatureStatus({ sellerSigned }: { sellerSigned: boolean }) {
  return (
    <aside className="tutorial-signoff" data-tutorial-signoff="true">
      <p className="kicker">2-of-2 Signature Status</p>
      <p>You (Buyer): Signed ✓</p>
      <p>{sellerSigned ? 'Gavin (Seller): Signed ✓' : 'Gavin (Seller): Reviewing… (reluctant)'}</p>
    </aside>
  )
}

function DiscountMath({ item }: { item: TutorialItem }) {
  const bond = tutorialBondSats(item.sats)
  return (
    <PartialRefundLedgers
      itemSats={item.sats}
      buyerBondSats={bond}
      sellerBondSats={bond}
      discountSats={tutorialDiscountSats(item.sats)}
      tutorial
      compact
    />
  )
}

function BondWhyCallout({ item }: { item: TutorialItem }) {
  const { usdPerBtc } = useBtcPrice()
  return (
    <aside className="tutorial-bond-why" data-tutorial-bond-why="true">
      <p className="kicker">Why a bond in the first place?</p>
      <p>
        <strong>Why the extra bond?</strong> {TUTORIAL_BOND_WHY}
      </p>
      <p className="tutorial-bond-return">
        <strong>You get 100% of it back.</strong> {tutorialBondReturnLine(item.sats, usdPerBtc)}
      </p>
    </aside>
  )
}

function LockReassurance({ item }: { item: TutorialItem }) {
  const { usdPerBtc } = useBtcPrice()
  return (
    <p className="tutorial-lock-reassurance" data-tutorial-lock-reassurance="true">
      {tutorialLockReassuranceLine(item.sats, usdPerBtc)}
    </p>
  )
}

function SwapPayoutReceipt({ item, discounted }: { item: TutorialItem; discounted: boolean }) {
  const { usdPerBtc } = useBtcPrice()
  const bond = tutorialBondSats(item.sats)
  const net = tutorialNetCostSats(item.sats, discounted)
  return (
    <aside className="tutorial-payout-receipt" data-tutorial-payout-receipt="true">
      <p className="kicker">Trade receipt</p>
      <p>
        <span>Bond returned to you</span>
        <strong>100% ({formatSatsWithUsd(bond, usdPerBtc, true)})</strong>
      </p>
      <p>
        <span>Actual net cost paid</span>
        <strong>{formatSatsWithUsd(net, usdPerBtc, true)}</strong>
      </p>
    </aside>
  )
}

function EscrowMath({ item, showBondReturn = false }: { item: TutorialItem; showBondReturn?: boolean }) {
  const bond = tutorialBondSats(item.sats)
  const { usdPerBtc } = useBtcPrice()
  return (
    <div className="tutorial-math">
      <div className="tutorial-math-cell">
        <div className="tutorial-math-label">You (buyer) lock</div>
        <DepositLedger role="buyer" itemSats={item.sats} bondSats={bond} compact />
        {showBondReturn ? (
          <p className="tutorial-bond-return tutorial-bond-return-inline">
            {tutorialBondReturnLine(item.sats, usdPerBtc)}
          </p>
        ) : null}
      </div>
      <div className="tutorial-math-vs">vs</div>
      <div className="tutorial-math-cell">
        <div className="tutorial-math-label">Gavin (seller) locks</div>
        <DepositLedger
          role="seller"
          itemSats={item.sats}
          bondSats={bond}
          bondLabel="Seller's bond"
          compact
          note="Matched bond. Comes back on mutual sign-off."
        />
      </div>
      <div className="tutorial-math-released">
        <span className="tutorial-math-label">On mutual sign-off</span>
        <span>Both released</span>
      </div>
    </div>
  )
}

export function TutorialPage() {
  const navigate = useNavigate()
  const v03 = useV03Trades()
  const [beat, setBeat] = useState(0)
  const [itemId, setItemId] = useState<TutorialItem['id'] | null>(null)
  const [swapTap, setSwapTap] = useState<SwapTap>(1)
  const [locked, setLocked] = useState(false)
  const [released, setReleased] = useState(false)
  const [inspectChoice, setInspectChoice] = useState<InspectChoice>(null)
  const [sellerCosigned, setSellerCosigned] = useState(false)
  const [v03Step, setV03Step] = useState<'review' | 'relay' | 'lock' | 'copy' | 'funds' | 'inspect' | 'pay'>('review')
  const [relayDone, setRelayDone] = useState(false)
  const [copySaved, setCopySaved] = useState(false)
  const [fundsAdded, setFundsAdded] = useState(false)
  const item = tutorialItemById(itemId) ?? TUTORIAL_ITEMS[0]
  const traderFrame = tutorialTraderFrame(beat, released)
  const traderLoop = tutorialTraderLoop(beat, released)
  const thumbsUp = useFleetingThumbsUp(beat, released)
  const footerRef = useRef<HTMLElement | null>(null)
  const continueRef = useRef<HTMLButtonElement | null>(null)
  const scrollCueVisible = useTutorialScrollCue(
    footerRef,
    continueRef,
    `${beat}:${swapTap}:${locked ? '1' : '0'}:${released ? '1' : '0'}:${inspectChoice ?? 'none'}:${sellerCosigned ? '1' : '0'}:${item.id}:${v03 ? v03Step : 'v02'}:${relayDone ? '1' : '0'}:${copySaved ? '1' : '0'}:${fundsAdded ? '1' : '0'}`,
  )

  useEffect(() => {
    for (const src of TUTORIAL_PRELOAD) {
      const image = new Image()
      image.src = src
    }
  }, [])

  useEffect(() => {
    scrollTutorialToTop()
  }, [beat])

  const spoken = useMemo(() => {
    if (beat === 3) return escrowBeatLine(item.name)
    if (beat === 4 && v03) {
      if (v03Step === 'review') return V03_REVIEW_LINE
      if (v03Step === 'relay') return relayDone ? V03_OFFER_SENT_LINE : V03_RELAY_LINE
      if (v03Step === 'lock') return locked ? SWAP_LOCK_LINE : V03_LOCK_LINE
      if (v03Step === 'copy') return V03_SAVE_COPY_LINE
      if (v03Step === 'funds') return V03_ADD_FUNDS_LINE
      if (inspectChoice === 'lowball') return SWAP_LOWBALL_DECLINE_LINE
      if (inspectChoice === 'discount') return sellerCosigned ? SWAP_COSIGN_LINE : SWAP_HAGGLE_REVIEW_LINE
      if (inspectChoice === 'cancel') return SWAP_CANCEL_LINE
      if (v03Step === 'inspect') return item.inspect
      return released ? V03_RELEASE_LINE : V03_PAY_LINE
    }
    if (beat === 4) {
      if (swapTap === 1) return locked ? SWAP_LOCK_LINE : 'Both sides lock into the shared firepit lockbox. Tap Lock deposits when you’re ready.'
      if (swapTap === 2 && inspectChoice === 'lowball') return SWAP_LOWBALL_DECLINE_LINE
      if (swapTap === 2 && inspectChoice === 'discount') {
        return sellerCosigned ? SWAP_COSIGN_LINE : SWAP_HAGGLE_REVIEW_LINE
      }
      if (swapTap === 2 && inspectChoice === 'cancel') return SWAP_CANCEL_LINE
      if (swapTap === 2) return item.inspect
      return released ? SWAP_RELEASE_LINE : 'You’ve got the goods in hand. Confirm you received them to release the lockbox.'
    }
    if (beat === 5 && v03) return V03_TRAIL_LINE
    return TUTORIAL_BEATS[beat]?.line ?? ''
  }, [beat, inspectChoice, item.inspect, item.name, locked, released, relayDone, sellerCosigned, swapTap, v03, v03Step])

  const typeKey = `${beat}:${swapTap}:${locked ? 'locked' : 'open'}:${released ? 'released' : 'hold'}:${inspectChoice ?? 'none'}:${sellerCosigned ? 'signed' : 'open'}:${item.id}:${v03 ? v03Step : 'v02'}:${relayDone ? '1' : '0'}:${copySaved ? '1' : '0'}:${fundsAdded ? '1' : '0'}`
  const [glossaryOpen, setGlossaryOpen] = useState(false)
  const { shown, done, finish } = useTypewriter(spoken, typeKey, glossaryOpen)

  function replay() {
    setBeat(0)
    setItemId(null)
    setSwapTap(1)
    setLocked(false)
    setReleased(false)
    setInspectChoice(null)
    setSellerCosigned(false)
    setV03Step('review')
    setRelayDone(false)
    setCopySaved(false)
    setFundsAdded(false)
  }

  function goNext() {
    if (!done) {
      finish()
      return
    }
    if (beat === 2 && !itemId) return
    if (beat === 4 && v03) {
      if (v03Step === 'review') {
        setV03Step('relay')
        return
      }
      if (v03Step === 'relay') {
        if (!relayDone) return
        setV03Step('lock')
        return
      }
      if (v03Step === 'lock') {
        if (!locked) return
        setV03Step('copy')
        return
      }
      if (v03Step === 'copy') {
        if (!copySaved) return
        setV03Step('funds')
        return
      }
      if (v03Step === 'funds') {
        if (!fundsAdded) return
        setV03Step('inspect')
        setInspectChoice(null)
        setSellerCosigned(false)
        return
      }
      if (v03Step === 'inspect') {
        if (!inspectChoice || inspectChoice === 'cancel' || inspectChoice === 'lowball') return
        if (inspectChoice === 'discount' && !sellerCosigned) return
        setV03Step('pay')
        return
      }
      if (v03Step === 'pay') {
        if (!released) return
        setBeat(5)
        return
      }
      return
    }
    if (beat === 4) {
      if (swapTap === 1) {
        if (!locked) return
        setSwapTap(2)
        setInspectChoice(null)
        setSellerCosigned(false)
        return
      }
      if (swapTap === 2) {
        if (!inspectChoice || inspectChoice === 'cancel' || inspectChoice === 'lowball') return
        if (inspectChoice === 'discount' && !sellerCosigned) return
        setSwapTap(3)
        return
      }
      if (swapTap === 3) {
        if (!released) return
        setBeat(5)
        return
      }
    }
    setBeat((value) => Math.min(TUTORIAL_BEATS.length - 1, value + 1))
  }

  const continueReady =
    done &&
    !(beat === 2 && !itemId) &&
    !(beat === 4 && v03 && v03Step === 'relay' && !relayDone) &&
    !(beat === 4 && v03 && v03Step === 'lock' && !locked) &&
    !(beat === 4 && v03 && v03Step === 'copy' && !copySaved) &&
    !(beat === 4 && v03 && v03Step === 'funds' && !fundsAdded) &&
    !(beat === 4 && v03 && v03Step === 'inspect' && (!inspectChoice || inspectChoice === 'cancel' || inspectChoice === 'lowball')) &&
    !(beat === 4 && v03 && v03Step === 'inspect' && inspectChoice === 'discount' && !sellerCosigned) &&
    !(beat === 4 && v03 && v03Step === 'pay' && !released) &&
    !(beat === 4 && !v03 && swapTap === 1 && !locked) &&
    !(beat === 4 && !v03 && swapTap === 2 && (!inspectChoice || inspectChoice === 'cancel' || inspectChoice === 'lowball')) &&
    !(beat === 4 && !v03 && swapTap === 2 && inspectChoice === 'discount' && !sellerCosigned) &&
    !(beat === 4 && !v03 && swapTap === 3 && !released)

  function scrollTowardContinue() {
    const target = tutorialScrollCueTarget(continueRef.current, footerRef.current)
    if (!target) return
    target.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'end',
    })
  }

  return (
    <section className={scrollCueVisible ? 'tutorial-page has-scroll-cue' : 'tutorial-page'}>
      <header className="tutorial-head">
        <p className="kicker">Woodcut tutorial · Chapter {beat + 1} of 6</p>
        <h1>{TUTORIAL_BEATS[beat]?.title}</h1>
      </header>

      <article
        className="tutorial-dialogue"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('[data-tutorial-glossary], .tutorial-glossary-pop')) return
          if (!done) finish()
        }}
      >
        <TraderPortrait frame={traderFrame} loop={traderLoop} thumbsUp={thumbsUp} />
        <div className="tutorial-say">
          <p className="tutorial-speaker">Gavin · Camp Leader</p>
          <blockquote>
            “
            <TutorialGlossaryText
              text={shown}
              ids={glossaryIdsForSpokenLine(beat, spoken)}
              onOpenChange={setGlossaryOpen}
            />
            {!done ? <span className="tutorial-caret" aria-hidden="true" /> : null}”
          </blockquote>
        </div>
      </article>

      {beat === 1 ? (
        <aside className="tutorial-callout">
          <p className="kicker">Sats, dollars, and getting paid</p>
          <p>
            <TutorialGlossaryText
              text={TUTORIAL_BITCOIN_WHY}
              ids={['lightning-address']}
              onOpenChange={setGlossaryOpen}
            />
          </p>
          <p>Don’t have Bitcoin yet? You can just use Cash App—it already pays Bitcoin Lightning invoices straight out of the box.</p>
        </aside>
      ) : null}

      {beat === 2 ? (
        <div className="tutorial-goods">
          {TUTORIAL_ITEMS.map((entry) => {
            const selected = itemId === entry.id
            return (
              <button
                key={entry.id}
                type="button"
                className={selected ? 'tutorial-card selected' : 'tutorial-card'}
                aria-pressed={selected}
                onClick={() => setItemId(entry.id)}
              >
                <span className="tutorial-card-art">
                  <img src={entry.image} alt="" />
                </span>
                <strong>{entry.name}</strong>
                {entry.detail ? <span className="muted">{entry.detail}</span> : null}
                <PriceAmount sats={entry.sats} />
                <span className="tutorial-card-pick">{selected ? 'Selected' : 'Pick to practice'}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {beat === 3 ? (
        <div className="tutorial-escrow">
          <EscrowPlate />
          <div className="tutorial-ledger">
            <p className="kicker">
              <TutorialGlossaryTerm id="mutual-escrow" />
            </p>
            <h2>
              No Sheriff.
              <br />
              No Standoff.
            </h2>
            <p>
              {TUTORIAL_ESCROW_WHY} Both travelers drop matching bonds into the{' '}
              <TutorialGlossaryTerm id="shared-firepit-lockbox" />. Ride off early and you forfeit your own bond; finish
              the trade and both bonds walk home safe.
            </p>
            <p>{TUTORIAL_SHOOTOUT_WHY}</p>
            <EscrowMath item={item} showBondReturn />
            <BondWhyCallout item={item} />
          </div>
        </div>
      ) : null}

      {beat === 4 && v03 ? (
        <div className="tutorial-swap stack" data-tutorial-v03="true">
          {v03Step === 'review' ? (
            <aside className="tutorial-callout">
              <p className="kicker">Review my offer</p>
              <p>You put in the price plus your deposit. The deposit comes back. Nothing leaves your wallet until I say yes.</p>
              <EscrowMath item={item} showBondReturn />
              <button type="button" className="primary tap" onClick={() => setV03Step('relay')}>
                Review my offer
              </button>
            </aside>
          ) : null}
          {v03Step === 'relay' ? <TutorialRelayConfirm onDone={() => setRelayDone(true)} /> : null}
          {v03Step === 'lock' ? (
            <>
              <EscrowMath item={item} showBondReturn />
              <LockReassurance item={item} />
              {!locked ? (
                <button type="button" className="primary tap" onClick={() => setLocked(true)}>
                  Both sides put money in
                </button>
              ) : null}
            </>
          ) : null}
          {v03Step === 'copy' ? (
            <aside className="tutorial-callout">
              <p className="kicker">Save a copy</p>
              <p>Copies and restore lives on Trades. Save a copy after the lock, and after any change of the terms.</p>
              {!copySaved ? (
                <button type="button" className="primary tap" onClick={() => setCopySaved(true)}>
                  Save a copy
                </button>
              ) : (
                <p>Copy saved.</p>
              )}
            </aside>
          ) : null}
          {v03Step === 'funds' ? <TutorialAddFunds added={fundsAdded} onAdd={() => setFundsAdded(true)} /> : null}
          {v03Step === 'inspect' || v03Step === 'pay' ? (
            <>
              {inspectChoice === 'discount' ? <DiscountMath item={item} /> : <EscrowMath item={item} showBondReturn />}
              {inspectChoice === 'discount' ? (
                <>
                  <SignatureStatus sellerSigned={sellerCosigned} />
                  <p className="tutorial-lock-reassurance" data-tutorial-haggle-why="true">
                    {TUTORIAL_HAGGLE_WHY}
                  </p>
                </>
              ) : null}
              {v03Step === 'inspect' && inspectChoice === 'lowball' ? <SellerDeclinedBadge /> : null}
              {v03Step === 'inspect' && inspectChoice !== 'cancel' && inspectChoice !== 'discount' ? (
                <div className="tutorial-choices">
                  <p className="kicker">I need something changed · Inspect the {item.name}</p>
                  <button type="button" className="primary tap" onClick={() => { setInspectChoice('as-is'); setSellerCosigned(false) }}>
                    It is good, pay the seller
                  </button>
                  <button type="button" className="ghost tap" onClick={() => { setInspectChoice('lowball'); setSellerCosigned(false) }}>
                    Ask for 30% off
                  </button>
                  <button type="button" className="ghost tap" onClick={() => { setInspectChoice('discount'); setSellerCosigned(false) }}>
                    Ask for a different price
                  </button>
                  <button type="button" className="ghost tap" onClick={() => { setInspectChoice('cancel'); setSellerCosigned(false) }}>
                    Cancel and refund
                  </button>
                </div>
              ) : null}
              {v03Step === 'inspect' && inspectChoice === 'discount' && !sellerCosigned ? (
                <button type="button" className="primary tap" onClick={() => setSellerCosigned(true)}>
                  Ask Gavin to co-sign
                </button>
              ) : null}
              {v03Step === 'inspect' && inspectChoice === 'cancel' ? (
                <div className="tutorial-choices">
                  <p>Cancel and refund. Each side gets its own money back. A full refund from the seller needs no action from the buyer.</p>
                  <button type="button" className="primary tap" onClick={() => setBeat(5)}>
                    Continue
                  </button>
                  <button type="button" className="ghost tap" onClick={replay}>
                    Replay
                  </button>
                </div>
              ) : null}
              {v03Step === 'pay' && !released ? (
                <button type="button" className="primary tap" onClick={() => setReleased(true)}>
                  It is good, pay the seller
                </button>
              ) : null}
              {v03Step === 'pay' && released ? (
                <SwapPayoutReceipt item={item} discounted={inspectChoice === 'discount'} />
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {beat === 4 && !v03 ? (
        <div className="tutorial-swap stack">
          {inspectChoice === 'discount' ? <DiscountMath item={item} /> : <EscrowMath item={item} showBondReturn />}
          {inspectChoice === 'discount' ? (
            <>
              <SignatureStatus sellerSigned={sellerCosigned} />
              <p className="tutorial-lock-reassurance" data-tutorial-haggle-why="true">
                {TUTORIAL_HAGGLE_WHY}
              </p>
            </>
          ) : null}
          {swapTap === 2 && inspectChoice === 'lowball' ? <SellerDeclinedBadge /> : null}
          {swapTap === 1 ? <LockReassurance item={item} /> : null}
          {swapTap === 1 && !locked ? (
            <button type="button" className="primary tap" onClick={() => setLocked(true)}>
              Tap 1 — Lock deposits
            </button>
          ) : null}
          {swapTap === 2 && inspectChoice !== 'cancel' && inspectChoice !== 'discount' ? (
            <div className="tutorial-choices">
              <p className="kicker">Tap 2 — Inspect the {item.name}</p>
              <button
                type="button"
                className="primary tap"
                onClick={() => {
                  setInspectChoice('as-is')
                  setSellerCosigned(false)
                }}
              >
                Confirm as-is
              </button>
              <button
                type="button"
                className="ghost tap"
                onClick={() => {
                  setInspectChoice('lowball')
                  setSellerCosigned(false)
                }}
              >
                Ask for 30% off
              </button>
              <button
                type="button"
                className="ghost tap"
                onClick={() => {
                  setInspectChoice('discount')
                  setSellerCosigned(false)
                }}
              >
                Ask for 10% off
              </button>
              <button
                type="button"
                className="ghost tap"
                onClick={() => {
                  setInspectChoice('cancel')
                  setSellerCosigned(false)
                }}
              >
                Mutual cancel
              </button>
            </div>
          ) : null}
          {swapTap === 2 && inspectChoice === 'discount' && !sellerCosigned ? (
            <button type="button" className="primary tap" onClick={() => setSellerCosigned(true)}>
              Ask Gavin to co-sign
            </button>
          ) : null}
          {swapTap === 2 && inspectChoice === 'cancel' ? (
            <div className="tutorial-choices">
              <button type="button" className="primary tap" onClick={() => setBeat(5)}>
                Continue
              </button>
              <button type="button" className="ghost tap" onClick={replay}>
                Replay
              </button>
            </div>
          ) : null}
          {swapTap === 3 && !released ? (
            <button type="button" className="primary tap" onClick={() => setReleased(true)}>
              {inspectChoice === 'discount' ? 'Confirm goods received (10% off)' : 'Tap 3 — Confirm goods received'}
            </button>
          ) : null}
          {swapTap === 3 && released ? (
            <SwapPayoutReceipt item={item} discounted={inspectChoice === 'discount'} />
          ) : null}
        </div>
      ) : null}

      {beat === 5 ? (
        <>
          <aside className="tutorial-callout">
            <p className="kicker">Before a Live trade</p>
            <p>
              Save your recovery key first. After a real trade finishes, settled sats land in your embedded wallet.
              Withdraw them to your Lightning Address right away. Cash App, Primal, Phoenix, Zeus, Wallet of Satoshi, and
              Ambosspay work smoothly for payouts.
              {v03 ? ' On a v0.3 trade, save a copy after the lock, and turn on Trade notifications if you want a nudge while BFire is open.' : ''}
            </p>
            <p>
              <Link to="/docs/live">Read what to expect on a Live mainnet trade</Link>
            </p>
          </aside>
          <div className="tutorial-end hero-actions">
            <Link className="primary tap" to="/listings">
              Start trading
            </Link>
            <Link className="ghost tap" to="/practice">
              Practice with Gavin
            </Link>
            <button type="button" className="ghost tap" onClick={replay}>
              Replay
            </button>
          </div>
        </>
      ) : null}

      <TutorialScrollCue visible={scrollCueVisible} onScrollDown={scrollTowardContinue} />

      <footer className="tutorial-nav" ref={footerRef}>
        <button type="button" className="quiet-link tap" onClick={() => navigate('/listings')}>
          Skip tutorial
        </button>
        <div className="tutorial-progress" aria-label={`Chapter ${beat + 1} of 6`}>
          {TUTORIAL_BEATS.map((entry, index) => (
            <i
              key={entry.id}
              className={index <= beat ? 'on' : undefined}
              aria-label={`Chapter ${index + 1}`}
            />
          ))}
        </div>
        {beat < 5 ? (
          <button
            ref={continueRef}
            type="button"
            className="primary tap tutorial-continue"
            onClick={goNext}
            disabled={done && !continueReady}
          >
            {done ? 'Continue →' : 'Finish line'}
          </button>
        ) : null}
      </footer>
    </section>
  )
}
