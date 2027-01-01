import { useState } from 'react'
import { LineIcon } from '../LineIcon'
import { useV03 } from './runtime'

export async function saveCopyFile(read: () => Promise<string>): Promise<void> {
  const url = URL.createObjectURL(new Blob([await read()], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'bfire-trades-copy.json'
  link.click()
  URL.revokeObjectURL(url)
}

/** Shows after the money locks, and after a change of the terms. One tap, and it goes away. */
export function SaveCopyCard() {
  const runtime = useV03()
  const [error, setError] = useState('')
  return (
    <section className="panel stack v03-save-copy" data-v03-save-copy="true">
      <div className="v03-fact"><LineIcon name="shield" /><p><strong>Save a copy of this trade.</strong> It helps you finish if this device is lost or BFire is erased from it.</p></div>
      <button
        type="button"
        className="ghost tap"
        disabled={!runtime.desk}
        onClick={() => {
          setError('')
          void saveCopyFile(runtime.saveBackup).catch(() => setError('The copy could not be saved. Try again.'))
        }}
      >
        Save a copy
      </button>
      {error ? <p className="error">{error}</p> : null}
    </section>
  )
}
