import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { publishListingEvent } from '../lib/publishListing'
import { RebroadcastListing } from '../components/RebroadcastListing'
import { ForfeitBeneficiary } from '../components/ForfeitBeneficiary'
import { assertListingFitsRelays, listingFromEvent, unsignedListingEvent } from '../protocol/listing'
import { DEFAULT_FORFEIT, BTC_TIMEOUT_SEC } from '../protocol/constants'
import { activeRelays } from '../nostr/relayList'
import { isLightningAddress, listingSharePath } from '../lib/lightning'
import { PriceAmount } from '../components/PriceAmount'
import { satsFromUsd } from '../lib/btcPrice'
import { useBtcPrice } from '../state/BtcPrice'
import { signEventWithSession } from '../nostr/auth'
import { assertSafeLiveTerms } from '../ark/liveTerms'
import {
  BTC_BOND_PRESETS,
  DEFAULT_BTC_BOND_RATIO,
  PAYMENT_RAILS,
  btcOfferTitle,
  clampBtcBondRatio,
} from '../lib/btcOffers'
import {
  AWAITING_ARK_FORFEIT_WARNING,
  defaultVerifiedBeneficiary,
  forfeitLabelFor,
  pinnedArkForBeneficiary,
  resolveListingForfeit,
} from '../lib/forfeitRegistry'
import type { BtcSide, Listing, PaymentRail } from '../types'
import { encodeGeohash } from '../lib/geohash'
import { loadUserLocation } from '../lib/userLocation'
import { useCopyFeedback } from '../hooks/useCopyFeedback'
import { useActionFeedback } from '../state/ActionFeedback'

export function BtcOfferPage() {
  const { session, addLocalListing, saveLightningAddress, customRelays, signInEphemeral, sandbox } = useAppState()
  const { copied, copy } = useCopyFeedback()
  const { notify } = useActionFeedback()
  const [side, setSide] = useState<BtcSide>('sell')
  const [amountSats, setAmountSats] = useState(1_000_000)
  const [amountUsd, setAmountUsd] = useState('')
  const { usdPerBtc } = useBtcPrice()
  const [premiumPct, setPremiumPct] = useState(0)
  const [fiatMinUsd, setFiatMinUsd] = useState('')
  const [fiatMaxUsd, setFiatMaxUsd] = useState('')
  const [rail, setRail] = useState<PaymentRail>('zelle')
  const [bondRatio, setBondRatio] = useState(DEFAULT_BTC_BOND_RATIO)
  const [lud16, setLud16] = useState(session?.lud16 ?? '')
  const [notes, setNotes] = useState('')
  const [status, setStatus] = useState('')
  const [share, setShare] = useState('')
  const [busy, setBusy] = useState(false)
  const [savedListing, setSavedListing] = useState<Listing | null>(null)
  const defaultBeneficiary = defaultVerifiedBeneficiary()
  const selectedBond = clampBtcBondRatio(bondRatio)
  const home = loadUserLocation()

  async function publish(event: FormEvent) {
    event.preventDefault()
    if (amountSats < 1000) {
      setStatus('Enter a Bitcoin amount of at least 1,000 sats.')
      return
    }
    if (!isLightningAddress(lud16)) {
      setStatus('Enter a Lightning Address like you@strike.me')
      return
    }
    setBusy(true)
    setStatus('')
    try {
      if (!session) await signInEphemeral()
      const active = await saveLightningAddress(lud16)
      const title = btcOfferTitle(side, amountSats, rail)
      const summary =
        notes.trim().slice(0, 90) ||
        `${side === 'sell' ? 'Selling' : 'Buying'} Bitcoin via ${PAYMENT_RAILS.find((item) => item.id === rail)?.label}.`
      const resolvedForfeit = resolveListingForfeit({
        sandbox,
        chosen: defaultBeneficiary.lightningAddress || DEFAULT_FORFEIT,
      })
      const listingDraft = {
        title,
        summary,
        description:
          notes.trim() ||
          `${title}. Both sides lock a ${Math.round(selectedBond * 100)}% refundable deposit, then settle the fiat payment in trade chat.`,
        priceSats: amountSats,
        geohash: rail === 'cash' && home ? encodeGeohash(home.lat, home.lon, 4) : '',
        location:
          rail === 'cash' && home
            ? `${home.label} · Cash`
            : (PAYMENT_RAILS.find((item) => item.id === rail)?.label ?? 'Zelle'),
        bondRatio: selectedBond,
        reputationAttached: false,
        timeoutSec: BTC_TIMEOUT_SEC,
        forfeit: resolvedForfeit.forfeit,
        forfeitLabel: resolvedForfeit.forfeitLabel || forfeitLabelFor(resolvedForfeit.forfeit, defaultBeneficiary.label),
        expirationHours: 168,
        image: '/listings/btc.svg',
        images: ['/listings/btc.svg'],
        category: 'btc',
        tradePubkey: active.tradePubkey,
        fulfillment: rail === 'cash' ? ('meetup' as const) : ('digital' as const),
        market: 'btc' as const,
        btcSide: side,
        paymentRail: rail,
        premiumPct,
        fiatMinUsd: fiatMinUsd ? Number(fiatMinUsd) : undefined,
        fiatMaxUsd: fiatMaxUsd ? Number(fiatMaxUsd) : undefined,
      }
      const unsigned = unsignedListingEvent(listingDraft, active.pubkey)
      if (!sandbox) assertSafeLiveTerms({ ...listingDraft, event: { ...unsigned, id: '', pubkey: '', sig: '' } })
      const signed = await signEventWithSession(active, unsigned, setStatus)
      const listing = listingFromEvent(signed, false)
      if (!listing) {
        setStatus('Could not publish that offer. Check the amount and try again.')
        return
      }
      assertListingFitsRelays(signed)
      addLocalListing(listing)
      setSavedListing(listing)
      // Live Bitcoin offers are paused, so a practice offer must not reach the public market.
      const published = sandbox
        ? { live: true, message: 'This is a practice offer. Only you can see it.' }
        : await publishListingEvent(listing, activeRelays(customRelays))
      setShare(`${window.location.origin}${listingSharePath(listing)}`)
      setStatus(published.message)
      notify(published.live ? 'Published ✓' : published.message)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not publish.'
      setStatus(message)
      notify(message, 'error')
    } finally {
      setBusy(false)
    }
  }

  if (savedListing && share) {
    return (
      <section className="stack narrow">
        <p className="kicker">Offer posted</p>
        <h1>Share your BTC offer</h1>
        <div className="panel stack">
          <p>{status || 'Your offer is listed. Copy the link and send it to a counterparty.'}</p>
          <button
            type="button"
            className="primary tap"
            onClick={() => {
              void copy(share)
            }}
          >
            {copied ? 'Copied ✓' : 'Copy link to share'}
          </button>
          <Link className="ghost tap" to={share.replace(window.location.origin, '')}>
            View offer
          </Link>
        </div>
        {sandbox ? null : (
          <RebroadcastListing
            listing={savedListing}
            relays={activeRelays(customRelays)}
            onResult={(result) => setStatus(result.message)}
          />
        )}
      </section>
    )
  }

  return (
    <section className="stack narrow">
      <p className="kicker">Buy/Sell BTC</p>
      <h1>Post a Bitcoin offer</h1>
      <p className="muted">Zelle is the default. Both sides lock a refundable deposit, then settle fiat in chat.</p>
      <form className="form" onSubmit={(event) => void publish(event)}>
        <fieldset className="choice-set">
          <legend>Side</legend>
          <label className="check">
            <input type="radio" name="side" checked={side === 'sell'} onChange={() => setSide('sell')} />
            Sell BTC
          </label>
          <label className="check">
            <input type="radio" name="side" checked={side === 'buy'} onChange={() => setSide('buy')} />
            Buy BTC
          </label>
        </fieldset>
        <label>
          Bitcoin amount in sats
          <input
            type="number"
            min={1000}
            value={amountSats}
            onChange={(event) => {
              setAmountSats(Number(event.target.value))
              setAmountUsd('')
            }}
          />
        </label>
        <p className="muted tabular"><PriceAmount sats={amountSats} /></p>
        <label>
          Or enter USD
          <input
            type="number"
            min={0}
            step="0.01"
            value={amountUsd}
            onChange={(event) => {
              const next = event.target.value
              setAmountUsd(next)
              const usd = Number(next)
              if (usdPerBtc && Number.isFinite(usd) && usd > 0) setAmountSats(satsFromUsd(usd, usdPerBtc))
            }}
            placeholder={usdPerBtc ? 'Auto-fills sats from the live rate' : 'USD needs a live BTC rate'}
            disabled={!usdPerBtc}
          />
        </label>
        <label>
          Premium or discount %
          <input
            type="number"
            step={0.1}
            value={premiumPct}
            onChange={(event) => setPremiumPct(Number(event.target.value))}
          />
        </label>
        <p className="muted">Use a positive number for a premium, or a negative number for a discount.</p>
        <label>
          Fiat minimum USD (optional)
          <input value={fiatMinUsd} onChange={(event) => setFiatMinUsd(event.target.value)} inputMode="decimal" />
        </label>
        <label>
          Fiat maximum USD (optional)
          <input value={fiatMaxUsd} onChange={(event) => setFiatMaxUsd(event.target.value)} inputMode="decimal" />
        </label>
        <label>
          Payment method
          <select value={rail} onChange={(event) => setRail(event.target.value as PaymentRail)}>
            {PAYMENT_RAILS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="choice-set">
          <legend>Refundable bond</legend>
          <div className="bond-tier-picks" role="group" aria-label="Bond ratio">
            {BTC_BOND_PRESETS.map((ratio) => (
              <button
                key={ratio}
                type="button"
                className={selectedBond === ratio ? 'chip on tap' : 'chip tap'}
                onClick={() => setBondRatio(ratio)}
              >
                {Math.round(ratio * 100)}%
              </button>
            ))}
          </div>
          <label>
            Custom bond %
            <input
              type="number"
              min={5}
              max={100}
              value={Math.round(selectedBond * 100)}
              onChange={(event) => setBondRatio(Number(event.target.value) / 100)}
            />
          </label>
        </fieldset>
        <label>
          Notes
          <textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            rows={4}
            placeholder="Hours, bank name, meetup notes. Do not post account numbers on the public offer."
          />
        </label>
        <label>
          Your Lightning Address
          <input
            value={lud16}
            onChange={(event) => setLud16(event.target.value)}
            placeholder="you@strike.me"
            autoCapitalize="none"
            autoCorrect="off"
          />
        </label>
        <ForfeitBeneficiary
          listing={{
            forfeit: defaultBeneficiary.lightningAddress,
            forfeitAddress: defaultBeneficiary.lightningAddress,
          }}
        />
        {!sandbox && !pinnedArkForBeneficiary(defaultBeneficiary) ? (
          <p className="muted">{AWAITING_ARK_FORFEIT_WARNING}</p>
        ) : null}
        <button className="primary tap" type="submit" disabled={busy}>
          {busy ? 'Publishing…' : 'Publish offer'}
        </button>
      </form>
      {status ? <p>{status}</p> : null}
    </section>
  )
}
