import { useRef, useState } from 'react'
import { MAX_LISTING_PHOTOS } from '../protocol/constants'
import { isHttpsImageUrl, optimizeListingPhoto, remainingListingPhotoSlots } from '../lib/photo'
import { uploadBlobToBlossom } from '../nostr/blossom'
import type { Session } from '../types'

export function ListingPhotoComposer({
  images,
  onChange,
  session,
  ensureSession,
}: {
  images: string[]
  onChange: (images: string[]) => void
  session: Session | null
  ensureSession: () => Promise<Session>
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [urlDraft, setUrlDraft] = useState('')

  function move(index: number, delta: number) {
    const next = [...images]
    const target = index + delta
    if (target < 0 || target >= next.length) return
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  function makeCover(index: number) {
    if (index <= 0) return
    const next = [...images]
    const [item] = next.splice(index, 1)
    next.unshift(item)
    onChange(next)
  }

  function remove(index: number) {
    onChange(images.filter((_, itemIndex) => itemIndex !== index))
  }

  async function onFiles(fileList: FileList | null) {
    const files = [...(fileList ?? [])]
    if (!files.length) return
    const slots = remainingListingPhotoSlots(images.length)
    if (slots <= 0) {
      setError(`You can add up to ${MAX_LISTING_PHOTOS} photos.`)
      return
    }
    setBusy(true)
    setError('')
    const next = [...images]
    try {
      const active = session ?? (await ensureSession())
      const chosen = files.slice(0, slots)
      for (let i = 0; i < chosen.length; i += 1) {
        const file = chosen[i]
        setProgress(`Uploading ${i + 1} of ${chosen.length}…`)
        const blob = await optimizeListingPhoto(file)
        const uploaded = await uploadBlobToBlossom({
          blob,
          session: active,
          onStatus: setProgress,
        })
        next.push(uploaded.url)
        onChange([...next])
      }
      if (files.length > slots) {
        setError(`Only ${MAX_LISTING_PHOTOS} photos fit on a listing. Extra files were skipped.`)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not upload that photo.')
    } finally {
      setBusy(false)
      setProgress('')
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  function addUrl() {
    const url = urlDraft.trim()
    if (!isHttpsImageUrl(url)) {
      setError('Paste an https:// image URL.')
      return
    }
    if (images.length >= MAX_LISTING_PHOTOS) {
      setError(`You can add up to ${MAX_LISTING_PHOTOS} photos.`)
      return
    }
    if (images.includes(url)) {
      setError('That photo is already on this listing.')
      return
    }
    setError('')
    onChange([...images, url])
    setUrlDraft('')
  }

  return (
    <div className="photo-composer stack">
      <label>
        Photos (optional, up to {MAX_LISTING_PHOTOS})
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/*"
          multiple
          disabled={busy || images.length >= MAX_LISTING_PHOTOS}
          onChange={(event) => void onFiles(event.target.files)}
        />
      </label>
      <p className="muted">JPEG, PNG, or WebP. We resize large photos and strip camera location data before upload.</p>
      {progress ? <p className="muted">{progress}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {images.length ? (
        <ul className="photo-composer-list">
          {images.map((url, index) => (
            <li key={`${url}-${index}`} className="photo-composer-item">
              <img src={url} alt="" />
              {index === 0 ? <span className="photo-cover-badge">Cover</span> : null}
              <div className="photo-composer-actions">
                <button type="button" className="ghost tap" onClick={() => makeCover(index)} disabled={index === 0}>
                  Make cover
                </button>
                <button type="button" className="ghost tap" onClick={() => move(index, -1)} disabled={index === 0} aria-label="Move photo left">
                  Left
                </button>
                <button
                  type="button"
                  className="ghost tap"
                  onClick={() => move(index, 1)}
                  disabled={index === images.length - 1}
                  aria-label="Move photo right"
                >
                  Right
                </button>
                <button type="button" className="ghost tap" onClick={() => remove(index)}>
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <details className="plain-details">
        <summary>Use a photo link instead</summary>
        <div className="stack">
      <label>
        Paste an https:// image URL
        <input
          value={urlDraft}
          onChange={(event) => setUrlDraft(event.target.value)}
          placeholder="https://…"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
        />
      </label>
      <button type="button" className="ghost tap" onClick={addUrl} disabled={busy}>
        Add photo URL
      </button>
        </div>
      </details>
    </div>
  )
}
