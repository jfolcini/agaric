/**
 * Turndown configuration for inline HTML → Agaric-Markdown conversion.
 *
 * Built on {@link createMarkdownTurndown}, the rule set the Evernote and Joplin
 * imports share, so the produced inline markdown round-trips through
 * `src/editor/markdown-parse/` unchanged: `**bold**`, `*italic*`, `` `code` ``,
 * `[text](url)` links and the GFM `strikethrough` plugin's `~~strike~~`.
 *
 * Security (the paste path has NO sanitizer and the HTML is UNTRUSTED):
 *   - `script` / `style` / `noscript` elements are removed (their text content
 *     must never leak into a block);
 *   - link hrefs are clamped to http(s), mailto and tel (`isLinkable`) — a
 *     `javascript:`/`data:`/other-scheme link is de-linked to its plain text;
 *   - image `src` is clamped to http(s) via the SAME `isValidHttpUrl` — an inline `<img>` with a `javascript:`/`data:`/other-scheme
 *     src is reduced to its alt text rather than emitting `![alt](badsrc)`.
 *
 * Only the lazy editors import this module; code of the main chunk loads it with
 * `import()`, so Turndown stays out of that chunk.
 */

import type TurndownService from 'turndown'
import { strikethrough } from 'turndown-plugin-gfm'

import { parseUsableHtmlBody } from '@/editor/clipboard-html'
import { isValidHttpUrl } from '@/editor/extensions/external-link'
import {
  htmlBodyToOutline,
  type InlineToMarkdown,
  type OutlineBlock,
  outlineToDocument,
} from '@/editor/html-to-blocks'
import { createMarkdownTurndown } from '@/lib/markdown-turndown'

/** Whether a pasted link keeps its address: that of a page, of a mailbox or a phone number. */
const isLinkable = (href: string): boolean => isValidHttpUrl(href) || /^(mailto|tel):/i.test(href)

/** `href` as a link's address is read: a bracket without its pair would end it, or never let it end. */
function linkAddress(href: string): string {
  let open = 0
  for (const char of href) {
    if (char === '(') open += 1
    if (char === ')') open -= 1
    if (open < 0) break
  }
  return open === 0 ? href : href.replaceAll('(', '%28').replaceAll(')', '%29')
}

/**
 * Build a Turndown service pinned to Agaric's markdown subset, with the paste
 * security guards applied, plus an {@link InlineToMarkdown} adapter that renders
 * a single element's inline content (used by the DOM walk).
 */
export function createInlineTurndown(): {
  service: TurndownService
  inline: InlineToMarkdown
} {
  const service = createMarkdownTurndown(strikethrough)

  // Strip executable / presentational elements entirely (untrusted HTML).
  service.remove(['script', 'style', 'noscript'])

  // Google Docs wraps what it copies in a `<b>` whose own style makes it plain.
  service.addRule('plainBold', {
    filter: (node) =>
      (node.nodeName === 'B' || node.nodeName === 'STRONG') &&
      ['normal', '400'].includes((node as HTMLElement).style.fontWeight),
    replacement: (content) => content,
  })

  // A formula's LaTeX (`keepFormulasOnce`); a digit first is braced, as `$2` reads as currency.
  service.addRule('formula', {
    filter: (node) => (node as HTMLElement).dataset?.['latex'] !== undefined,
    replacement: (_content, node) => {
      const latex = node.textContent.replace(/\s+/g, ' ')
      if ((node as HTMLElement).dataset['latex'] === 'display') return `$$${latex}$$`
      return /^\d/.test(latex) ? `\${${latex}}$` : `$${latex}$`
    },
  })

  // Clamp link hrefs to http(s), mailto and tel. Turndown's default anchor rule emits
  // `[text](href)` for any href; here another scheme (`javascript:`,
  // `data:`, `vbscript:`, …) or an empty href is de-linked to its inner text so
  // a malicious link can never round-trip into a block.
  service.addRule('safeLink', {
    filter: (node) =>
      node.nodeName === 'A' && Boolean((node as HTMLAnchorElement).getAttribute('href')),
    replacement: (content, node) => {
      const href = (node as HTMLAnchorElement).getAttribute('href') ?? ''
      return isLinkable(href) ? `[${content}](${linkAddress(href)})` : content
    },
  })

  // Clamp inline image `src` to http(s). Turndown's default
  // image rule emits `![alt](src)` for ANY src; an untrusted `javascript:` /
  // `data:` / other-scheme src must never round-trip into a block, so a
  // non-http(s) src is reduced to the bare alt text instead.
  service.addRule('safeImage', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as HTMLImageElement
      const src = el.getAttribute('src') ?? ''
      // Escape `]` and `\` in the alt text BEFORE interpolating into
      // `![alt](src)` — same as the block-level imageMarkdown(). Without this a
      // crafted alt like `](javascript:xss) ![fake` would break out of the alt
      // span and inject an image whose src bypasses isValidHttpUrl. Escaping is
      // applied to the alt-only fallback too so an unsafe-src image cannot
      // smuggle markdown (e.g. a `]`-based link) through its alt text.
      const alt = (el.getAttribute('alt') ?? '').replace(/([\\\]])/g, '\\$1')
      if (!isValidHttpUrl(src)) return alt
      return `![${alt}](${src})`
    },
  })

  const inline: InlineToMarkdown = (el) => service.turndown(el.innerHTML)

  return { service, inline }
}

/** The blocks `body`, as a web page writes it, holds. */
export const htmlToOutline = (body: ParentNode): OutlineBlock[] =>
  htmlBodyToOutline(body, createInlineTurndown().inline)

/** `body` as Document text. */
export const htmlToDocument = (body: ParentNode): string => outlineToDocument(htmlToOutline(body))

/** What HTML can hold that its plain text loses. */
const FORMATTED =
  'a[href], b, strong, i, em, s, del, u, mark, h1, h2, h3, h4, h5, h6, li, td, th, img, code'

/**
 * Clipboard `html` as Markdown for a field of Markdown source, with no line break after it; null
 * where the plain text beside it is what belongs there: words with no format, and code alone, which
 * can be Markdown copied from a code editor.
 */
export function markdownSource(html: string): string | null {
  const body = parseUsableHtmlBody(html)
  if (body === null) return null
  const blocks = htmlToOutline(body)
  const codeAlone = blocks.length === 1 && blocks[0]?.content.startsWith('```')
  if (codeAlone || body.querySelector(FORMATTED) === null) return null
  return outlineToDocument(blocks).trimEnd()
}
