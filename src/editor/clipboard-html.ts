/**
 * The HTML other apps put on the clipboard, brought to the elements a web page
 * would use, so that `html-to-blocks.ts` reads one form of each thing.
 */

import { isOneEmoji } from '@/lib/page-icons'

/** A checkbox at the start of `item`, ticked or not. */
function giveCheckbox(item: Element, checked: boolean): void {
  const box = item.ownerDocument.createElement('input')
  box.setAttribute('type', 'checkbox')
  box.toggleAttribute('checked', checked)
  item.prepend(box)
}

/**
 * Each task's checkbox as the first thing in its item: Notion writes `[ ] ` as
 * text, Google Docs a picture, and others put the input inside a paragraph or a
 * label.
 */
function placeCheckboxes(body: ParentNode): void {
  for (const item of body.querySelectorAll('li')) {
    const typed = item.firstChild
    const marker =
      typed?.nodeType === Node.TEXT_NODE && /^\s*\[([ x])\]\s/i.exec(typed.nodeValue ?? '')
    const box = item.querySelector('input[type="checkbox"]')
    if (typed && marker) {
      typed.nodeValue = (typed.nodeValue as string).slice(marker[0].length)
      giveCheckbox(item, marker[1] !== ' ')
    } else if (item.getAttribute('role') === 'checkbox') {
      item.querySelector(':scope > img')?.remove()
      giveCheckbox(item, item.getAttribute('aria-checked') === 'true')
    } else if (box?.closest('li') === item) item.prepend(box)
  }
}

/** Google Docs writes bold, italics, lines and highlights as the style of a `<span>`. */
function markStyledSpans(body: ParentNode): void {
  if (body.querySelector('[id^="docs-internal-guid"]') === null) return
  for (const span of body.querySelectorAll<HTMLElement>('span[style]')) {
    const { fontWeight, fontStyle, textDecoration, backgroundColor } = span.style
    const bold = Number(fontWeight) >= 600 && span.closest('h1, h2, h3, h4, h5, h6') === null
    const tags = [
      bold && 'b',
      fontStyle === 'italic' && 'i',
      textDecoration.includes('line-through') && 's',
      textDecoration.includes('underline') && 'u',
      !['', 'transparent', 'rgb(255, 255, 255)'].includes(backgroundColor) && 'mark',
    ]
    for (const tag of tags) {
      if (tag === false) continue
      const mark = span.ownerDocument.createElement(tag)
      mark.append(...span.childNodes)
      span.append(mark)
    }
  }
}

/** Word writes a highlight as the style of a `<span>`. */
function markWordHighlights(body: ParentNode): void {
  for (const span of body.querySelectorAll('span[style*="mso-highlight"]')) {
    const mark = span.ownerDocument.createElement('mark')
    mark.append(...span.childNodes)
    span.append(mark)
  }
}

/**
 * KaTeX draws a formula twice, for the eye and for a screen reader, which can hold its LaTeX. That is
 * kept where the copy has it (`data-latex`, which `createInlineTurndown` writes), else the second.
 */
function keepFormulasOnce(body: ParentNode): void {
  for (const formula of body.querySelectorAll('.katex')) {
    const latex = formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent
    formula.querySelector('.katex-html')?.remove()
    if (!latex?.trim()) continue
    const source = formula.ownerDocument.createElement('span')
    source.dataset['latex'] = formula.closest('.katex-display') === null ? 'inline' : 'display'
    source.textContent = latex.trim()
    formula.replaceWith(source)
  }
}

/** Word writes a list item as a paragraph holding its marker as text and, in its style, its level. */
function listWordParagraphs(body: ParentNode): void {
  /** The lists open, the outermost first, each with its Word level: a copy can start or skip levels. */
  let open: { list: Element; level: number }[] = []
  let previous: Element | null = null
  for (const paragraph of body.querySelectorAll('p[style*="mso-list"]')) {
    const level = Number(
      /mso-list:[^;]*\blevel(\d+)/.exec(paragraph.getAttribute('style') ?? '')?.[1],
    )
    const marker = paragraph.querySelector('span[style*="Ignore"]')
    if (!level || marker === null) continue
    const tag = /^\s*\w+[.)]/.test(marker.textContent) ? 'OL' : 'UL'
    marker.remove()
    if (previous === null || paragraph.previousElementSibling !== previous) open = []
    open = open.filter((o) => o.level < level || (o.level === level && o.list.tagName === tag))
    if (open.at(-1)?.level !== level) {
      const list = paragraph.ownerDocument.createElement(tag)
      const item = open.at(-1)?.list.lastElementChild
      if (item) item.append(list)
      else paragraph.before(list)
      open.push({ list, level })
    }
    const item = paragraph.ownerDocument.createElement('li')
    item.append(...paragraph.childNodes)
    open.at(-1)?.list.append(item)
    previous = open[0]?.list ?? null
    paragraph.remove()
  }
}

/**
 * VS Code writes code as a `<div>` for each line, a `<br>` for an empty one, in a `<div>` of its
 * own font; one line of it is words, to go into a line of text.
 */
function giveCodeBlocks(body: ParentNode): void {
  for (const code of body.querySelectorAll<HTMLElement>('div[style]')) {
    const { whiteSpace, fontFamily } = code.style
    const lines = [...code.children].filter((line) => line.textContent.trim() !== '')
    if (whiteSpace !== 'pre' || !fontFamily.includes('monospace') || lines.length < 2) continue
    const pre = code.ownerDocument.createElement('pre')
    pre.append(...code.childNodes)
    code.replaceWith(pre)
  }
}

/** JetBrains and Slack break the lines of code with `<br>`, VS Code and others put each in a `<div>`. */
function breakCodeLines(body: ParentNode): void {
  for (const br of body.querySelectorAll('pre br')) br.replaceWith('\n')
  // The innermost first, whose line break is that of the one around it too.
  for (const line of [...body.querySelectorAll('pre div')].toReversed()) {
    if (!line.textContent.endsWith('\n')) line.append('\n')
  }
}

/**
 * JetBrains writes one line of code as a `<pre>` too: words, as VS Code's is. Its size in points
 * tells it from a web page's, which a browser copies in pixels.
 */
function unwrapOneLine(body: ParentNode): void {
  for (const pre of body.querySelectorAll('pre')) {
    if (!pre.style.fontSize.endsWith('pt') || pre.textContent.trim().includes('\n')) continue
    const line = pre.ownerDocument.createElement('div')
    line.append(...pre.childNodes)
    pre.replaceWith(line)
  }
}

/** The emoji whose code points name the picture at `src`, as Slack names them. */
function emojiAt(src: string): string {
  const points = /\/([\da-f]{2,5}(?:-[\da-f]{2,5})*)(?:@2x)?\.png$/.exec(src)?.[1]?.split('-') ?? []
  return String.fromCodePoint(...points.map((point) => Number.parseInt(point, 16)))
}

/**
 * Mail and chat write an emoji as a picture whose alternative text is the emoji or, in Slack, its
 * `:name:`, which stays for one of a team's own.
 */
function giveEmoji(body: ParentNode): void {
  for (const img of body.querySelectorAll('img[alt]')) {
    const alt = img.getAttribute('alt') as string
    const named = /^(?::[^\s:]+:)+$/.test(alt)
    const emoji = named ? emojiAt(img.getAttribute('src') ?? '') : alt
    if (isOneEmoji(emoji)) img.replaceWith(emoji)
    else if (named) img.replaceWith(alt)
  }
}

/** A spreadsheet writes the one cell copied as a table of it: its words, to go into a line of text. */
function unwrapOnlyCell(body: ParentNode): void {
  for (const table of body.querySelectorAll('table')) {
    const [only, more] = table.querySelectorAll('td, th')
    if (only === undefined || more !== undefined) continue
    const cell = table.ownerDocument.createElement('div')
    cell.append(...only.childNodes)
    table.replaceWith(cell)
  }
}

/** Bring `body`, what another app copied, to a web page's elements, in place. */
export function normalizeClipboardHtml(body: ParentNode): void {
  listWordParagraphs(body)
  markStyledSpans(body)
  markWordHighlights(body)
  keepFormulasOnce(body)
  placeCheckboxes(body)
  giveCodeBlocks(body)
  breakCodeLines(body)
  unwrapOneLine(body)
  giveEmoji(body)
  unwrapOnlyCell(body)
}

/**
 * Parse a clipboard HTML string and return its `body` iff it is "usable" —
 * after stripping tags it carries some visible text AND it actually contains
 * at least one HTML tag (a `text/html` that is really just escaped plain
 * text has no element children and is better handled by the plain-text
 * path). Browsers commonly wrap a copied fragment in
 * `<html><body><!--StartFragment-->…<!--EndFragment--></body></html>`, so the
 * wrapper alone (no inner text) is correctly rejected. Returns `null` when
 * unusable or unavailable (no `DOMParser`).
 *
 * The single parse point for the whole paste path: `handlePaste`
 * calls this ONCE to both decide usability and obtain the `body` it threads
 * into `convertAndInsert`, so the identical clipboard string is DOM-parsed
 * once, and the blocking half happens on the main thread only once before
 * `handlePaste` can return.
 *
 * A `null` return IS `handlePaste`'s "not usable" answer — the handler returns
 * false and the paste falls through to the plain-text path — so the usability
 * assertions belong here and nowhere else. A host with no
 * `DOMParser` gets `null` too, so the browser's default paste runs there;
 * every environment this app ships to has one.
 *
 * @internal Exported for testing.
 */
export function parseUsableHtmlBody(html: string): HTMLElement | null {
  if (html === '' || typeof DOMParser === 'undefined') return null
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  if (body.querySelector('*') === null) return null
  if (body.textContent.trim().length === 0) return null
  return body
}
