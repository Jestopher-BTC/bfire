import { useEffect } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import {
  APP_TABS,
  backLinkForPath,
  brandHomePath,
  hasLiveAccount,
  isPracticePath,
  isPublicBrowsePath,
  sellActionForPath,
  shouldSendHomeToMarket,
  tabForPath,
  usesAppNav,
  viewTitleForPath,
} from '../lib/nav'
import { withdrawableWalletSats } from '../lib/withdrawNow'
import { formatSats } from '../lib/format'
import { isBtcListing } from '../lib/btcOffers'
import { listingShareIdFromPath } from '../lib/lightning'
import { findListingByShareId } from '../protocol/listing'
import { Inspector } from './Inspector'
import { ModePill } from './ModeBanner'
import { NavIcon } from './NavIcon'
import { SettledBalanceBanner } from './SettledBalanceBanner'
import { TimerWatcher } from './TimerWatcher'
import { TradeToast } from './TradeToast'
import { SwapRefundWatcher } from './SwapRefundWatcher'
import { useSwapRefundClock } from '../hooks/useSwapRefundClock'
import { refundReadySwaps } from '../lib/swapRefundNotify'
import { ActionToast } from './ActionToast'
import { BrandMark } from './BrandMark'
import { Wordmark } from './Wordmark'
import { PwaInstallPrompt } from './PwaInstallPrompt'
import { PracticeModeBanner } from './PracticeModeBanner'

function BrandLink({ to }: { to: string }) {
  return (
    <NavLink to={to} className="brand-link" aria-label="₿Fire home">
      <BrandMark />
      <Wordmark />
    </NavLink>
  )
}

/** The four tabs. They sit in the header on a computer and at the bottom on a phone. */
function Tabs({ place, unreadTradeCount, balanceSats, refundReadyCount }: { place: 'top' | 'bottom'; unreadTradeCount: number; balanceSats: number | null; refundReadyCount: number }) {
  const active = tabForPath(useLocation().pathname)
  return (
    <nav className={`tabs tabs-${place}`} aria-label={place === 'top' ? 'Main' : 'Main, bottom'}>
      {APP_TABS.map((tab) => (
        <Link key={tab.id} to={tab.to} className={active === tab.id ? 'tab on' : 'tab'} aria-current={active === tab.id ? 'page' : undefined}>
          {place === 'bottom' ? <NavIcon name={tab.id} /> : null}
          <span>{tab.label}</span>
          {tab.id === 'trades' && unreadTradeCount > 0 ? (
            <span className="nav-badge" aria-label={`${unreadTradeCount} unread trade updates`}>
              {unreadTradeCount}
            </span>
          ) : null}
          {tab.id === 'wallet' && refundReadyCount > 0 ? (
            <span className="nav-badge" aria-label={`${refundReadyCount} swap ${refundReadyCount === 1 ? 'refund' : 'refunds'} ready`}>
              {refundReadyCount}
            </span>
          ) : tab.id === 'wallet' && balanceSats ? (
            <span className="nav-dot" role="img" aria-label={`${formatSats(balanceSats)} in wallet`} />
          ) : null}
        </Link>
      ))}
    </nav>
  )
}

export function Shell() {
  const {
    inspectorOpen,
    theme,
    unreadTradeCount,
    onboardingNeeded,
    setupToast,
    dismissSetupToast,
    listings,
    sandbox,
    arkStatus,
    trades,
    session,
  } = useAppState()
  // Only sats that are free to withdraw light the Wallet tab dot; deposits reserved for a trade awaiting lock do not.
  const freeSats = withdrawableWalletSats({ balanceSats: arkStatus?.balanceSats, trades: trades ?? [], session })
  const balanceSats = !sandbox && freeSats > 0 ? freeSats : null
  useSwapRefundClock()
  const refundReadyCount = refundReadySwaps().length
  const { pathname } = useLocation()
  const signedIn = hasLiveAccount(session)
  const onWelcome = pathname === '/welcome'
  const landing = !usesAppNav(pathname, signedIn)
  const sendHomeToMarket = shouldSendHomeToMarket(pathname, signedIn)
  const brandTo = brandHomePath(pathname, signedIn)
  const itemId = listingShareIdFromPath(pathname)
  const openListing = itemId ? findListingByShareId(listings, itemId) : undefined
  const btcItem = Boolean(openListing && isBtcListing(openListing))
  const sellAction = sellActionForPath(btcItem ? '/btc' : pathname)
  const back = btcItem ? { to: '/btc', label: 'Bitcoin offers' } : backLinkForPath(pathname)
  const openToAll = isPublicBrowsePath(pathname) || (sandbox && isPracticePath(pathname))
  const gateToWelcome = onboardingNeeded && !onWelcome && !openToAll

  useEffect(() => {
    window.scrollTo(0, 0)
    document.title = pathname === '/' ? '₿Fire' : `${viewTitleForPath(pathname)} · ₿Fire`
  }, [pathname])

  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'light' ? '#FAF7F2' : '#141210')
  }, [theme])

  return (
    <div className={`${inspectorOpen ? 'app-shell inspector-open' : 'app-shell'}${landing ? ' landing-shell' : ''}`}>
      <div className="chrome">
        {landing ? (
          <header className="landing-top">
            <BrandLink to={brandTo} />
            <nav className="landing-nav" aria-label="Landing">
              <NavLink to="/listings">Market</NavLink>
              <NavLink to="/docs">Docs</NavLink>
              <NavLink to="/about">About</NavLink>
            </nav>
          </header>
        ) : (
          <header className="topbar">
            <BrandLink to={brandTo} />
            <ModePill />
            <Tabs place="top" unreadTradeCount={unreadTradeCount} balanceSats={balanceSats} refundReadyCount={refundReadyCount} />
            {pathname === '/sell' || pathname === '/btc/new' ? null : (
              <Link to={sellAction.to} className="topbar-sell tap">
                {sellAction.label}
              </Link>
            )}
          </header>
        )}
        <PracticeModeBanner />
        {landing ? null : <SettledBalanceBanner />}
      </div>

      <main className="page">
        <PwaInstallPrompt />
        {sendHomeToMarket ? <Navigate to="/listings" replace /> : null}
        {gateToWelcome ? <Navigate to="/welcome" replace /> : null}
        {back ? (
          <Link className="back-link" to={back.to}>
            <NavIcon name="back" />
            {back.label}
          </Link>
        ) : null}
        {setupToast ? (
          <div className="trade-toast" role="status">
            <p>{setupToast}</p>
            <button type="button" className="ghost tap" onClick={dismissSetupToast}>
              Dismiss
            </button>
          </div>
        ) : null}
        <TradeToast />
        <SwapRefundWatcher />
        {sendHomeToMarket ? null : <Outlet />}
        <ActionToast />
      </main>

      {landing || onWelcome ? null : <Tabs place="bottom" unreadTradeCount={unreadTradeCount} balanceSats={balanceSats} refundReadyCount={refundReadyCount} />}

      <TimerWatcher />
      {inspectorOpen ? <Inspector /> : null}
    </div>
  )
}
