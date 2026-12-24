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
  const { advanced, inspectorOpen } = useAppState()
  const location = useLocation()

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [location.pathname])

  return (
    <div className={advanced && inspectorOpen ? 'app-shell inspector-open' : 'app-shell'}>
      <header className="topbar">
        <NavLink to="/" className="brand">
          <span className="mark" aria-hidden="true" />
          <span>
            <strong>BFire</strong>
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
