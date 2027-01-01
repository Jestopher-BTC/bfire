export type DocBlock =
  | { type: 'p'; text: string; muted?: boolean }
  | { type: 'h3'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'guides' }

export interface DocSection {
  id: string
  heading: string
  blocks: DocBlock[]
  nips?: string[]
  glossary?: string[]
  faq?: boolean
  /** Shown only when the v0.3 trades switch is on. */
  v03?: boolean
}

export interface DocPageContent {
  slug: string
  kicker: string
  title: string
  lede: DocBlock[]
  sections: DocSection[]
}

export interface GlossaryTerm {
  term: string
  aliases: string[]
  definition: string
  path: string
  sectionId: string
  /** Shown only when the v0.3 trades switch is on. */
  v03?: boolean
}
