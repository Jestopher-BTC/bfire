import { NavLink, Outlet } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { Inspector } from './Inspector'

const links = [
  { to: '/', label: 'Market' },
  { to: '/sell', label: 'Sell' },
  { to: '/sandbox', label: 'Sandbox' },
  { to: '/wallet', label: 'Wallet' },
]

export function Shell() {
  const { theme, setTheme, sandbox, setSandbox, inspectorOpen, setInspectorOpen, session } = useAppState()

  return (
    <div className={inspectorOpen ? 'app-shell inspector-open' : 'app-shell'}>
      <header className="topbar">
        <NavLink to="/" className="brand">
          <span className="mark" aria-hidden="true" />
          <span>
            <strong>BFire</strong>
            <em>Bondfire escrow</em>
          </span>
        </NavLink>
        <nav className="desktop-nav">
          {links.map((link) => (
            <NavLink key={link.to} to={link.to} end={link.to === '/'}>
              {link.label}
            </NavLink>
          ))}
          <NavLink to="/about">Protocol</NavLink>
        </nav>
        <div className="top-actions">
          <button type="button" className={sandbox ? 'chip on' : 'chip'} onClick={() => setSandbox(!sandbox)}>
            {sandbox ? 'Sandbox on' : 'Live mode'}
          </button>
          <button type="button" className="chip" onClick={() => setInspectorOpen(!inspectorOpen)}>
            Inspector
          </button>
          <button type="button" className="chip" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          <NavLink to="/wallet" className="chip identity">
            {session ? session.lud16 : 'Sign in'}
          </NavLink>
        </div>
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

      <Inspector />
    </div>
  )
}
