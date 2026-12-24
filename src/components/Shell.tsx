import { useEffect } from 'react'
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { Inspector } from './Inspector'
import { ModeBanner } from './ModeBanner'
import { TimerWatcher } from './TimerWatcher'
import { TradeToast } from './TradeToast'

const links = [
  { to: '/', label: 'Home' },
  { to: '/sell', label: 'Sell' },
  { to: '/trades', label: 'My Trades' },
  { to: '/payout', label: 'Payout' },
]

export function Shell() {
  const { inspectorOpen, theme, unreadTradeCount, onboardingNeeded, setupToast, dismissSetupToast } = useAppState()
  const location = useLocation()
  const onWelcome = location.pathname === '/welcome'

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [location.pathname])

  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f6ead8' : '#0c0806')
  }, [theme])

  return (
    <div className={inspectorOpen ? 'app-shell inspector-open' : 'app-shell'}>
      <div className="chrome">
        <ModeBanner />
        <header className="topbar">
          <NavLink to="/" className="brand">
            <img className="mark" src="/brand-mark.svg" alt="" />
            <span>
              <strong className="wordmark">
                B<i>Fire</i>
              </strong>
              <em>Buy and sell with Bitcoin</em>
            </span>
          </NavLink>
          <nav className="desktop-nav">
            {links.map((link) => (
              <NavLink key={link.to} to={link.to} end={link.to === '/'}>
                {link.label}
                {link.to === '/trades' && unreadTradeCount > 0 ? (
                  <span className="nav-badge" aria-label={`${unreadTradeCount} unread trade updates`}>
                    {unreadTradeCount}
                  </span>
                ) : null}
              </NavLink>
            ))}
            <NavLink to="/settings">Settings</NavLink>
          </nav>
          <NavLink to="/settings" className="mobile-settings tap">
            Settings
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

      <nav className="bottom-nav">
        {links.map((link) => (
          <NavLink key={link.to} to={link.to} end={link.to === '/'}>
            {link.label}
            {link.to === '/trades' && unreadTradeCount > 0 ? (
              <span className="nav-badge" aria-label={`${unreadTradeCount} unread trade updates`}>
                {unreadTradeCount}
              </span>
            ) : null}
          </NavLink>
        ))}
      </nav>

      <TimerWatcher />
      {inspectorOpen ? <Inspector /> : null}
    </div>
  )
}
