import { visibleDocEntries, visibleDocPages, visibleGlossary, docsV03On } from './visibility'
import { plainText } from './markup'
import type { DocBlock, DocPageContent, DocSection } from './types'

export interface SearchRecord {
  id: string
  path: string
  href: string
  pageTitle: string
  sectionId: string
  sectionHeading: string
  kind: 'page' | 'section' | 'faq' | 'glossary' | 'nip'
  text: string
  nips: string[]
  glossary: string[]
}

export interface SearchHit {
  record: SearchRecord
  score: number
  snippet: string
}

function blockText(block: DocBlock): string {
  if (block.type === 'p' || block.type === 'h3') return plainText(block.text)
  if (block.type === 'ul' || block.type === 'ol') return block.items.map(plainText).join(' ')
  if (block.type === 'table') return [...block.headers, ...block.rows.flat()].map(plainText).join(' ')
  return ''
}

function sectionText(section: DocSection): string {
  return [section.heading, ...section.blocks.map(blockText), ...(section.nips ?? []), ...(section.glossary ?? [])]
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function pagePath(slug: string): string {
  return slug ? `/docs/${slug}` : '/docs'
}

export function buildSearchIndex(v03 = docsV03On()): SearchRecord[] {
  const records: SearchRecord[] = []
  const pages = visibleDocPages(v03)
  const entries = visibleDocEntries(v03)
  const glossary = visibleGlossary(v03)

  for (const page of pages) {
    const entry = entries.find((item) => item.slug === page.slug)
    const path = pagePath(page.slug)
    const lede = page.lede.map(blockText).join(' ')
    records.push({
      id: `page:${page.slug || 'overview'}`,
      path,
      href: path,
      pageTitle: page.title,
      sectionId: '',
      sectionHeading: page.title,
      kind: 'page',
      text: [page.title, page.kicker, lede, entry?.summary ?? '', ...(entry?.keywords ?? [])].join(' '),
      nips: [],
      glossary: [],
    })

    for (const section of page.sections) {
      records.push({
        id: `section:${page.slug || 'overview'}:${section.id}`,
        path,
        href: `${path}#${section.id}`,
        pageTitle: page.title,
        sectionId: section.id,
        sectionHeading: section.heading,
        kind: section.faq ? 'faq' : 'section',
        text: sectionText(section),
        nips: section.nips ?? [],
        glossary: section.glossary ?? [],
      })

      for (const nip of section.nips ?? []) {
        records.push({
          id: `nip:${page.slug || 'overview'}:${section.id}:${nip}`,
          path,
          href: `${path}#${section.id}`,
          pageTitle: page.title,
          sectionId: section.id,
          sectionHeading: section.heading,
          kind: 'nip',
          text: `${nip} ${nip.replace('-', '')} ${section.heading} ${sectionText(section)}`,
          nips: [nip],
          glossary: [],
        })
      }
    }
  }

  for (const term of glossary) {
    const page = pages.find((item) => pagePath(item.slug) === term.path)
    const section = page?.sections.find((item) => item.id === term.sectionId)
    records.push({
      id: `glossary:${term.term}`,
      path: term.path,
      href: `${term.path}#${term.sectionId}`,
      pageTitle: entries.find((entry) => entry.path === term.path)?.title ?? term.path,
      sectionId: term.sectionId,
      sectionHeading: section?.heading ?? term.term,
      kind: 'glossary',
      text: [term.term, ...term.aliases, term.definition, section?.heading ?? ''].join(' '),
      nips: term.term.startsWith('NIP-') ? [term.term] : [],
      glossary: [term.term, ...term.aliases],
    })
  }

  return records
}

export const DOC_SEARCH_INDEX = buildSearchIndex(false)

export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function queryTokens(query: string): string[] {
  return normalizeQuery(query)
    .split(/[^a-z0-9+./$@_-]+/i)
    .map((token) => token.replace(/^\$/, ''))
    .filter((token) => token.length > 0)
}

function includesToken(haystack: string, token: string): boolean {
  return haystack.toLowerCase().includes(token)
}

function scoreRecord(record: SearchRecord, query: string, tokens: string[]): number {
  const haystack = record.text.toLowerCase()
  if (!tokens.every((token) => includesToken(haystack, token) || includesToken(record.sectionHeading, token) || includesToken(record.pageTitle, token))) {
    const joined = `${record.pageTitle} ${record.sectionHeading} ${record.text} ${record.nips.join(' ')} ${record.glossary.join(' ')}`.toLowerCase()
    if (!tokens.every((token) => joined.includes(token))) return 0
  }

  let score = 0
  const title = record.pageTitle.toLowerCase()
  const heading = record.sectionHeading.toLowerCase()
  const nips = record.nips.map((nip) => nip.toLowerCase())
  const glossary = record.glossary.map((term) => term.toLowerCase())

  if (title === query || heading === query) score += 80
  if (title.includes(query)) score += 36
  if (heading.includes(query)) score += 42
  if (nips.some((nip) => nip === query || nip.replace('-', '') === query.replace('-', ''))) score += 70
  if (glossary.some((term) => term === query || term.includes(query))) score += 48
  if (haystack.includes(query)) score += 18

  for (const token of tokens) {
    if (heading.includes(token)) score += 12
    if (title.includes(token)) score += 8
    if (nips.some((nip) => nip.includes(token))) score += 16
    if (glossary.some((term) => term.includes(token))) score += 10
    if (haystack.includes(token)) score += 3
  }

  if (record.kind === 'faq' && heading.includes(query)) score += 10
  if (record.kind === 'glossary') score += 6
  if (record.kind === 'nip') score += 8
  if (record.kind === 'page') score += 2
  return score
}

export function snippetAround(text: string, query: string, radius = 72): string {
  const plain = text.replace(/\s+/g, ' ').trim()
  const needle = normalizeQuery(query)
  const index = plain.toLowerCase().indexOf(needle)
  if (index < 0) {
    const token = queryTokens(query)[0]
    const tokenIndex = token ? plain.toLowerCase().indexOf(token) : -1
    if (tokenIndex < 0) return plain.slice(0, radius * 2)
    const start = Math.max(0, tokenIndex - radius)
    const end = Math.min(plain.length, tokenIndex + token.length + radius)
    return `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`
  }
  const start = Math.max(0, index - radius)
  const end = Math.min(plain.length, index + needle.length + radius)
  return `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`
}

export function searchDocs(query: string, limit = 12, v03 = docsV03On()): SearchHit[] {
  const normalized = normalizeQuery(query)
  const tokens = queryTokens(query)
  if (!normalized || tokens.length === 0) return []

  const ranked = buildSearchIndex(v03).map((record) => ({
    record,
    score: scoreRecord(record, normalized, tokens),
    snippet: snippetAround(record.text, normalized),
  }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.record.sectionHeading.localeCompare(b.record.sectionHeading))

  const seen = new Set<string>()
  const unique: SearchHit[] = []
  for (const hit of ranked) {
    const key = hit.record.href
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(hit)
    if (unique.length >= limit) break
  }
  return unique
}

export function highlightSnippet(snippet: string, query: string): Array<{ text: string; match: boolean }> {
  const tokens = [...new Set([normalizeQuery(query), ...queryTokens(query)])].filter((token) => token.length > 1)
  if (!tokens.length) return [{ text: snippet, match: false }]
  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join('|')})`, 'ig')
  return snippet.split(pattern).filter(Boolean).map((part) => ({
    text: part,
    match: tokens.some((token) => part.toLowerCase() === token.toLowerCase()),
  }))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function pageContent(slug: string | undefined, v03 = docsV03On()): DocPageContent | undefined {
  const key = (slug ?? '').trim()
  return visibleDocPages(v03).find((page) => page.slug === key)
}
