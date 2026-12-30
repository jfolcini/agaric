import type { TFunction } from 'i18next'
import { FileText, FolderInput, type LucideIcon, MonitorSmartphone } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { listCardVariants, listRowVariants } from '@/components/ui/list-item'
import { Spinner } from '@/components/ui/spinner'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { startTypeAhead, type TypeAhead } from '@/editor/type-ahead'
import { focusIsFree, useFocusOnClose } from '@/hooks/useFocusOnClose'
import { useIsTouch } from '@/hooks/useIsTouch'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands } from '@/lib/bindings'
import { getTodayString } from '@/lib/date-utils'
import { createBlock } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notifyPageAdded, notifyTagAdded } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
// The onboarding flag helpers live in `@/lib/onboarding` (outside
// this lazy chunk) so the App shell can gate-mount the modal without
// fetching this chunk on every boot.
import { isOnboardingDone, markOnboardingDone, WELCOME_CLOSED_EVENT } from '@/lib/onboarding'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'
import { requireActiveScope } from '@/lib/space-scope'
import { cn } from '@/lib/utils'
import { isOverlayOpen } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import { useBootStore } from '@/stores/boot'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

interface ExampleLine {
  key: string
  /** The wording on a touch device, where the other one names a key or a click. */
  touchKey?: string
  task?: true
  dueToday?: true
  /** Sits under the line before it. */
  nested?: true
}

/** The example page, line by line: each line is the thing it talks about. */
const EXAMPLE_LINES: readonly ExampleLine[] = [
  { key: 'welcome.exampleBlock' },
  { key: 'welcome.exampleTask', task: true },
  { key: 'welcome.exampleDue', touchKey: 'welcome.exampleDueTouch', task: true, dueToday: true },
  { key: 'welcome.exampleUnder' },
  { key: 'welcome.exampleIndent', touchKey: 'welcome.exampleIndentTouch', nested: true },
  { key: 'welcome.exampleSlash' },
  { key: 'welcome.exampleLink' },
  { key: 'welcome.exampleTags' },
  { key: 'welcome.exampleUndo', touchKey: 'welcome.exampleUndoTouch' },
  { key: 'welcome.exampleDone' },
]

/** The page titled `title` in `spaceId`: the one that is there, or a new one. */
async function ensurePage(title: string, spaceId: string): Promise<string> {
  const { page_id } = unwrap(await commands.resolvePageTitle(title, requireActiveScope(spaceId)))
  if (page_id !== null) return page_id
  const pageId = unwrap(await commands.createPageInSpace(null, title, spaceId))
  notifyPageAdded(pageId, title, spaceId)
  return pageId
}

async function loadLines(pageId: string, spaceId: string): Promise<BlockRow[]> {
  return unwrap(await commands.loadPageSubtree(pageId, requireActiveScope(spaceId))).blocks
}

/**
 * Make the example page, or finish the one a failed attempt left, and return its
 * id. The sequence has no transaction, and deleting what a failed attempt left
 * could take a line its owner has edited since.
 *
 * Lines are written in order, so a page is resumed at its last line that is
 * there: one missing before that was edited or deleted by its owner and stays
 * so. What is missing after it is written, as an owner who deleted it cannot be
 * told from a failed attempt. A line is known by its text, in either wording,
 * since the page may come from the owner's other device.
 */
async function ensureExamplePage(t: TFunction, touch: boolean): Promise<string> {
  const spaceId = useSpaceStore.getState().currentSpaceId
  if (spaceId == null) throw new Error('No active space; cannot create the example page')

  // A link and a tag are stored as ids, so their targets come first.
  const ideasId = await ensurePage(t('welcome.exampleIdeasTitle'), spaceId)
  if ((await loadLines(ideasId, spaceId)).length === 0) {
    const content = t('welcome.exampleIdeasLine')
    await createBlock({ blockType: 'content', content, parentId: ideasId, spaceId })
  }
  // The backend answers a name the space already has with that tag.
  const tagName = t('welcome.exampleTagName')
  const tag = await createBlock({ blockType: 'tag', content: tagName, spaceId })
  notifyTagAdded(tag.id, tag.content ?? tagName, spaceId)

  const pageId = await ensurePage(t('welcome.examplePageTitle'), spaceId)
  const existing = await loadLines(pageId, spaceId)
  const textOf = (key: string) => t(key, { ideas: `[[${ideasId}]]`, tag: `#[${tag.id}]` })
  const find = ({ key, touchKey }: ExampleLine) =>
    existing.find(
      ({ content }) =>
        content === textOf(key) || (touchKey !== undefined && content === textOf(touchKey)),
    )

  let aboveId = pageId
  const last = EXAMPLE_LINES.findLastIndex((line) => find(line) !== undefined)
  for (const line of EXAMPLE_LINES.slice(Math.max(last, 0))) {
    const block =
      find(line) ??
      (await createBlock({
        blockType: 'content',
        content: textOf((touch && line.touchKey) || line.key),
        parentId: line.nested ? aboveId : pageId,
        spaceId,
      }))
    if (line.task && block.todo_state === null) {
      unwrap(await commands.setTodoState(block.id, 'TODO', null))
    }
    if (line.dueToday && block.due_date === null) {
      unwrap(await commands.setDueDate(block.id, getTodayString()))
    }
    aboveId = block.id
  }
  return pageId
}

/**
 * Put the caret in the last line of today's page. The journal does it itself
 * where the day has no line yet, but not for one it finds written on. A sheet
 * that an Android shortcut opened as the welcome closed keeps the focus, and a
 * line that had the caret meanwhile may have been written and left by now. In a
 * journal left by now, the line would open by itself at the next visit.
 */
async function focusToday(): Promise<void> {
  const spaceId = useSpaceStore.getState().currentSpaceId
  if (spaceId == null) return
  let hadCaret = false
  const stopWatching = useBlockStore.subscribe(({ focusedBlockId }) => {
    hadCaret ||= focusedBlockId !== null
  })
  try {
    const scope = requireActiveScope(spaceId)
    const page = unwrap(await commands.getJournalPageByDate(getTodayString(), scope))
    if (page === null) return
    const line = (await loadLines(page.id, spaceId)).findLast((b) => b.parent_id === page.id)
    const inJournal = useNavigationStore.getState().currentView === 'journal'
    if (line && inJournal && !hadCaret && !isOverlayOpen()) {
      useBlockStore.getState().setFocused(line.id)
    }
  } finally {
    stopWatching()
  }
}

interface WelcomeRowProps {
  icon: LucideIcon
  label: string
  description: string
  busy?: boolean
  onClick: () => void
}

function WelcomeRow({ icon: Icon, label, description, busy, onClick }: WelcomeRowProps): ReactNode {
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={onClick}
      className={cn(listRowVariants(), 'w-full text-left focus-visible:-outline-offset-3')}
    >
      {busy ? (
        <Spinner size={null} className="size-5 shrink-0" />
      ) : (
        <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-sm text-muted-foreground">{description}</span>
      </span>
    </button>
  )
}

export function WelcomeModal() {
  const { t } = useTranslation()
  const bootState = useBootStore((s) => s.state)
  const touch = useIsTouch()
  const [open, setOpen] = useState(() => !isOnboardingDone())
  const [creating, setCreating] = useState(false)

  const handleDismiss = useCallback(() => {
    setOpen(false)
    markOnboardingDone()
  }, [])

  // What is typed from the close itself is kept for the line that takes the caret, which it does
  // only once its editor is open. Where no line comes, `giveCaretBack` ends the keeping.
  const typeAhead = useRef<TypeAhead | null>(null)
  const keepKeys = () => {
    if (typeAhead.current !== null) return
    typeAhead.current = startTypeAhead()
    typeAhead.current.handOver()
  }

  const startsWriting = useRef(false)
  // Today's page is already behind the welcome on a first run, not when Settings opened it.
  const startWriting = () => {
    useNavigationStore.getState().setView('journal')
    useJournalStore.getState().navigateToDate(new Date(), 'daily')
    startsWriting.current = true
    keepKeys()
    handleDismiss()
    void focusToday().catch((err: unknown) => {
      logger.warn('WelcomeModal', 'Failed to put the caret in today', undefined, err)
    })
  }

  const openSettingsTab = useCallback(
    (tab: 'data' | 'sync') => {
      const navigation = useNavigationStore.getState()
      navigation.setPendingSettingsTab(tab)
      navigation.setView('settings')
      handleDismiss()
    },
    [handleDismiss],
  )

  useEffect(() => {
    if (!open) window.dispatchEvent(new CustomEvent(WELCOME_CLOSED_EVENT))
  }, [open])

  // Close for now, and come back at the next start: an Android shortcut into the
  // running app asks for this, and its user has not answered the welcome. So
  // does the `closeOverlays` key, but Escape, its default, reaches the dialog
  // first and dismisses it for good.
  const closeForNow = useEffectEvent(() => {
    keepKeys()
    setOpen(false)
  })
  useEffect(() => {
    if (!open) return
    window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, closeForNow)
    return () => window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, closeForNow)
  }, [open])

  // Retry indirection: the failure toast's action has to re-run the very
  // callback that produced it, so it reads the latest one out of a ref
  // instead of referencing itself (which no `useCallback` can do).
  const retryCreateRef = useRef<() => void>(() => {})
  const startRef = useRef<HTMLButtonElement>(null)

  const openExamplePage = useCallback(async () => {
    setCreating(true)
    try {
      const pageId = await ensureExamplePage(t, touch)
      useTabsStore.getState().navigateToPage(pageId, t('welcome.examplePageTitle'))
      handleDismiss()
    } catch (err) {
      logger.error('WelcomeModal', 'Failed to create the example page', undefined, err)
      notify.retry(t('welcome.examplePageFailed'), () => {
        retryCreateRef.current()
      })
    } finally {
      setCreating(false)
    }
  }, [t, touch, handleDismiss])

  useEffect(() => {
    retryCreateRef.current = () => {
      void openExamplePage()
    }
  }, [openExamplePage])

  // The block that had the caret as the welcome opened, or took it behind the
  // welcome since. The dialog takes the focus, which closes that block's
  // editor, so closing gives the caret back.
  const caretBlock = useRef<string | null>(null)
  const noteCaret = (blockId: string | null) => {
    if (blockId !== null) caretBlock.current = blockId
  }
  useEffect(() => useBlockStore.subscribe((state) => noteCaret(state.focusedBlockId)), [])

  // As the welcome closes, and once more when its exit has ended, if nothing took the focus.
  // Not when the close left the view that block is on (the example page, Settings),
  // or an Android shortcut opened a sheet that has the focus.
  const giveCaretBack = () => {
    const blockId = caretBlock.current
    let shown = false
    let hasLines = false
    forEachPageStore((_pageId, store) => {
      shown ||= storeOwnsBlock(store, blockId)
      hasLines ||= store.getState().blocksById.size > 0
    })
    if (!shown || isOverlayOpen()) {
      // *Start writing* is still finding today's line, or the journal still making its first
      // one, which takes the caret itself.
      const inDay =
        useNavigationStore.getState().currentView === 'journal' &&
        useJournalStore.getState().mode === 'daily'
      const lineToCome = startsWriting.current || (inDay && !hasLines)
      if (!lineToCome || isOverlayOpen()) typeAhead.current?.drop()
      return
    }
    useBlockStore.getState().setFocused(blockId)
    // An editor that opened behind the welcome was refused the focus, so it is
    // still open and the store already names its block.
    document
      .querySelector<HTMLElement>(
        `[data-testid="block-editor"][data-block-id="${blockId}"] [contenteditable="true"]`,
      )
      ?.focus()
  }
  useFocusOnClose(open, giveCaretBack)

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description } = parts

  if (bootState !== 'ready') return null

  // The body renders inside DialogBody on desktop so it
  // scrolls when the viewport is short; the mobile Sheet path keeps it
  // inline because the shared SheetContent viewport cap is sufficient,
  // avoiding nested scroll regions.
  const body = (
    <>
      <Button ref={startRef} className="w-full" onClick={startWriting}>
        {t('welcome.getStarted')}
      </Button>
      <div className={listCardVariants()}>
        <WelcomeRow
          icon={FileText}
          label={t('welcome.examplePage')}
          description={t('welcome.examplePageDesc')}
          busy={creating}
          onClick={() => void openExamplePage()}
        />
        <WelcomeRow
          icon={FolderInput}
          label={t('welcome.importNotes')}
          description={t('welcome.importNotesDesc')}
          onClick={() => openSettingsTab('data')}
        />
        <WelcomeRow
          icon={MonitorSmartphone}
          label={t(touch ? 'welcome.pairComputer' : 'welcome.pairDevice')}
          description={t('welcome.pairDesc')}
          onClick={() => openSettingsTab('sync')}
        />
      </div>
    </>
  )

  return (
    <Root
      open={open}
      onOpenChange={(value) => {
        if (value) return
        keepKeys()
        handleDismiss()
      }}
    >
      <Content
        data-testid="welcome-modal"
        // Start writing takes focus, so Enter on open dismisses. No ring: it opens
        // before the user has done anything.
        onOpenAutoFocus={(e) => {
          noteCaret(useBlockStore.getState().focusedBlockId)
          e.preventDefault()
          startRef.current?.focus({ focusVisible: false })
        }}
        onCloseAutoFocus={() => {
          if (focusIsFree()) giveCaretBack()
        }}
      >
        <Header>
          {/* The brand, which the title names. */}
          <img src="/agaric.svg" alt="" className="size-10" />
          <Title>{t('welcome.title')}</Title>
          <Description>{t('welcome.description')}</Description>
        </Header>
        {parts.isMobile ? body : <DialogBody>{body}</DialogBody>}
      </Content>
    </Root>
  )
}
