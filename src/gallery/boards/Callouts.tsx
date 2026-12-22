import type { ReactElement } from 'react'

import { renderRichContent } from '@/components/RichContentRenderer'

const BLOCKS = [
  ...['TIP', 'NOTE', 'INFO', 'WARNING', 'ERROR'].map(
    (kind) => `> [!${kind}] A title\n> And a line under it.`,
  ),
  '> A quote, which is not a callout.',
  'Plain, `code`, ==highlight==, ==🔴red==, ==🟢green==, ==🔵blue== and ==🟣purple==.',
]

/** The colours a note's own text brings along. */
export function Callouts(): ReactElement {
  return (
    <div
      className="grid max-w-full gap-4"
      style={{
        width: '56rem',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(20rem, 100%), 1fr))',
      }}
    >
      {BLOCKS.map((text) => (
        <div key={text} className="min-w-0">
          {renderRichContent(text, { interactive: false })}
        </div>
      ))}
    </div>
  )
}
