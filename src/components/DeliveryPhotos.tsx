import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MAX_DELIVERY_PHOTOS } from '../protocol/constants'
import {
  compressDeliveryPhoto,
  remainingDeliveryPhotoSlots,
  safeHandoffPhotos,
} from '../lib/deliveryPhoto'

export function DeliveryPhotoLightbox({
  photos,
  index,
  onClose,
  onIndex,
}: {
  photos: string[]
  index: number
  onClose: () => void
  onIndex: (index: number) => void
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const previouslyFocused = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const photo = photos[index]

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    previouslyFocused.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const node = dialogRef.current

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key === 'ArrowRight' && photos.length > 1) {
        event.preventDefault()
        onIndex((index + 1) % photos.length)
        return
      }
      if (event.key === 'ArrowLeft' && photos.length > 1) {
        event.preventDefault()
        onIndex((index - 1 + photos.length) % photos.length)
        return
      }
      if (event.key !== 'Tab' || !node) return
      const focusable = [...node.querySelectorAll<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])')].filter(
        (item) => !item.hasAttribute('disabled'),
      )
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      previouslyFocused.current?.focus()
    }
  }, [index, onIndex, photos.length])

  if (!photo) return null

  return createPortal(
    <div
      className="delivery-photo-lightbox-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current()
      }}
    >
      <div
        ref={dialogRef}
        className="delivery-photo-lightbox panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="delivery-photo-lightbox-header">
          <h2 id={titleId}>
            Delivery photo {index + 1} of {photos.length}
          </h2>
          <button ref={closeRef} type="button" className="ghost tap" onClick={onClose}>
            Close
          </button>
        </div>
        <img src={photo} alt={`Delivery photo ${index + 1} of ${photos.length}`} />
        {photos.length > 1 ? (
          <div className="delivery-photo-lightbox-nav">
            <button
              type="button"
              className="ghost tap"
              onClick={() => onIndex((index - 1 + photos.length) % photos.length)}
            >
              Previous photo
            </button>
            <button type="button" className="ghost tap" onClick={() => onIndex((index + 1) % photos.length)}>
              Next photo
            </button>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}

export function DeliveryPhotoGallery({
  photos,
  label = 'Delivery photos',
}: {
  photos: unknown
  label?: string
}) {
  const safe = safeHandoffPhotos(photos)
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  if (!safe.length) return null
  return (
    <div className="delivery-photos">
      <p className="muted">{label}</p>
      <ul className="delivery-photo-grid">
        {safe.map((photo, index) => (
          <li key={`${photo.slice(0, 32)}-${index}`}>
            <button
              type="button"
              className="delivery-photo-thumb tap"
              onClick={() => setOpenIndex(index)}
              aria-label={`Open delivery photo ${index + 1} of ${safe.length}`}
            >
              <img src={photo} alt={`Delivery photo ${index + 1} of ${safe.length}`} />
            </button>
          </li>
        ))}
      </ul>
      {openIndex !== null ? (
        <DeliveryPhotoLightbox
          photos={safe}
          index={openIndex}
          onClose={() => setOpenIndex(null)}
          onIndex={setOpenIndex}
        />
      ) : null}
    </div>
  )
}

export function DeliveryPhotoPicker({
  photos,
  onChange,
  disabled = false,
}: {
  photos: string[]
  onChange: (photos: string[]) => void
  disabled?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const safe = safeHandoffPhotos(photos)

  async function onFiles(fileList: FileList | null) {
    const files = [...(fileList ?? [])]
    if (!files.length) return
    const slots = remainingDeliveryPhotoSlots(safe.length)
    if (slots <= 0) {
      setError(`You can attach up to ${MAX_DELIVERY_PHOTOS} delivery photos.`)
      return
    }
    setBusy(true)
    setError('')
    const next = [...safe]
    try {
      const chosen = files.slice(0, slots)
      for (const file of chosen) {
        next.push(await compressDeliveryPhoto(file))
        onChange([...next])
      }
      if (files.length > slots) {
        setError(`Only ${MAX_DELIVERY_PHOTOS} delivery photos fit in this trade. Extra files were skipped.`)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read that photo.')
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <div className="delivery-photo-picker stack">
      <label>
        Delivery photo(s) (optional)
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          disabled={disabled || busy || safe.length >= MAX_DELIVERY_PHOTOS}
          onChange={(event) => void onFiles(event.target.files)}
        />
      </label>
      <p className="muted">Stays private inside this encrypted trade (up to 3 photos). Helps the buyer spot the drop-off.</p>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {safe.length ? (
        <ul className="delivery-photo-grid">
          {safe.map((photo, index) => (
            <li key={`${photo.slice(0, 32)}-${index}`} className="delivery-photo-preview">
              <img src={photo} alt={`Selected delivery photo ${index + 1} of ${safe.length}`} />
              <button
                type="button"
                className="ghost tap"
                disabled={disabled || busy}
                onClick={() => onChange(safe.filter((_, itemIndex) => itemIndex !== index))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
