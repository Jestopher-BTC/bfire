import { useEffect, useSyncExternalStore } from 'react'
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
import { countTradesNeedYou, subscribeTradeLastSeen, syncAppBadge, tradeLastSeenTick, tradesNeedYouLabel } from '../lib/tradePending'
import { getV03TradeSnapshot, subscribeV03TradeSnapshot } from '../lib/v03TradeSnapshot'
import { useNow } from '../hooks/useNow'
import { formatSats } from '../lib/format'
import { isBtcListing } from '../lib/btcOffers'
import { listingShareIdFromPath } from '../lib/lightning'
import { findListingByShareId } from '../protocol/listing'
import { Inspector } from './Inspector'
import { ModePill } from './ModeBanner'
import { ConnectionLight } from './ConnectionLight'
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
import { peekOnboardingReturn, rememberOnboardingReturn, takeOnboardingReturn } from '../lib/liveOfferGate'
import { PracticeModeBanner } from './PracticeModeBanner'
import { V03Gate } from './v03/gate'

function BrandLink({ to }: { to: string }) {
  return (
    <NavLink to={to} className="brand-link" aria-label="₿Fire home">
      <BrandMark />
      <Wordmark />
    </NavLink>
  )
}

/** The four tabs. They sit in the header on a computer and at the bottom on a phone. */
function Tabs({ place, tradesNeedYou, balanceSats, refundReadyCount }: { place: 'top' | 'bottom'; tradesNeedYou: number; balanceSats: number | null; refundReadyCount: number }) {
  const active = tabForPath(useLocation().pathname)
  const tradesLabel = tradesNeedYouLabel(tradesNeedYou)
  return (
    <nav className={`tabs tabs-${place}`} aria-label={place === 'top' ? 'Main' : 'Main, bottom'}>
      {APP_TABS.map((tab) => (
        <Link
          key={tab.id}
          to={tab.to}
          className={active === tab.id ? 'tab on' : 'tab'}
          aria-current={active === tab.id ? 'page' : undefined}
          aria-label={tab.id === 'trades' ? tradesLabel : undefined}
        >
          {place === 'bottom' ? <NavIcon name={tab.id} /> : null}
          <span>{tab.label}</span>
          {tab.id === 'trades' && tradesNeedYou > 0 ? (
            <span className="nav-badge" aria-hidden="true">
              {tradesNeedYou}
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
  const now = useNow()
  const v03Trades = useSyncExternalStore(subscribeV03TradeSnapshot, getV03TradeSnapshot, getV03TradeSnapshot)
  useSyncExternalStore(subscribeTradeLastSeen, tradeLastSeenTick, tradeLastSeenTick)
  const tradesNeedYou = countTradesNeedYou({ v02: trades ?? [], v03: v03Trades, session, now })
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
  const back = !signedIn && !sandbox && pathname.startsWith('/trades/') ? { to: '/practice', label: 'Practice' } : btcItem ? { to: '/btc', label: 'Bitcoin offers' } : backLinkForPath(pathname)
  // A practice trade is pretend and stays on this device, so it needs no account.
  const openPractice = pathname.startsWith('/trades/') && trades?.some((item) => item.demo && pathname === `/trades/${item.id}`)
  const openToAll = isPublicBrowsePath(pathname) || openPractice || (sandbox && isPracticePath(pathname))
  const gateToWelcome = onboardingNeeded && !onWelcome && !openToAll
  // One job per screen: no tabs while someone sets up an account or lists an item, or before they have anything in them.
  const focused = onWelcome || pathname === '/sell' || pathname === '/btc/new'
  const showTabs = !landing && !focused && (signedIn || sandbox)

  // Bring people back to the page they wanted once the account exists.
  useEffect(() => {
    if (gateToWelcome) rememberOnboardingReturn(pathname)
    else if (!onboardingNeeded && peekOnboardingReturn() === pathname) takeOnboardingReturn()
  }, [gateToWelcome, onboardingNeeded, pathname])

  useEffect(() => {
    window.scrollTo(0, 0)
    document.title = pathname === '/' ? '₿Fire' : `${viewTitleForPath(pathname)} · ₿Fire`
  }, [pathname])

  useEffect(() => {
    syncAppBadge(tradesNeedYou)
  }, [tradesNeedYou])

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
          </header>
        ) : (
          <header className="topbar">
            <BrandLink to={brandTo} />
            <ModePill />
            <ConnectionLight />
            {showTabs ? <Tabs place="top" tradesNeedYou={tradesNeedYou} balanceSats={balanceSats} refundReadyCount={refundReadyCount} /> : null}
            {focused ? null : (
              <Link to={sellAction.to} className="topbar-sell tap">
                {sellAction.label}
              </Link>
            )}
          </header>
        )}
        {landing || onWelcome ? null : <PracticeModeBanner />}
        {landing ? null : <SettledBalanceBanner />}
        {landing ? null : <V03Gate />}
      </div>

      <main className="page">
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
        {sendHomeToMarket ? null : (
          <div className="page-view" key={pathname}>
            <Outlet />
          </div>
        )}
        <ActionToast />
      </main>

      {showTabs ? <Tabs place="bottom" tradesNeedYou={tradesNeedYou} balanceSats={balanceSats} refundReadyCount={refundReadyCount} /> : null}

      <TimerWatcher />
      {inspectorOpen ? <Inspector /> : null}
    </div>
  )
}
