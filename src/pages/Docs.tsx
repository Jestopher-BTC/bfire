import { useEffect, useMemo } from 'react'
import { Link, NavLink, useLocation, useParams } from 'react-router-dom'
import { DocArticle } from '../docs/DocArticle'
import { DocsSearch } from '../docs/DocsSearch'
import { docBySlug, groupedDocs } from '../docs/catalog'
import { pageContent } from '../docs/search'
import { visibleDocEntries } from '../docs/visibility'
import { useV03Trades } from '../lib/v03Trades'

function DocsNav() {
  const v03 = useV03Trades()
  const groups = useMemo(() => groupedDocs(visibleDocEntries(v03)), [v03])

  return (
    <nav className="docs-nav" aria-label="Documentation">
      {groups.map((group) => (
        <div key={group.section} className="docs-nav-group">
          <p className="docs-nav-heading">{group.section}</p>
          <ul>
            {group.items.map((entry) => (
              <li key={entry.path}>
                <NavLink to={entry.path} end={entry.slug === ''}>
                  {entry.navLabel}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

function useDocsHashScroll() {
  const location = useLocation()
  useEffect(() => {
    const id = location.hash.replace(/^#/, '')
    if (!id) return
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(id)
      if (!target) return
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [location.pathname, location.hash])
}

export function DocsPage() {
  const { slug } = useParams()
  const v03 = useV03Trades()
  const entry = docBySlug(slug)
  const page = pageContent(slug, v03)
  useDocsHashScroll()

  if (slug && !entry) {
    return (
      <section className="docs-shell">
        <DocsSearch />
        <div className="docs-layout">
          <DocsNav />
          <article className="docs-article stack">
            <p className="kicker">Docs</p>
            <h1>Guide not found</h1>
            <p>That documentation page is not in this hub. Open the overview or pick a guide from the index.</p>
            <Link className="primary tap" to="/docs">
              Back to documentation
            </Link>
          </article>
        </div>
      </section>
    )
  }

  return (
    <section className="docs-shell">
      <DocsSearch />
      <div className="docs-layout">
        <DocsNav />
        <article className="docs-article stack">{page ? <DocArticle page={page} /> : null}</article>
      </div>
    </section>
  )
}
