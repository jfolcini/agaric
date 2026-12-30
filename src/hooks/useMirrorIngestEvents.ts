/**
 * useMirrorIngestEvents — a page file edited outside Agaric and read back
 * into its page by the Markdown mirror lands on that page's undo
 * stack, so Undo on that page reverts it, and a save that kept something
 * other than as written says so: one toast, naming a single file and counting
 * several, so an autosaving editor or a folder synced in at once updates it.
 *
 * A page the folder trashed, renamed or created is said the same way, in a
 * notice of its own: one page is named, several are counted by what
 * happened to them, and one trashed offers to open the Trash, where it is
 * restored, and keeps the notice up until closed: the folder changes while the
 * user works in another app. Its Undo sits on that page's own stack, which a
 * trashed page no longer shows.
 *
 * A mirror that stops reading back because many files of a space changed at
 * once says so too, naming the spaces, in a notice that stays until
 * closed and opens Settings › Data, where the files wait to be read in; it
 * closes once the hold ends, however it ended. A mirror that is paused, as when
 * its folder is missing, is said the same way until it writes again.
 */
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { unwrap } from '@/lib/app-error'
import { commands, type OpRef, type PageSourceReport, type Pause } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { clampText, clampTextEnd } from '@/lib/text-utils'
import { useNavigationStore } from '@/stores/navigation'
import { notifyUndoNewAction } from '@/stores/page-blocks-reducers'

/** Emitted by `mirror::ingest` once an ingest's save has committed. */
export const MIRROR_INGESTED_EVENT = 'mirror:ingested'

/** Emitted by `mirror::Mirror::tick` when the space folders holding reading back change. */
export const MIRROR_HELD_EVENT = 'mirror:held'

/** Emitted by `mirror::Mirror::tick` when the mirror pauses or writes again. */
export const MIRROR_PAUSED_EVENT = 'mirror:paused'

/** `mirror::ingest::IngestKind`: what the change in the folder did to its page. */
export type MirrorIngestKind = 'edited' | 'created' | 'renamed' | 'trashed'

export interface MirrorIngested {
  kind: MirrorIngestKind
  page_id: string
  path: string
  op_refs: OpRef[]
  report: PageSourceReport
}

type FolderChange = Exclude<MirrorIngestKind, 'edited'>

const MIRROR_WARNINGS_TOAST_ID = 'mirror-ingest-warnings'
const MIRROR_READ_BACK_TOAST_ID = 'mirror-read-back'
const MIRROR_HELD_TOAST_ID = 'mirror-held'
const MIRROR_PAUSED_TOAST_ID = 'mirror-paused'

const NAMED_KEY = {
  trashed: 'data.mirrorReadBackTrashed',
  renamed: 'data.mirrorReadBackRenamed',
  created: 'data.mirrorReadBackCreated',
} as const satisfies Record<FolderChange, string>

const COUNT_KEY = {
  trashed: 'data.mirrorReadBackTrashedCount',
  renamed: 'data.mirrorReadBackRenamedCount',
  created: 'data.mirrorReadBackCreatedCount',
} as const satisfies Record<FolderChange, string>

export function useMirrorIngestEvents(): void {
  const { t, i18n } = useTranslation()
  // The files the warnings toast is up for; empty while it is not.
  const shownPaths = useRef(new Set<string>())
  // The pages the read-back notice is up for, by id; empty while it is not.
  const shownPages = useRef(new Map<string, { kind: FolderChange; path: string }>())

  const sayFolderChange = (kind: FolderChange, pageId: string, path: string): void => {
    shownPages.current.set(pageId, { kind, path })
    // sonner's action button closes the toast without calling `onDismiss`.
    const closed = () => {
      shownPages.current.clear()
    }
    const pages = [...shownPages.current.values()]
    const [only] = pages
    const message =
      pages.length === 1 && only !== undefined
        ? t(NAMED_KEY[only.kind], { path: clampTextEnd(only.path, 60) })
        : t('data.mirrorReadBackSeveral', {
            changes: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
              (['trashed', 'renamed', 'created'] as const)
                .map((each) => [each, pages.filter((page) => page.kind === each).length] as const)
                .filter(([, count]) => count > 0)
                .map(([each, count]) => t(COUNT_KEY[each], { count })),
            ),
          })
    const opts = { id: MIRROR_READ_BACK_TOAST_ID, onDismiss: closed, onAutoClose: closed }
    if (pages.some((page) => page.kind === 'trashed')) {
      notify.warning(message, {
        ...opts,
        duration: Number.POSITIVE_INFINITY,
        action: {
          label: t('palette.cmdGoTrash'),
          onClick: () => {
            closed()
            useNavigationStore.getState().setView('trash')
          },
        },
      })
    } else {
      notify.info(message, opts)
    }
  }

  /** A warning that stays until closed and opens the mirror's card. */
  const warnUntilClosed = (id: string, message: string): void => {
    notify.warning(message, {
      id,
      duration: Number.POSITIVE_INFINITY,
      action: {
        label: t('action.review'),
        onClick: () => {
          const navigation = useNavigationStore.getState()
          navigation.setPendingSettingsTab('data')
          navigation.setView('settings')
        },
      },
    })
  }

  const sayHeld = (folders: string[]): void => {
    warnUntilClosed(
      MIRROR_HELD_TOAST_ID,
      t('data.mirrorHeld', {
        spaces: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(folders),
      }),
    )
  }

  const sayPaused = (pause: Pause): void => {
    warnUntilClosed(
      MIRROR_PAUSED_TOAST_ID,
      t(
        pause.kind === 'folder_missing'
          ? 'data.mirrorPausedFolderMissing'
          : 'data.mirrorPausedNotice',
      ),
    )
  }

  // Set once a hold or a pause, or its end, was told: newer than the status asked for below.
  const heldTold = useRef(false)
  const pauseTold = useRef(false)

  const listening = useRef(new Set<string>())
  /** Once both events are listened to, say what the start of the app told before. */
  const listensTo = (event: string): void => {
    listening.current.add(event)
    if (listening.current.size < 2) return
    commands
      .getMirrorStatus()
      .then((res) => {
        const { held, paused } = unwrap(res)
        if (held.length > 0 && !heldTold.current) sayHeld(held)
        if (paused !== null && !pauseTold.current) sayPaused(paused)
      })
      .catch((err: unknown) => {
        logger.warn('useMirrorIngestEvents', 'could not read the mirror status', undefined, err)
      })
  }

  useTauriEventListener<string[]>(
    MIRROR_HELD_EVENT,
    ({ payload: folders }) => {
      heldTold.current = true
      if (folders.length === 0) notify.dismiss(MIRROR_HELD_TOAST_ID)
      else sayHeld(folders)
    },
    { onSubscribed: () => listensTo(MIRROR_HELD_EVENT) },
  )

  useTauriEventListener<Pause | null>(
    MIRROR_PAUSED_EVENT,
    ({ payload: pause }) => {
      pauseTold.current = true
      if (pause === null) notify.dismiss(MIRROR_PAUSED_TOAST_ID)
      else sayPaused(pause)
    },
    { onSubscribed: () => listensTo(MIRROR_PAUSED_EVENT) },
  )

  useTauriEventListener<MirrorIngested>(MIRROR_INGESTED_EVENT, ({ payload }) => {
    const { kind, page_id, path, op_refs, report } = payload
    if (op_refs.length > 0) notifyUndoNewAction(page_id, op_refs, undefined, { merge: false })
    if (kind !== 'edited') sayFolderChange(kind, page_id, path)
    const [first] = report.warnings
    if (first !== undefined) {
      shownPaths.current.add(path)
      const closed = () => {
        shownPaths.current.clear()
      }
      notify.warning(
        shownPaths.current.size === 1
          ? t('data.mirrorIngestedWarnings', {
              path: clampTextEnd(path, 60),
              first: clampText(first, 80),
              count: report.warnings.length,
            })
          : t('data.mirrorIngestedWarningsFiles', { count: shownPaths.current.size }),
        { id: MIRROR_WARNINGS_TOAST_ID, onDismiss: closed, onAutoClose: closed },
      )
    }
  })
}
