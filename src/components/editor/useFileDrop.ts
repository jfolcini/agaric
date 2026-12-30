/**
 * Files dropped on a block, at rest or being edited, or on what its row shows around the text, are
 * attached to it. The innermost of what is under the pointer takes them: a row inside an embed, not
 * the block that embeds it.
 */

import type React from 'react'
import { useState } from 'react'

import { carriesFiles } from '@/lib/file-drag'

/** The events taken by what is inside. */
const taken = new WeakSet<Event>()

function takes(e: React.DragEvent): boolean {
  if (!carriesFiles(e.dataTransfer) || taken.has(e.nativeEvent)) return false
  taken.add(e.nativeEvent)
  e.preventDefault()
  return true
}

export function useFileDrop(attach: (files: File[]) => Promise<void>): {
  /** Whether files are held over it. */
  isDragOver: boolean
  fileDrop: Pick<React.DOMAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>
} {
  const [isDragOver, setIsDragOver] = useState(false)
  return {
    isDragOver,
    fileDrop: {
      onDragOver: (e) => setIsDragOver(takes(e)),
      onDragLeave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragOver(false)
      },
      onDrop: (e) => {
        setIsDragOver(false)
        if (takes(e)) void attach(Array.from(e.dataTransfer.files))
      },
    },
  }
}
