import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { DepositLedger, PartialRefundLedgers } from '../components/DepositLedger'
import { PriceAmount } from '../components/PriceAmount'
import {
  SWAP_CANCEL_LINE,
  SWAP_DISCOUNT_LINE,
  SWAP_LOCK_LINE,
  SWAP_RELEASE_LINE,
  TRADER_LOOP_SRC,
  TRADER_LOOPS,
  TUTORIAL_BEATS,
  TUTORIAL_ITEMS,
  TUTORIAL_PRELOAD,
  TUTORIAL_THUMBS_UP_MS,
  escrowBeatLine,
  tutorialBondSats,
  tutorialDiscountSats,
  tutorialItemById,
  tutorialThumbsUpBeat,
  tutorialTraderFrame,
  tutorialTraderLoop,
  type TraderFrame,
  type TraderLoop,
  type TutorialItem,
} from '../lib/tutorial'

type SwapTap = 1 | 2 | 3
type InspectChoice = 'as-is' | 'discount' | 'cancel' | null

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

function useTypewriter(text: string, resetKey: string) {
  const [shown, setShown] = useState(() => (prefersReducedMotion() ? text : ''))
  const [done, setDone] = useState(() => prefersReducedMotion())

  useEffect(() => {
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
    let index = 0
    const timer = window.setInterval(() => {
      index += 1
      setShown(text.slice(0, index))
      if (index >= text.length) {
        window.clearInterval(timer)
        setDone(true)
      }
    }, 22)
    return () => window.clearInterval(timer)
  }, [resetKey, text])

  function finish() {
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

function TraderPortrait({ frame, loop, thumbsUp }: { frame: TraderFrame; loop: TraderLoop; thumbsUp: boolean }) {
  const reducedMotion = usePrefersReducedMotion()
  const showThumbsUp = !reducedMotion && thumbsUp
  return (
    <div
      className={reducedMotion ? 'trader-portrait' : 'trader-portrait looping'}
      data-frame={reducedMotion ? String(frame) : showThumbsUp ? '3' : 'loop'}
      data-loop={reducedMotion ? undefined : showThumbsUp ? 'thumbs-up' : loop}
      aria-hidden="true"
    >
      {reducedMotion ? (
        TRADER_FRAMES.map((entry) => (
          <img
            key={entry}
            className={entry === frame ? 'trader-frame on' : 'trader-frame'}
            src={`/tutorial/trader-frame-${entry}.webp`}
            alt=""
          />
        ))
      ) : (
        <>
          {TRADER_LOOPS.map((entry) => (
            <img
              key={entry}
              className={entry === loop && !showThumbsUp ? 'trader-loop on' : 'trader-loop'}
              src={TRADER_LOOP_SRC[entry]}
              alt=""
            />
          ))}
          <img
            className={showThumbsUp ? 'trader-frame on' : 'trader-frame'}
            src="/tutorial/trader-frame-3.webp"
            alt=""
          />
        </>
      )}
      <span className="trader-who">Trail Trader</span>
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

function EscrowMath({ item }: { item: TutorialItem }) {
  const bond = tutorialBondSats(item.sats)
  return (
    <div className="tutorial-math">
      <div className="tutorial-math-cell">
        <div className="tutorial-math-label">You lock</div>
        <DepositLedger role="buyer" itemSats={item.sats} bondSats={bond} compact />
      </div>
      <div className="tutorial-math-vs">vs</div>
      <div className="tutorial-math-cell">
        <div className="tutorial-math-label">Trader locks</div>
        <DepositLedger
          role="seller"
          itemSats={item.sats}
          bondSats={bond}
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
  const [beat, setBeat] = useState(0)
  const [itemId, setItemId] = useState<TutorialItem['id'] | null>(null)
  const [swapTap, setSwapTap] = useState<SwapTap>(1)
  const [locked, setLocked] = useState(false)
  const [released, setReleased] = useState(false)
  const [inspectChoice, setInspectChoice] = useState<InspectChoice>(null)
  const item = tutorialItemById(itemId) ?? TUTORIAL_ITEMS[0]
  const traderFrame = tutorialTraderFrame(beat, released)
  const traderLoop = tutorialTraderLoop(beat, released)
  const thumbsUp = useFleetingThumbsUp(beat, released)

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
    if (beat === 4) {
      if (swapTap === 1) return locked ? SWAP_LOCK_LINE : 'Both sides lock into the firepit lockbox. Tap Lock deposits when you’re ready.'
      if (swapTap === 2 && inspectChoice === 'discount') return SWAP_DISCOUNT_LINE
      if (swapTap === 2 && inspectChoice === 'cancel') return SWAP_CANCEL_LINE
      if (swapTap === 2) return item.inspect
      return released ? SWAP_RELEASE_LINE : 'Both deposits are in. Confirm the swap to release the lockbox.'
    }
    return TUTORIAL_BEATS[beat]?.line ?? ''
  }, [beat, inspectChoice, item.inspect, item.name, locked, released, swapTap])

  const typeKey = `${beat}:${swapTap}:${locked ? 'locked' : 'open'}:${released ? 'released' : 'hold'}:${inspectChoice ?? 'none'}:${item.id}`
  const { shown, done, finish } = useTypewriter(spoken, typeKey)

  function replay() {
    setBeat(0)
    setItemId(null)
    setSwapTap(1)
    setLocked(false)
    setReleased(false)
    setInspectChoice(null)
  }

  function goNext() {
    if (!done) {
      finish()
      return
    }
    if (beat === 2 && !itemId) return
    if (beat === 4) {
      if (swapTap === 1) {
        if (!locked) return
        setSwapTap(2)
        setInspectChoice(null)
        return
      }
      if (swapTap === 2) {
        if (!inspectChoice || inspectChoice === 'cancel') return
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
    !(beat === 4 && swapTap === 1 && !locked) &&
    !(beat === 4 && swapTap === 2 && (!inspectChoice || inspectChoice === 'cancel')) &&
    !(beat === 4 && swapTap === 3 && !released)

  return (
    <section className="tutorial-page">
      <header className="tutorial-head">
        <p className="kicker">Woodcut tutorial · Beat {beat + 1} of 6</p>
        <h1>{TUTORIAL_BEATS[beat]?.title}</h1>
      </header>

      <article
        className="tutorial-dialogue"
        onClick={() => {
          if (!done) finish()
        }}
      >
        <TraderPortrait frame={traderFrame} loop={traderLoop} thumbsUp={thumbsUp} />
        <div className="tutorial-say">
          <p className="tutorial-speaker">Trail Trader · at the fire</p>
          <blockquote>
            “{shown}
            {!done ? <span className="tutorial-caret" aria-hidden="true" /> : null}”
          </blockquote>
        </div>
      </article>

      {beat === 1 ? (
        <aside className="tutorial-callout">
          <p className="kicker">Don’t have Bitcoin yet?</p>
          <p>You can just use Cash App—it already pays Bitcoin Lightning invoices straight out of the box.</p>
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
                <PriceAmount sats={entry.sats} compact />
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
            <p className="kicker">Escrow beat</p>
            <h2>
              No Sheriff.
              <br />
              No Standoff.
            </h2>
            <p>
              Both travelers drop matching deposits into the shared firepit lockbox. Ride off early and you burn your own
              bond; finish the trade and both deposits walk home safe.
            </p>
            <EscrowMath item={item} />
          </div>
        </div>
      ) : null}

      {beat === 4 ? (
        <div className="tutorial-swap stack">
          {inspectChoice === 'discount' ? <DiscountMath item={item} /> : <EscrowMath item={item} />}
          {swapTap === 1 && !locked ? (
            <button type="button" className="primary tap" onClick={() => setLocked(true)}>
              Tap 1 — Lock deposits
            </button>
          ) : null}
          {swapTap === 2 && inspectChoice !== 'cancel' ? (
            <div className="tutorial-choices">
              <p className="kicker">Tap 2 — Inspect the {item.name}</p>
              <button type="button" className="primary tap" onClick={() => setInspectChoice('as-is')}>
                Confirm as-is
              </button>
              <button type="button" className="ghost tap" onClick={() => setInspectChoice('discount')}>
                Propose 10% discount
              </button>
              <button type="button" className="ghost tap" onClick={() => setInspectChoice('cancel')}>
                Mutual cancel
              </button>
            </div>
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
              Tap 3 — Confirm & release
            </button>
          ) : null}
        </div>
      ) : null}

      {beat === 5 ? (
        <div className="tutorial-end hero-actions">
          <Link className="primary tap" to="/listings">
            Start trading
          </Link>
          <Link className="ghost tap" to="/btc">
            Buy / Sell BTC
          </Link>
          <button type="button" className="ghost tap" onClick={replay}>
            Replay
          </button>
        </div>
      ) : null}

      <footer className="tutorial-nav">
        <button type="button" className="quiet-link tap" onClick={() => navigate('/listings')}>
          Skip tutorial
        </button>
        <div className="tutorial-progress" aria-label={`Beat ${beat + 1} of 6`}>
          {TUTORIAL_BEATS.map((entry, index) => (
            <i key={entry.id} className={index <= beat ? 'on' : undefined} />
          ))}
        </div>
        {beat < 5 ? (
          <button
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
