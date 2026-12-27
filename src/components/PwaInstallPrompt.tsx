import { useEffect, useSyncExternalStore } from 'react'
import {
  dismissPwaInstall,
  getPwaInstallServerState,
  getPwaInstallState,
  listenForPwaInstall,
  promptPwaInstall,
  pwaInstallInstructions,
  subscribePwaInstall,
} from '../lib/pwaInstall'

export function PwaInstallPrompt() {
  const state = useSyncExternalStore(subscribePwaInstall, getPwaInstallState, getPwaInstallServerState)

  useEffect(() => {
    listenForPwaInstall()
  }, [])

  if (state.standalone || state.dismissed) return null

  return (
    <aside className="pwa-install" role="region" aria-label="Install BFire">
      <div className="pwa-install-copy">
        <p className="kicker">Install the app</p>
        <h2>Keep ₿Fire on your home screen</h2>
        <p>
          {state.canNativeInstall
            ? 'Install BFire for faster opens, trade alerts, and a full-screen market.'
            : pwaInstallInstructions(state.platform)}
        </p>
      </div>
      <div className="pwa-install-actions">
        {state.canNativeInstall ? (
          <button type="button" className="primary tap" onClick={() => void promptPwaInstall()}>
            Install BFire
          </button>
        ) : null}
        <button type="button" className="ghost tap" onClick={dismissPwaInstall}>
          Not now
        </button>
      </div>
    </aside>
  )
}
