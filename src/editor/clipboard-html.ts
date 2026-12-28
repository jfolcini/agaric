/**
 * The HTML other apps put on the clipboard, brought to the elements a web page
 * would use, so that `html-to-blocks.ts` reads one form of each thing.
 */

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

/** Google Docs writes bold, italics and strikethrough as the style of a `<span>`. */
function markStyledSpans(body: ParentNode): void {
  if (body.querySelector('[id^="docs-internal-guid"]') === null) return
  for (const span of body.querySelectorAll<HTMLElement>('span[style]')) {
    const { fontWeight, fontStyle, textDecoration } = span.style
    const bold = Number(fontWeight) >= 600 && span.closest('h1, h2, h3, h4, h5, h6') === null
    const tags = [
      bold && 'b',
      fontStyle === 'italic' && 'i',
      textDecoration.includes('line-through') && 's',
    ]
    for (const tag of tags) {
      if (tag === false) continue
      const mark = span.ownerDocument.createElement(tag)
      mark.append(...span.childNodes)
      span.append(mark)
    }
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

/** Bring `body`, what another app copied, to a web page's elements, in place. */
export function normalizeClipboardHtml(body: ParentNode): void {
  listWordParagraphs(body)
  markStyledSpans(body)
  placeCheckboxes(body)
}
