import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { highlightSnippet, searchDocs } from './search'
import { useV03Trades } from '../lib/v03Trades'

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export function DocsSearch() {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const v03 = useV03Trades()
  const hits = useMemo(() => searchDocs(query, 12, v03), [query, v03])
  const showResults = open && query.trim().length > 0

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen(true)
        inputRef.current?.focus()
        inputRef.current?.select()
        return
      }
      if (event.key === '/' && !isTypingTarget(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        setOpen(true)
        inputRef.current?.focus()
        return
      }
      if (event.key === 'Escape') {
        if (query || open) {
          event.preventDefault()
          setQuery('')
          setOpen(false)
          setActive(0)
          inputRef.current?.blur()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, query])

  function go(href: string) {
    setOpen(false)
    setQuery('')
    navigate(href)
  }

  function onInputKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setActive((value) => Math.min(value + 1, Math.max(hits.length - 1, 0)))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((value) => Math.max(value - 1, 0))
    } else if (event.key === 'Enter' && hits[active]) {
      event.preventDefault()
      go(hits[active].record.href)
    }
  }

  return (
    <div className="docs-search-shell">
      <label className="docs-search docs-search-prominent">
        <span className="docs-search-label">
          Search documentation
          <kbd>⌘K</kbd>
          <kbd>/</kbd>
        </span>
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onInputKey}
          placeholder="Search listings, NIPs, Cash App, what3words, MCP…"
          autoCapitalize="none"
          autoCorrect="off"
          aria-autocomplete="list"
          aria-controls="docs-search-results"
          aria-expanded={showResults}
        />
      </label>
      {showResults ? (
        <div className="docs-search-results" id="docs-search-results" role="listbox" aria-label="Search results">
          {hits.length === 0 ? <p className="muted">No matching sections.</p> : null}
          {hits.map((hit, index) => (
            <Link
              key={hit.record.id}
              to={hit.record.href}
              role="option"
              aria-selected={index === active}
              className={index === active ? 'docs-search-hit on' : 'docs-search-hit'}
              onClick={() => {
                setOpen(false)
                setQuery('')
              }}
            >
              <span className="docs-search-hit-page">{hit.record.pageTitle}</span>
              <strong>{hit.record.sectionHeading}</strong>
              <span className="docs-search-snippet">
                {highlightSnippet(hit.snippet, query).map((part, partIndex) =>
                  part.match ? <mark key={partIndex}>{part.text}</mark> : <span key={partIndex}>{part.text}</span>,
                )}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  )
}
