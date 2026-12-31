/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  readonly VITE_ARKADE_NETWORK?: string
  readonly VITE_ARKADE_MODE?: string
  readonly VITE_ARKADE_DEMO?: string
  readonly VITE_DIAG_ENDPOINT?: string
  readonly VITE_BFIRE_MAINTAINER_FORFEIT?: string
  readonly VITE_BFIRE_MAINTAINER_FORFEIT_ARK?: string
  readonly VITE_BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS?: string
  readonly VITE_OPENSATS_FORFEIT_ARK?: string
  readonly VITE_BRINK_FORFEIT_ARK?: string
  readonly VITE_V03_WATCHER_URL?: string
}
