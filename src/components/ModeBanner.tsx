import { Link } from 'react-router-dom'
import { modeCopy } from '../lib/modeCopy'
import { ARKADE_NETWORK, networkLabelFor } from '../protocol/constants'
import { useAppState } from '../state/AppState'

/** Names a test network. Practice has its own banner, and Mainnet is the normal state. */
export function ModePill() {
  const { sandbox } = useAppState()
  const copy = modeCopy(sandbox)
  if (sandbox || ARKADE_NETWORK === 'bitcoin') return null
  return (
    <Link className="mode-pill" to="/settings#mode" title={copy.detail}>
      {networkLabelFor()}
    </Link>
  )
}
