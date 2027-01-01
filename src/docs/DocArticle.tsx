import { Link } from 'react-router-dom'
import { renderInline } from './markup'
import { visibleDocEntries } from './visibility'
import { useV03Trades } from '../lib/v03Trades'
import type { DocBlock, DocPageContent } from './types'

function GuideLinks() {
  const v03 = useV03Trades()
  return (
    <ul className="docs-guide-list">
      {visibleDocEntries(v03).filter((entry) => entry.slug).map((entry) => (
        <li key={entry.slug}>
          <Link to={entry.path}>
            <strong>{entry.title}</strong>
            <span>{entry.summary}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

function DocBlocks({ blocks }: { blocks: DocBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === 'p') {
          return (
            <p key={index} className={block.muted ? 'muted' : undefined}>
              {renderInline(block.text)}
            </p>
          )
        }
        if (block.type === 'h3') {
          return <h3 key={index}>{block.text}</h3>
        }
        if (block.type === 'ul') {
          return (
            <ul key={index}>
              {block.items.map((item) => (
                <li key={item}>{renderInline(item)}</li>
              ))}
            </ul>
          )
        }
        if (block.type === 'ol') {
          return (
            <ol key={index} className="how-list">
              {block.items.map((item) => (
                <li key={item}>{renderInline(item)}</li>
              ))}
            </ol>
          )
        }
        if (block.type === 'table') {
          return (
            <div key={index} className="docs-table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    {block.headers.map((header) => (
                      <th key={header}>{header}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row) => (
                    <tr key={row.join('|')}>
                      {row.map((cell) => (
                        <td key={cell}>{renderInline(cell)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (block.type === 'guides') {
          return <GuideLinks key={index} />
        }
        return null
      })}
    </>
  )
}

export function DocArticle({ page }: { page: DocPageContent }) {
  return (
    <>
      <p className="kicker">{page.kicker}</p>
      <h1>{page.title}</h1>
      <DocBlocks blocks={page.lede} />
      {page.sections.map((section) => (
        <article key={section.id} id={section.id} className="panel stack docs-section">
          <h2>{section.heading}</h2>
          <DocBlocks blocks={section.blocks} />
        </article>
      ))}
    </>
  )
}
