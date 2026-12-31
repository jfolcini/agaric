/**
 * KatexMath — renders LaTeX math via KaTeX.
 *
 * Lazy-loaded (this whole module, KaTeX itself, and KaTeX's CSS are pulled in
 * only when a math node is shown) so the ~250 kB KaTeX library stays OUT of the
 * editor/index chunk and off the first-paint critical path. Mirrors the
 * MermaidDiagram lazy pattern.
 *
 * Invalid LaTeX is drawn with `throwOnError: false`, the offending source in the
 * error colour; a display equation says what is wrong with it below.
 */

// Importing the CSS here (not in a top-level entry) keeps it in the lazy chunk's
// asset graph so it loads alongside KaTeX, never on first paint.
import 'katex/dist/katex.min.css'
import katex from 'katex'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { DiagramViewer } from '@/components/rendering/DiagramViewer'
import { SCROLL_ONLY_WHEN_WIDER, ScrollArea } from '@/components/ui/scroll-area'

export interface KatexMathProps {
  /** Raw LaTeX source. */
  latex: string
  /** Display (block) mode vs inline mode. */
  display?: boolean
  /**
   * Display mode only: add the Expand button and full-screen viewer.
   * Off where the equation already sits inside a button (the editor node view).
   */
  expandable?: boolean
}

export function KatexMath({
  latex,
  display = false,
  expandable = false,
}: KatexMathProps): React.ReactElement {
  const { t } = useTranslation()
  const { html, reason } = useMemo(() => {
    const options = { displayMode: display }
    try {
      return { html: katex.renderToString(latex, options), reason: null }
    } catch (err) {
      const why = err instanceof Error ? err.message.replace(/^KaTeX parse error: /, '') : null
      try {
        // Drawn all the same, with what KaTeX cannot read in the error colour.
        const drawn = katex.renderToString(latex, {
          ...options,
          throwOnError: false,
          // KaTeX writes this into an inline `style`, so a token reference follows the theme.
          errorColor: 'var(--alert-error-foreground)',
        })
        return { html: drawn, reason: why }
      } catch {
        // Defensive: KaTeX should not throw with throwOnError:false, but if it
        // ever does, degrade to the raw source rather than letting the editor
        // node view crash.
        return { html: null, reason: why }
      }
    }
  }, [latex, display])

  if (html === null) {
    return (
      <code className="katex-error-fallback text-alert-error-foreground" data-testid="katex-error">
        {latex}
      </code>
    )
  }

  if (!display) {
    return (
      <span
        data-testid="katex-inline"
        // KaTeX's larger type makes a line taller than one of text; a tall formula still
        // gets its height from KaTeX's struts. `!`, as its stylesheet is in no layer.
        className="katex-inline-wrapper [&_.katex]:leading-0!"
        // katex.renderToString from LaTeX source (no HTML passthrough); it is the
        // library's own sanitized markup, mirroring MermaidDiagram's SVG injection.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    )
  }

  // KaTeX keeps a display equation on one line (`white-space: nowrap`), so a
  // wide one must scroll rather than be clipped by the column.
  const equation = (
    <>
      <ScrollArea
        orientation="horizontal"
        className="katex-display-wrapper"
        viewportProps={SCROLL_ONLY_WHEN_WIDER}
      >
        <div
          data-testid="katex-block"
          className="text-center"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </ScrollArea>
      {reason !== null && (
        <p
          dir="ltr"
          className="px-12 pb-1 text-center text-xs wrap-anywhere text-muted-foreground"
          data-testid="katex-reason"
        >
          {reason}
        </p>
      )}
    </>
  )
  if (!expandable) return equation
  return (
    <div className="group/diagram relative">
      {equation}
      <DiagramViewer
        title={t('math.label')}
        source={latex}
        copyLabel={t('diagramViewer.copyLatex')}
      >
        <div className="px-4 text-3xl" dangerouslySetInnerHTML={{ __html: html }} />
      </DiagramViewer>
    </div>
  )
}
