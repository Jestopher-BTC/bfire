import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

const TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g

export function renderInline(text: string): ReactNode[] {
  const parts = text.split(TOKEN).filter((part) => part.length > 0)
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={index}>{part.slice(1, -1)}</code>
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
    if (link) {
      const href = link[2]
      if (href.startsWith('/')) {
        return (
          <Link key={index} to={href}>
            {link[1]}
          </Link>
        )
      }
      return (
        <a key={index} href={href} target="_blank" rel="noreferrer">
          {link[1]}
        </a>
      )
    }
    return <span key={index}>{part}</span>
  })
}

export function plainText(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
}
