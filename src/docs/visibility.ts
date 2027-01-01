import { v03TradesEnabled } from '../lib/v03Trades'
import { DOC_ENTRIES, type DocEntry } from './catalog'
import { DOC_PAGES_CONTENT } from './content'
import { DOC_GLOSSARY } from './glossary'
import type { DocPageContent, GlossaryTerm } from './types'

export function docsV03On(override?: boolean): boolean {
  return override ?? v03TradesEnabled()
}

export function visibleDocPages(v03 = docsV03On()): DocPageContent[] {
  return DOC_PAGES_CONTENT.map((page) => ({
    ...page,
    kicker: v03 && page.slug === '' ? 'Bondfire protocol · v0.3' : page.kicker,
    sections: page.sections.filter((section) => v03 || !section.v03),
  }))
}

export function visibleDocPage(slug: string | undefined, v03 = docsV03On()): DocPageContent | undefined {
  const key = (slug ?? '').trim()
  return visibleDocPages(v03).find((page) => page.slug === key)
}

export function visibleGlossary(v03 = docsV03On()): GlossaryTerm[] {
  return DOC_GLOSSARY.filter((term) => v03 || !term.v03)
}

export function visibleDocEntries(v03 = docsV03On()): DocEntry[] {
  if (!v03) return DOC_ENTRIES
  return DOC_ENTRIES.map((entry) => {
    if (entry.slug === 'trading') {
      return {
        ...entry,
        summary: 'Review my offer, lock together, pay the seller, change terms, add money, refund, and save a copy.',
        keywords: [...entry.keywords, 'v0.3', 'Review my offer', 'I need something changed', 'Save a copy', 'add money'],
      }
    }
    if (entry.slug === 'live') {
      return {
        ...entry,
        keywords: [...entry.keywords, 'v0.3', 'Copies and restore', 'Trade notifications'],
      }
    }
    if (entry.slug === 'faq') {
      return {
        ...entry,
        keywords: [...entry.keywords, 'v0.3 trades', 'No action needed', 'Find my trades online'],
      }
    }
    return entry
  })
}
