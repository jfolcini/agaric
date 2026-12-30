/** A reference row's text; one that is a whole embed shows an icon and its target, not `{{embed …}}`. */

import { Blocks } from 'lucide-react'
import type React from 'react'

import { renderRichContent } from '@/components/RichContentRenderer'
import { EMBED_TOKEN_PREFIX, parseEmbedToken } from '@/lib/embed-token'

export function renderReferenceText(
  content: string,
  options: Parameters<typeof renderRichContent>[1],
): React.ReactNode {
  if (parseEmbedToken(content) === null) return renderRichContent(content, options)
  const target = content.trim().slice(EMBED_TOKEN_PREFIX.length, -2)
  return (
    <>
      <Blocks
        className="me-1 inline size-3.5 align-[-0.125em] text-muted-foreground"
        aria-hidden="true"
      />
      {renderRichContent(target.trim(), options)}
    </>
  )
}
