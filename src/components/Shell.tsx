import { useEffect, useState } from 'react'
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { APP_NAV, sellActionForPath, viewTitleForPath } from '../lib/nav'
import { isBtcListing } from '../lib/btcOffers'
import { findListingByShareId } from '../protocol/listing'
import { Inspector } from './Inspector'
import { ModeBanner } from './ModeBanner'
import { TimerWatcher } from './TimerWatcher'
import { TradeToast } from './TradeToast'

function NavItems({
  unreadTradeCount,
  onNavigate,
}: {
  unreadTradeCount: number
  onNavigate?: () => void
}) {
  return (
    <>
      {APP_NAV.map((link) => (
        <NavLink key={link.to} to={link.to} end={'end' in link ? link.end : false} onClick={onNavigate}>
          {link.label}
          {link.to === '/trades' && unreadTradeCount > 0 ? (
            <span className="nav-badge" aria-label={`${unreadTradeCount} unread trade updates`}>
              {unreadTradeCount}
            </span>
          ) : null}
        </NavLink>
      ))}
    </>
  )
}

export function Shell() {
  const { inspectorOpen, theme, unreadTradeCount, onboardingNeeded, setupToast, dismissSetupToast, listings } = useAppState()
  const location = useLocation()
  const onWelcome = location.pathname === '/welcome'
  const [menuOpen, setMenuOpen] = useState(false)
  const itemId = location.pathname.startsWith('/item/') ? decodeURIComponent(location.pathname.slice('/item/'.length)) : ''
  const openListing = itemId ? findListingByShareId(listings, itemId) : undefined
  const title = openListing && isBtcListing(openListing) ? 'BTC offer' : viewTitleForPath(location.pathname)
  const sellAction =
    openListing && isBtcListing(openListing) ? { to: '/btc/new', label: '+ Offer' } : sellActionForPath(location.pathname)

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
    <div className={inspectorOpen ? 'app-shell inspector-open' : 'app-shell'}>
      <aside className="sidebar" aria-label="Main">
        <NavLink to="/" className="sidebar-brand">
          <img className="mark" src="/brand-mark.svg" alt="" />
          <strong className="wordmark">
            B<i>Fire</i>
          </strong>
        </NavLink>
        <nav className="sidebar-nav">
          <NavItems unreadTradeCount={unreadTradeCount} />
        </nav>
        <p className="sidebar-note">
          <strong>{theme === 'dark' ? 'Night watch' : 'Shelter at the post'}</strong>
          <span>
            {theme === 'dark'
              ? 'Same shelter, lit by the hearth.'
              : 'Both sides lock a refundable deposit before the trade.'}
          </span>
        </p>
      </aside>

      <div className="app-main">
        <div className="chrome">
          <ModeBanner />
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
            <div className="topbar-title">
              <strong>{title}</strong>
              <span>BFire</span>
            </div>
            <NavLink to={sellAction.to} className="topbar-sell tap">
              {sellAction.label}
            </NavLink>
          </header>
        </div>

        <main className="page">
          {onboardingNeeded && !onWelcome ? <Navigate to="/welcome" replace /> : null}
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
        </main>
      </div>

      {menuOpen ? (
        <>
          <button type="button" className="drawer-backdrop" aria-label="Close menu" onClick={() => setMenuOpen(false)} />
          <div className="drawer" role="dialog" aria-modal="true" aria-label="Main menu">
            <header>
              <strong className="wordmark">
                B<i>Fire</i>
              </strong>
              <button type="button" className="ghost tap" onClick={() => setMenuOpen(false)}>
                Close
              </button>
            </header>
            <nav className="drawer-nav">
              <NavItems unreadTradeCount={unreadTradeCount} onNavigate={() => setMenuOpen(false)} />
            </nav>
            <p className="sidebar-note">
              <strong>{theme === 'dark' ? 'Night watch' : 'Shelter at the post'}</strong>
              <span>
                {theme === 'dark'
                  ? 'Same shelter, lit by the hearth.'
                  : 'Both sides lock a refundable deposit before the trade.'}
              </span>
            </p>
          </div>
        </>
      ) : null}

      <TimerWatcher />
      {inspectorOpen ? <Inspector /> : null}
    </div>
  )
}
