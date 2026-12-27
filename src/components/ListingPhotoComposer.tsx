import { useState } from 'react'
import { MAX_LISTING_PHOTOS } from '../protocol/constants'
import { isHttpsImageUrl, optimizeListingPhoto, remainingListingPhotoSlots } from '../lib/photo'
import { uploadBlobToBlossom } from '../nostr/blossom'
import type { Session } from '../types'
import { PhotoAttachActions } from './PhotoAttachActions'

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
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')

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
    }
  }

  return (
    <div className="photo-composer stack">
      <PhotoAttachActions
        disabled={busy || images.length >= MAX_LISTING_PHOTOS}
        onFiles={onFiles}
        groupLabel="Photos"
        cameraInputLabel="Take listing photo"
        libraryInputLabel="Choose listing photo(s)"
      />
      {progress ? <p className="muted">{progress}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {images.length ? (
        <ul className="photo-composer-list">
          {images.map((url, index) => (
            <li key={`${url}-${index}`} className="photo-composer-item">
              <img src={url} alt="" />
              {index === 0 ? <span className="photo-cover-badge">Cover</span> : null}
              <div className="photo-composer-actions">
                {index > 0 ? (
                  <button type="button" className="ghost tap" onClick={() => makeCover(index)}>
                    Make cover
                  </button>
                ) : null}
                <button type="button" className="ghost tap" onClick={() => remove(index)}>
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** For people who already host a photo somewhere else. */
export function PhotoLinkField({ images, onChange }: { images: string[]; onChange: (images: string[]) => void }) {
  const [urlDraft, setUrlDraft] = useState('')
  const [error, setError] = useState('')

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
    <div className="stack">
      <label>
        Add a photo by web link
        <input
          value={urlDraft}
          onChange={(event) => setUrlDraft(event.target.value)}
          placeholder="https://…"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
        />
      </label>
      {error ? <p className="error">{error}</p> : null}
      <button type="button" className="ghost tap" onClick={addUrl} disabled={!urlDraft.trim()}>
        Add photo link
      </button>
    </div>
  )
}
