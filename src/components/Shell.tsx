import { useEffect } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { Inspector } from './Inspector'
import { TimerWatcher } from './TimerWatcher'

const links = [
  { to: '/', label: 'Home' },
  { to: '/sell', label: 'Sell' },
  { to: '/trades', label: 'My Trades' },
  { to: '/payout', label: 'Payout' },
]

export function Shell() {
  const { advanced, inspectorOpen, theme } = useAppState()
  const location = useLocation()

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [location.pathname])

  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f6ead8' : '#0c0806')
  }, [theme])

  return (
    <div className={advanced && inspectorOpen ? 'app-shell inspector-open' : 'app-shell'}>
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
            </NavLink>
          ))}
        </nav>
      </header>

      <main className="page">
        <Outlet />
      </main>

      <nav className="bottom-nav">
        {links.map((link) => (
          <NavLink key={link.to} to={link.to} end={link.to === '/'}>
            {link.label}
          </NavLink>
        ))}
      </nav>

      <TimerWatcher />
      {advanced ? <Inspector /> : null}
    </div>
  )
}
