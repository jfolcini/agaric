/**
 * The page title's right-click menu. The webview's own cannot be given a row, so this one stands in
 * for it with *Insert emoji…* and what the webview's has for text: cut, copy and paste. On touch the
 * webview's stays, since a hold there selects a word.
 */

import { ClipboardPaste, Copy, Scissors, Smile } from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { EmojiPickerDialog } from '@/components/EmojiPicker'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { useEmojiRecents } from '@/hooks/useEmojiRecents'
import { useIsTouch } from '@/hooks/useIsTouch'
import { readPlainText, writeText } from '@/lib/clipboard'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

type Row = 'cut' | 'copy' | 'paste' | 'insertEmoji'

const ICONS: Record<Row, React.ReactNode> = {
  cut: <Scissors />,
  copy: <Copy />,
  paste: <ClipboardPaste />,
  insertEmoji: <Smile />,
}

/** Offsets into the title's text. */
interface Selected {
  start: number
  end: number
}

/** What is selected in `el`, or its end when the selection is elsewhere. */
function selectedIn(el: HTMLElement): Selected {
  const selection = getSelection()
  const length = el.textContent.length
  if (!selection?.rangeCount || !el.contains(selection.anchorNode)) {
    return { start: length, end: length }
  }
  const range = selection.getRangeAt(0)
  const before = document.createRange()
  before.selectNodeContents(el)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  return { start, end: start + range.toString().length }
}

/** The DOM point `offset` characters into `el`'s text. */
function pointAt(el: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let left = offset
  let node = walker.nextNode() as Text | null
  while (node !== null && left > node.length) {
    left -= node.length
    node = walker.nextNode() as Text | null
  }
  return node === null ? [el, el.childNodes.length] : [node, left]
}

/** Type `text` over the title's selection, or delete it, as a key would: it fires `input` and Ctrl+Z undoes it. */
function edit(text: string): void {
  const selection = getSelection()
  if (selection?.rangeCount) {
    // WebKit undoes it with the words typed before, unless the selection was set anew.
    const range = selection.getRangeAt(0)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  // oxlint-disable-next-line typescript/no-deprecated -- the only way to edit a contentEditable that keeps the webview's own undo
  document.execCommand(text === '' ? 'delete' : 'insertText', false, text)
}

/** Type copied text over the title's selection. A title is one line; a picture copied has no text. */
export function pasteIntoTitle(text: string): void {
  const line = text.replace(/^[\r\n]+|[\r\n]+$/g, '').replace(/\s+/g, ' ')
  if (line !== '') edit(line)
}

export function PageTitleMenu({
  titleRef,
  children,
}: {
  titleRef: React.RefObject<HTMLDivElement | null>
  /** The title's text box. */
  children: React.ReactElement
}): React.ReactElement {
  const { t } = useTranslation()
  const touch = useIsTouch()
  const { push: pushEmojiRecent } = useEmojiRecents()
  const [selected, setSelected] = useState<Selected>({ start: 0, end: 0 })
  const [picking, setPicking] = useState(false)
  const picked = useRef<Row | null>(null)
  const emoji = useRef<string | null>(null)

  /** Give the title back the focus and the selection the menu took, from `start` on. */
  const restore = (start = selected.start): void => {
    const el = titleRef.current
    if (el === null) return
    el.focus()
    getSelection()?.setBaseAndExtent(...pointAt(el, start), ...pointAt(el, selected.end))
  }
  const run = async (row: Row): Promise<void> => {
    if (row === 'insertEmoji') {
      setPicking(true)
      return
    }
    try {
      if (row === 'paste') {
        pasteIntoTitle(await readPlainText())
        return
      }
      await writeText(titleRef.current?.textContent.slice(selected.start, selected.end) ?? '')
      if (row === 'cut') edit('')
    } catch (err) {
      logger.warn('PageTitleMenu', 'clipboard failed', { row }, err)
      notify.error(t('palette.copyFailed'))
    }
  }
  const labels: Record<Row, string> = {
    cut: t('pageHeader.cut'),
    copy: t('pageHeader.copy'),
    paste: t('pageHeader.paste'),
    insertEmoji: t('contextMenu.insertEmoji'),
  }
  const rows: Row[] =
    selected.start === selected.end
      ? ['paste', 'insertEmoji']
      : ['cut', 'copy', 'paste', 'insertEmoji']

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger
          asChild
          disabled={touch}
          onContextMenu={(e) => setSelected(selectedIn(e.currentTarget))}
        >
          {children}
        </ContextMenuTrigger>
        <ContextMenuContent
          data-editor-portal=""
          // Runs once the menu is gone, so the row has the title focused.
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            restore()
            if (picked.current !== null) void run(picked.current)
            picked.current = null
          }}
        >
          {rows.map((row) => (
            <ContextMenuItem
              key={row}
              onSelect={() => {
                picked.current = row
              }}
            >
              {ICONS[row]}
              {labels[row]}
            </ContextMenuItem>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      <EmojiPickerDialog
        open={picking}
        onOpenChange={() => {
          // The open dialog keeps the focus from the title.
          flushSync(() => setPicking(false))
          // After what is selected, never over it: a Mac's right-click selects the word under it.
          restore(emoji.current === null ? selected.start : selected.end)
          if (emoji.current !== null) edit(emoji.current)
          emoji.current = null
        }}
        onSelect={(char) => {
          pushEmojiRecent(char)
          emoji.current = char
        }}
      />
    </>
  )
}
