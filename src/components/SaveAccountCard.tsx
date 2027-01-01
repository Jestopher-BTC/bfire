import { useState } from 'react'
import { useCopyFeedback } from '../hooks/useCopyFeedback'
import { isRecoverySaved, markRecoverySaved } from '../lib/accountSaved'
import { RECOVERY_KEY_BACKUP_TIP } from '../lib/recoveryCopy'
import { ACCOUNT_LOGIN_NAME, offerToPasswordManager } from '../lib/passwordManager'
import { recoveryKeyFromSession } from '../nostr/localAccount'
import { useAppState } from '../state/AppState'

/** Asks for the one backup that matters, and goes away once the person has done it. */
export function SaveAccountCard() {
  const { session } = useAppState()
  const { copied, copy } = useCopyFeedback()
  const [shown, setShown] = useState(false)
  const [used, setUsed] = useState(false)
  const [saved, setSaved] = useState(() => isRecoverySaved(session?.pubkey))
  const recoveryKey = recoveryKeyFromSession(session)
  if (!recoveryKey || !session || saved) return null

  return (
    <article className="panel stack save-account" data-save-account="true">
      <h2>Save your account</h2>
      <p>If you lose this device, your recovery key is the only way back in. {RECOVERY_KEY_BACKUP_TIP}</p>
      <p>
        <strong>Never give it to anyone.</strong> BFire will never ask for it.
      </p>
      {/* A real sign-in form, so iPhone and other password managers offer to keep the key and fill it in later. */}
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          void offerToPasswordManager(recoveryKey).then((asked) => {
            if (asked) return setUsed(true)
            return copy(recoveryKey, 'Copied. Paste it into your password app.').then((ok) => ok && setUsed(true))
          })
        }}
      >
        <input className="visually-hidden" type="text" name="username" autoComplete="username" value={ACCOUNT_LOGIN_NAME} readOnly tabIndex={-1} aria-hidden="true" />
        <input
          className="mono"
          type={shown ? 'text' : 'password'}
          name="password"
          autoComplete="new-password"
          aria-label="Recovery key"
          value={recoveryKey}
          readOnly
        />
        <div className="hero-actions">
          <button type="submit" className="primary tap">
            {copied ? 'Copied ✓' : 'Save to my passwords'}
          </button>
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              setShown((value) => !value)
              setUsed(true)
            }}
          >
            {shown ? 'Hide it' : 'Show it'}
          </button>
        </div>
      </form>
      {used ? (
        <button
          type="button"
          className="quiet-link tap"
          onClick={() => {
            markRecoverySaved(session.pubkey)
            setSaved(true)
          }}
        >
          I saved it
        </button>
      ) : null}
    </article>
  )
}
