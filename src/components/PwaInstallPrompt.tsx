import { useEffect, useSyncExternalStore } from 'react'
import {
  dismissPwaInstall,
  getPwaInstallServerState,
  getPwaInstallState,
  listenForPwaInstall,
  promptPwaInstall,
  subscribePwaInstall,
} from '../lib/pwaInstall'

export function PwaInstallPrompt() {
  const state = useSyncExternalStore(subscribePwaInstall, getPwaInstallState, getPwaInstallServerState)

  useEffect(() => {
    listenForPwaInstall()
  }, [])

  // Only a one-tap install helps here. On an iPhone the installed app starts empty, so Welcome handles it before sign-up.
  if (state.standalone || state.dismissed || !state.canNativeInstall) return null

  return (
    <aside className="pwa-install" role="region" aria-label="Install BFire">
      <div className="pwa-install-copy">
        <h2>Keep ₿Fire on your home screen</h2>
        <p>
          Open it like any other app and get told about offers.
        </p>
      </div>
      <div className="pwa-install-actions">
        <button type="button" className="primary tap" onClick={() => void promptPwaInstall()}>
          Install BFire
        </button>
        <button type="button" className="ghost tap" onClick={dismissPwaInstall}>
          Not now
        </button>
      </div>
    </aside>
  )
}
