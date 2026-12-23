import type { TFunction } from 'i18next'
import { AtSign, Bold, SquareSlash } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { useShouldShowMobileChrome } from '@/hooks/useShouldShowMobileChrome'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { createBlock } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notifyPageAdded } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
// The onboarding flag helpers live in `@/lib/onboarding` (outside
// this lazy chunk) so the App shell can gate-mount the modal without
// fetching this chunk on every boot.
import { isOnboardingDone, markOnboardingDone } from '@/lib/onboarding'
import { CLOSE_ALL_OVERLAYS_EVENT } from '@/lib/overlay-events'
import { requireActiveScope } from '@/lib/space-scope'
import { useBlockStore } from '@/stores/blocks'
import { useBootStore } from '@/stores/boot'
import { useNavigationStore } from '@/stores/navigation'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

// Three concrete workflow rows. Each teaches one core gesture a new user can
// try immediately: the slash menu, links/tags, and inline formatting.
// A touch phone gets its own wording where the desktop one names a key.
const FEATURES: readonly {
  icon: typeof SquareSlash
  titleKey: string
  descKey: string
  touchTitleKey?: string
  touchDescKey?: string
}[] = [
  { icon: SquareSlash, titleKey: 'welcome.workflowSlash', descKey: 'welcome.workflowSlashDesc' },
  { icon: AtSign, titleKey: 'welcome.workflowLinkTag', descKey: 'welcome.workflowLinkTagDesc' },
  {
    icon: Bold,
    titleKey: 'welcome.workflowFormat',
    touchTitleKey: 'welcome.workflowFormatTouch',
    descKey: 'welcome.workflowFormatDesc',
    touchDescKey: 'welcome.workflowFormatDescTouch',
  },
]

/** Body i18n keys for the "Getting Started" sample page, in render order. */
const GETTING_STARTED_BODY_KEYS = [
  'welcome.sampleGettingStartedBody1',
  'welcome.sampleGettingStartedBody2',
  'welcome.sampleGettingStartedBody3',
] as const

/** Body i18n keys for the "Quick Tips" sample page, in render order. */
const QUICK_TIPS_BODY_KEYS = [
  'welcome.sampleQuickTipsBody1',
  'welcome.sampleQuickTipsBody2',
  'welcome.sampleQuickTipsBody3',
] as const

/**
 * Create the sample page titled `t(titleKey)` in `spaceId` — or REUSE the
 * one that is already there — and fill in whichever body blocks are
 * missing. Returns the page id.
 *
 * The eight-IPC creation sequence has no transaction, so a rejection
 * anywhere in the middle leaves half-built pages behind a still-open modal
 * whose still-enabled button would create a
 * SECOND copy of everything. Reuse-by-title is the recovery: it converges
 * on one Getting Started / Quick Tips page no matter how many times the
 * flow is retried. Compensating deletion was rejected deliberately —
 * removing blocks the user may have already edited is a worse failure mode
 * than a partially-filled page that the next retry completes.
 *
 * Matching is by title within the active space, as `create_page_in_space`
 * resolves a title (`resolve_page_title`; the sample titles are
 * fixed i18n strings), and body blocks are matched by exact content so a
 * retry after a mid-sequence failure appends only the parts that never
 * landed. Blocks the user edited no longer match, so they are re-added
 * rather than silently overwritten — additive, never destructive.
 */
async function ensureSamplePage(
  t: TFunction,
  spaceId: string,
  titleKey: string,
  bodyKeys: ReadonlyArray<string>,
): Promise<string> {
  const title = t(titleKey)
  const existing = unwrap(await commands.resolvePageTitle(title, requireActiveScope(spaceId)))

  let pageId: string
  if (existing.page_id !== null) {
    pageId = existing.page_id
  } else {
    pageId = unwrap(await commands.createPageInSpace(null, title, spaceId))
    // Only on the CREATE branch: the reuse branch found an existing
    // page, so any warm cache filled after that page was created already has
    // it. Usually there is no warm cache here at all (first boot), but
    // Settings → "Show the welcome tour again" re-runs this flow mid-session
    // with `BlockTree`s mounted behind the modal.
    notifyPageAdded(pageId, title, spaceId)
  }

  // A brand-new page has no children; a reused one may already carry some
  // of the bodies from an interrupted earlier attempt.
  let existingBodies: ReadonlySet<string | null> = new Set<string | null>()
  let index = 0
  if (existing.page_id !== null) {
    const children = unwrap(
      await commands.listBlocks(
        {
          parentId: pageId,
          blockType: null,
          tagId: null,
          date: null,
          dateRange: null,
          source: null,
          excludeTodoStates: null,
          cursor: null,
          limit: null,
        },
        requireActiveScope(spaceId),
      ),
    )
    existingBodies = new Set(children.items.map((block) => block.content))
    index = children.items.length
  }

  for (const key of bodyKeys) {
    const content = t(key)
    if (existingBodies.has(content)) continue
    await createBlock({ blockType: 'content', content, parentId: pageId, index, spaceId })
    index += 1
  }

  return pageId
}

/**
 * Seed the two onboarding sample pages, idempotently. Returns the
 * "Getting Started" page id so the caller can navigate the user straight
 * to the content that was just created.
 */
async function createSamplePages(t: TFunction): Promise<string> {
  // Onboarding sample pages must land with a `space`
  // ref property so they show up in the PageBrowser. At first boot
  // the bootstrap has just seeded Personal + Work; the active space
  // is whichever one the SpaceStore reconciled to (Personal by
  // default since it sorts first alphabetically). If the SpaceStore
  // has not hydrated yet (rare race on fresh installs), bail with a
  // descriptive error instead of leaking unscoped pages.
  const currentSpaceId = useSpaceStore.getState().currentSpaceId
  if (currentSpaceId == null) {
    throw new Error('No active space; cannot create sample pages')
  }

  const gettingStartedId = await ensureSamplePage(
    t,
    currentSpaceId,
    'welcome.sampleGettingStartedTitle',
    GETTING_STARTED_BODY_KEYS,
  )
  await ensureSamplePage(t, currentSpaceId, 'welcome.sampleQuickTipsTitle', QUICK_TIPS_BODY_KEYS)

  return gettingStartedId
}

export function WelcomeModal() {
  const { t } = useTranslation()
  const bootState = useBootStore((s) => s.state)
  const touch = useShouldShowMobileChrome()
  const [open, setOpen] = useState(() => !isOnboardingDone())
  const [creating, setCreating] = useState(false)

  const handleDismiss = useCallback(() => {
    setOpen(false)
    markOnboardingDone()
  }, [])

  const openSettingsTab = useCallback(
    (tab: 'data' | 'sync') => {
      const navigation = useNavigationStore.getState()
      navigation.setPendingSettingsTab(tab)
      navigation.setView('settings')
      handleDismiss()
    },
    [handleDismiss],
  )

  // Close the modal when the global "close all overlays" shortcut
  // fires. Treat this as a dismissal (same as clicking outside the Radix
  // Dialog) so the onboarding flag is set and the modal does not re-open
  // on the next launch.
  useEffect(() => {
    function handleClose() {
      handleDismiss()
    }
    window.addEventListener(CLOSE_ALL_OVERLAYS_EVENT, handleClose)
    return () => window.removeEventListener(CLOSE_ALL_OVERLAYS_EVENT, handleClose)
  }, [handleDismiss])

  // Retry indirection: the failure toast's action has to re-run the very
  // callback that produced it, so it reads the latest one out of a ref
  // instead of referencing itself (which no `useCallback` can do).
  const retryCreateRef = useRef<() => void>(() => {})
  const getStartedRef = useRef<HTMLButtonElement>(null)

  const handleCreateSamplePages = useCallback(async () => {
    setCreating(true)
    try {
      const gettingStartedId = await createSamplePages(t)
      notify.success(t('welcome.samplePagesCreated'))
      // Land the user ON the content that was just created — the flow used
      // to leave them on whatever view they started from, with no pointer
      // to the new pages.
      useTabsStore
        .getState()
        .navigateToPage(gettingStartedId, t('welcome.sampleGettingStartedTitle'))
      handleDismiss()
    } catch (err) {
      logger.error('WelcomeModal', 'Failed to create sample pages', undefined, err)
      // docs/UX.md § Conventional patterns — error states must offer a way to retry or
      // recover. The retry is safe to press repeatedly: `createSamplePages` reuses any
      // page/blocks a failed attempt already left behind.
      notify.retry(t('welcome.samplePagesFailed'), () => {
        retryCreateRef.current()
      })
    } finally {
      setCreating(false)
    }
  }, [t, handleDismiss])

  useEffect(() => {
    retryCreateRef.current = () => {
      void handleCreateSamplePages()
    }
  }, [handleCreateSamplePages])

  // The block that had the caret as the welcome opened, or took it behind the
  // welcome since. The dialog takes the focus, which closes that block's
  // editor, so closing gives the caret back.
  const caretBlock = useRef<string | null>(null)
  const noteCaret = (blockId: string | null) => {
    if (blockId !== null) caretBlock.current = blockId
  }
  useEffect(() => useBlockStore.subscribe((state) => noteCaret(state.focusedBlockId)), [])

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Header, Title, Description } = parts

  if (bootState !== 'ready') return null

  // The body renders inside DialogBody on desktop so it
  // scrolls when the viewport is short; the mobile Sheet path keeps it
  // inline because the shared SheetContent viewport cap is sufficient,
  // avoiding nested scroll regions.
  const featureList = (
    /*
      oxlint-disable-next-line jsx-a11y/no-redundant-roles -- explicit role="list" is
      required because Safari + VoiceOver strip the implicit list role
      from a <ul> with `list-style: none` (Tailwind `list-none`).
    */
    <ul role="list" className="grid list-none gap-4 py-2 pl-0">
      {FEATURES.map((feature) => (
        <li key={feature.titleKey} className="flex items-start gap-3">
          <feature.icon
            className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <div>
            <p className="text-sm font-medium">
              {t((touch && feature.touchTitleKey) || feature.titleKey)}
            </p>
            <p className="text-sm text-muted-foreground">
              {t((touch && feature.touchDescKey) || feature.descKey)}
            </p>
          </div>
        </li>
      ))}
    </ul>
  )

  const importButton = (
    <Button key="import" variant="outline" size="sm" onClick={() => openSettingsTab('data')}>
      {t('welcome.importNotes')}
    </Button>
  )
  const pairButton = (
    <Button key="pair" variant="outline" size="sm" onClick={() => openSettingsTab('sync')}>
      {t(touch ? 'welcome.pairComputer' : 'welcome.pairDevice')}
    </Button>
  )
  // The primaries, then the secondary actions, then the tips. On a phone, pairing with the
  // computer the notes already live on comes before import. They are outlined so they read as
  // actions, not labels.
  const body = (
    <>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button ref={getStartedRef} onClick={handleDismiss}>
          {t('welcome.getStarted')}
        </Button>
        <Button
          variant="outline"
          onClick={() => void handleCreateSamplePages()}
          disabled={creating}
        >
          {creating && <Spinner />}
          {t('welcome.createSamplePages')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {touch ? [pairButton, importButton] : [importButton, pairButton]}
      </div>
      {featureList}
    </>
  )

  return (
    <Root
      open={open}
      onOpenChange={(value) => {
        if (!value) handleDismiss()
      }}
    >
      <Content
        data-testid="welcome-modal"
        // Get started takes focus, so Enter on open dismisses. No ring: it opens
        // before the user has done anything.
        onOpenAutoFocus={(e) => {
          noteCaret(useBlockStore.getState().focusedBlockId)
          e.preventDefault()
          getStartedRef.current?.focus({ focusVisible: false })
        }}
        // Not when the close left the view that block is on (sample pages, Settings).
        onCloseAutoFocus={() => {
          const blockId = caretBlock.current
          let shown = false
          forEachPageStore((_pageId, store) => {
            shown ||= storeOwnsBlock(store, blockId)
          })
          if (!shown) return
          useBlockStore.getState().setFocused(blockId)
          // An editor that opened behind the welcome was refused the focus, so it is
          // still open and the store already names its block.
          document
            .querySelector<HTMLElement>('[data-testid="block-editor"] [contenteditable="true"]')
            ?.focus()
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
