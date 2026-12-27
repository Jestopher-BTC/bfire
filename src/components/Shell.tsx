import { useEffect, useState } from 'react'
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { APP_NAV, isPracticePath, isPublicBrowsePath, sellActionForPath, viewTitleForPath } from '../lib/nav'
import { isBtcListing } from '../lib/btcOffers'
import { findListingByShareId } from '../protocol/listing'
import { formatSats } from '../lib/format'
import { hasWithdrawableWalletBalance } from '../lib/withdrawNow'
import { Inspector } from './Inspector'
import { ModeBanner } from './ModeBanner'
import { SettledBalanceBanner } from './SettledBalanceBanner'
import { TimerWatcher } from './TimerWatcher'
import { TradeToast } from './TradeToast'
import { ActionToast } from './ActionToast'
import { BrandMark } from './BrandMark'
import { ThemeSwitcher } from './ThemeSwitcher'
import { Wordmark } from './Wordmark'

function NavItems({
  unreadTradeCount,
  walletBalanceSats,
  onNavigate,
}: {
  unreadTradeCount: number
  walletBalanceSats: number | null
  onNavigate?: () => void
}) {
  return (
    <>
      {APP_NAV.map((link) => (
        <NavLink key={link.to} to={link.to} onClick={onNavigate}>
          {link.label}
          {link.to === '/trades' && unreadTradeCount > 0 ? (
            <span className="nav-badge" aria-label={`${unreadTradeCount} unread trade updates`}>
              {unreadTradeCount}
            </span>
          ) : null}
          {link.to === '/wallet' && walletBalanceSats != null ? (
            <span className="nav-badge" aria-label={`${formatSats(walletBalanceSats)} in wallet`}>
              {formatSats(walletBalanceSats)}
            </span>
          ) : null}
        </NavLink>
      ))}
    </>
  )
}

function BrandLink({ onClick }: { onClick?: () => void }) {
  return (
    <NavLink to="/" className="sidebar-brand landing-brand" onClick={onClick} aria-label="₿Fire home">
      <BrandMark />
      <Wordmark />
    </NavLink>
  )
}

function SidebarFooter({ theme }: { theme: 'dark' | 'light' }) {
  return (
    <div className="sidebar-footer">
      <ThemeSwitcher />
      <p className="sidebar-note">
        <strong>{theme === 'dark' ? 'Night watch' : 'Shelter at the post'}</strong>
        <span>
          {theme === 'dark'
            ? 'Same shelter, lit by the hearth.'
            : 'Both sides lock a refundable deposit before the trade.'}
        </span>
      </p>
    </div>
  )
}

export function Shell() {
  const { inspectorOpen, theme, unreadTradeCount, onboardingNeeded, setupToast, dismissSetupToast, listings, sandbox, arkStatus } =
    useAppState()
  const walletBalanceSats =
    !sandbox && hasWithdrawableWalletBalance(arkStatus?.balanceSats) ? (arkStatus?.balanceSats ?? null) : null
  const location = useLocation()
  const onWelcome = location.pathname === '/welcome'
  const landing = location.pathname === '/' || location.pathname === '/tutorial'
  const [menuOpen, setMenuOpen] = useState(false)
  const itemId = location.pathname.startsWith('/item/') ? decodeURIComponent(location.pathname.slice('/item/'.length)) : ''
  const openListing = itemId ? findListingByShareId(listings, itemId) : undefined
  const title = openListing && isBtcListing(openListing) ? 'BTC offer' : viewTitleForPath(location.pathname)
  const sellAction =
    openListing && isBtcListing(openListing) ? { to: '/btc/new', label: '+ Offer' } : sellActionForPath(location.pathname)
  const openToAll = isPublicBrowsePath(location.pathname) || (sandbox && isPracticePath(location.pathname))
  const gateToWelcome = onboardingNeeded && !onWelcome && !openToAll

  useEffect(() => {
    window.scrollTo(0, 0)
    setMenuOpen(false)
  }, [location.pathname])

  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'light' ? '#F3F0EA' : '#141210')
  }, [theme])

  useEffect(() => {
    if (!menuOpen) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])

  return (
    <div className={`${inspectorOpen ? 'app-shell inspector-open' : 'app-shell'}${landing ? ' landing-shell' : ''}`}>
      {landing ? null : (
        <aside className="sidebar" aria-label="Main">
          <BrandLink />
          <nav className="sidebar-nav">
            <NavItems unreadTradeCount={unreadTradeCount} walletBalanceSats={walletBalanceSats} />
          </nav>
          <SidebarFooter theme={theme} />
        </aside>
      )}

      <div className="app-main">
        <div className="chrome">
          {landing ? null : <ModeBanner />}
          {landing ? null : <SettledBalanceBanner />}
          {landing ? (
            <header className="landing-top">
              <BrandLink />
              <nav className="landing-nav" aria-label="Landing">
                <NavLink to="/about">About</NavLink>
                <NavLink to="/docs">Docs</NavLink>
                <NavLink to="/listings">Listings</NavLink>
                <NavLink to="/btc">Buy/Sell BTC</NavLink>
              </nav>
              <button
                type="button"
                className="menu-button tap landing-menu"
                aria-label="Open menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(true)}
              >
                Menu
              </button>
            </header>
          ) : (
            <header className="topbar">
              <button
                type="button"
                className="menu-button tap"
                aria-label="Open menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(true)}
              >
                Menu
              </button>
              <BrandLink />
              <div className="topbar-title">
                <strong>{title}</strong>
              </div>
              <NavLink to={sellAction.to} className="topbar-sell tap">
                {sellAction.label}
              </NavLink>
            </header>
          )}
        </div>

        <main className="page">
          {gateToWelcome ? <Navigate to="/welcome" replace /> : null}
          {setupToast ? (
            <div className="trade-toast" role="status">
              <p>{setupToast}</p>
              <button type="button" className="ghost tap" onClick={dismissSetupToast}>
                Dismiss
              </button>
            </div>
          ) : null}
          <TradeToast />
          <Outlet />
          <ActionToast />
        </main>
      </div>

      {menuOpen ? (
        <>
          <button type="button" className="drawer-backdrop" aria-label="Close menu" onClick={() => setMenuOpen(false)} />
          <div className="drawer" role="dialog" aria-modal="true" aria-label="Main menu">
            <header>
              <span className="drawer-brand">
                <BrandMark />
                <Wordmark />
              </span>
              <button type="button" className="ghost tap" onClick={() => setMenuOpen(false)}>
                Close
              </button>
            </header>
            <nav className="drawer-nav">
              <NavItems
                unreadTradeCount={unreadTradeCount}
                walletBalanceSats={walletBalanceSats}
                onNavigate={() => setMenuOpen(false)}
              />
            </nav>
            <SidebarFooter theme={theme} />
          </div>
        </>
      ) : null}

      <TimerWatcher />
      {inspectorOpen ? <Inspector /> : null}
    </div>
  )
}
