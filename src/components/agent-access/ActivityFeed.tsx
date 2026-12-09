/**
 * ActivityFeed — rolling list of MCP `mcp:activity` events.
 *
 * Renders one `<li>` per `ActivityEntry` (newest-first), with:
 *   - the tool-name badge, summary, and relative timestamp;
 *   - a per-entry Undo button on agent-authored RW successes
 * (slice 3);
 *   - a session-header row above the first-seen entry of any session
 * With ≥ 2 undoable ops (slice 4 — bulk revert).
 *
 * Extracted from AgentAccessSettingsTab.tsx so the feed-renderer
 * concern (per-entry undo state, per-session bulk-revert state, the
 * Terminal-state tracking, the `revert_ops` IPC plumbing, and
 * the bulk-revert confirm dialog) lives in one place.  The parent
 * passes the `entries` array (sourced from `useMcpActivityFeed`) and
 * keeps owning device-info / toggle state.
 */

import { Activity, Undo2 } from 'lucide-react'
import type React from 'react'
import { Fragment, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SessionRevertControls } from '@/components/agent-access/SessionRevertControls'
import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CardTitle } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ActivityEntry } from '@/hooks/useMcpActivityFeed'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { reloadChangedPageStores } from '@/hooks/useSyncEvents'
import { isNonReversible, unwrap } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { takenNameReason } from '@/lib/error-display'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { cn } from '@/lib/utils'

// #3546 — the dedicated non-reversible toast branches on the SHARED
// `isNonReversible` narrowing predicate (`@/lib/app-error`), never on a
// local copy of the rule.  This file used to hand-roll one that accepted
// any object carrying `kind === 'non_reversible'`; the shared predicate
// additionally requires the `message: string` half of the `{ kind,
// message }` IPC envelope (via `isAppError`), so a message-less lookalike
// now takes the generic-failure branch instead of claiming the backend
// said "non-reversible".  Every real `AppError::NonReversible`
// (`src-tauri/agaric-core/src/error.rs`) serialises both fields, so the
// production wire shape is unaffected — what goes away is a second
// definition of the same rule, free to drift from the one every other
// consumer narrows with.

export interface ActivityFeedProps {
  entries: ActivityEntry[]
}

export function ActivityFeed({ entries }: ActivityFeedProps): React.ReactElement {
  const { t } = useTranslation()
  const now = useMinuteClock()
  // Per-entry loading state for the Undo button on agent-authored RW
  // activity rows, keyed by `${device_id}:${seq}`.  Buttons disable +
  // swap to a spinner while their key is in the set.
  const [undoingKeys, setUndoingKeys] = useState<Set<string>>(() => new Set())
  // Slice 4 — per-session bulk revert.
  //
  // Confirmation target for the per-session bulk-revert flow.  The
  // payload carries the session id + the exact op-ref groups (one per
  // action) we'll submit so confirm-time count matches the confirmed
  // action.  Null when the dialog is closed.
  const [pendingSessionRevert, setPendingSessionRevert] = useState<{
    sessionId: string
    ops: OpRef[][]
  } | null>(null)
  // Session ids currently in-flight — used to disable the per-session
  // button and swap its icon to a spinner.  Keyed by sessionId.
  const [revertingSessions, setRevertingSessions] = useState<Set<string>>(() => new Set())
  // Terminal-state tracking. Once an opRef has been successfully
  // reverted (single-entry Undo OR per-session bulk revert), its button
  // disappears from the feed so the user can't click again and hit
  // unexpected backend double-undo behaviour. Scoped to the component
  // lifetime — ephemeral, matches the activity-feed's own 100-entry render
  // ring.
  const [revertedOpKeys, setRevertedOpKeys] = useState<Set<string>>(() => new Set())

  // Revert a single agent-authored op from the activity feed.  Called
  // from the per-entry Undo button — only rendered on agent + ok +
  // opRef-present rows.  Tracks in-flight state via `undoingKeys` so
  // the button disables and swaps to a spinner while the IPC call is
  // pending.  On `NonReversible` we show a dedicated toast; every
  // other error falls through to the generic failure notify.
  const handleUndo = useCallback(
    async (opRef: OpRef, additionalOpRefs: OpRef[]) => {
      const key = `${opRef.device_id}:${opRef.seq}`
      setUndoingKeys((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
      try {
        unwrap(await commands.revertOps([opRef, ...additionalOpRefs]))
        // #5276 — the full reload a History revert runs.
        reloadChangedPageStores()
        notify.success(t('agentAccess.undoAgentOp.success'))
        // Mark this opRef's button as terminal-success so it
        // disappears from the feed. On error the key is NOT added, so
        // the user can retry.
        setRevertedOpKeys((prev) => {
          const next = new Set(prev)
          next.add(key)
          return next
        })
      } catch (err) {
        logger.error('AgentAccessSettingsTab', 'undo failed', { opRef }, err)
        notify.error(
          isNonReversible(err)
            ? t('agentAccess.undoAgentOp.nonReversible')
            : (takenNameReason(err) ?? t('agentAccess.undoAgentOp.failed')),
        )
      } finally {
        setUndoingKeys((prev) => {
          if (!prev.has(key)) return prev
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      }
    },
    [t],
  )

  // Slice 4 — derived per-session data.
  //
  // Walk the current entries (newest-first) and bucket the op refs of
  // every agent+ok+opRef entry by sessionId, one group per action (a
  // multi-op call's refs revert together).  Used to:
  //   - gate the per-session t('agentAccess.revertSession.button') button on ≥ 2 actions
  //   - collect the opRef payload when the button is clicked
  //   - decide which entry gets the session header (the first-seen
  //     of each sessionId in newest-first order)
  const undoableBySession = useMemo(() => {
    const map = new Map<string, OpRef[][]>()
    for (const entry of entries) {
      if (
        entry.actorKind === 'agent' &&
        entry.result.kind === 'ok' &&
        entry.opRef != null &&
        // OpRefs that have been successfully reverted drop out
        // of the per-session list so the header's visible count + the
        // ≥ 2 visibility gate both reflect the remaining undoable ops.
        !revertedOpKeys.has(`${entry.opRef.device_id}:${entry.opRef.seq}`)
      ) {
        const list = map.get(entry.sessionId) ?? []
        list.push([entry.opRef, ...(entry.additionalOpRefs ?? [])])
        map.set(entry.sessionId, list)
      }
    }
    return map
  }, [entries, revertedOpKeys])

  // First-seen indices by sessionId, computed in newest-first order.
  // The header lands on the most-recent entry of a session so it sits
  // at the top of the group as the user scrolls the feed.
  const firstSeenIdxBySession = useMemo(() => {
    const m = new Map<string, number>()
    entries.forEach((entry, idx) => {
      if (!m.has(entry.sessionId)) m.set(entry.sessionId, idx)
    })
    return m
  }, [entries])

  // User clicked t('agentAccess.revertSession.button') on a session header — open the
  // confirm dialog with the exact opRefs we'll submit.  The ops array
  // is a snapshot of the session's undoable entries at click time; if
  // the ring rolls over between the click and the confirmation, the
  // user still reverts what they saw.
  const handleRevertSessionClick = useCallback(
    (sessionId: string) => {
      const ops = undoableBySession.get(sessionId) ?? []
      if (ops.length === 0) return
      setPendingSessionRevert({ sessionId, ops })
    },
    [undoableBySession],
  )

  // Confirmed — fire revertOps with the full set.  Mirrors
  // handleUndo's error handling (generic failure vs NonReversible).
  const confirmRevertSession = useCallback(async () => {
    const target = pendingSessionRevert
    if (target === null) return
    setPendingSessionRevert(null)
    setRevertingSessions((prev) => {
      const next = new Set(prev)
      next.add(target.sessionId)
      return next
    })
    try {
      unwrap(await commands.revertOps(target.ops.flat()))
      reloadChangedPageStores()
      notify.success(t('agentAccess.revertSession.success', { count: target.ops.length }))
      // Mark every opRef in the batch as terminal-success so
      // the session header + every per-entry Undo button in this
      // session drop out of the feed. On error none are added, so
      // the user can retry the whole batch.
      setRevertedOpKeys((prev) => {
        const next = new Set(prev)
        for (const op of target.ops.flat()) {
          next.add(`${op.device_id}:${op.seq}`)
        }
        return next
      })
    } catch (err) {
      logger.error(
        'AgentAccessSettingsTab',
        'revert session failed',
        { sessionId: target.sessionId, opCount: target.ops.length },
        err,
      )
      notify.error(
        isNonReversible(err)
          ? t('agentAccess.revertSession.nonReversible')
          : (takenNameReason(err) ?? t('agentAccess.revertSession.failed')),
      )
    } finally {
      setRevertingSessions((prev) => {
        if (!prev.has(target.sessionId)) return prev
        const next = new Set(prev)
        next.delete(target.sessionId)
        return next
      })
    }
  }, [pendingSessionRevert, t])

  return (
    <div className="space-y-2">
      <CardTitle>{t('agentAccess.activityLabel')}</CardTitle>
      {entries.length === 0 ? (
        <EmptyState
          icon={Activity}
          message={t('agentAccess.activityEmpty')}
          compact
          headingLevel="p"
        />
      ) : (
        <ScrollArea className="h-[280px] rounded-md border" data-testid="mcp-activity-feed">
          {/*
           * `role="log"` lives on a wrapper `<div>` rather than the
           * `<ul>` so axe-core's `aria-allowed-role` + `listitem`
           * rules are satisfied: the live-region semantics stay
           * intact while the `<ul>` keeps its implicit `list` role
           * (required so `<li>` children are properly contained).
           */}
          <div role="log" aria-live="polite" aria-label={t('agentAccess.activityLabel')}>
            <ul className="divide-y">
              {entries.map((entry, idx) => {
                // Show the Undo button iff the entry is an agent-authored
                // successful RW tool call (opRef is backend-populated only
                // in that exact case).  RO tools, failures, and user-authored
                // rows render nothing in that slot — no disabled button.
                const canUndo =
                  entry.actorKind === 'agent' &&
                  entry.result.kind === 'ok' &&
                  entry.opRef != null &&
                  // A successful revert marks this opRef as
                  // terminal-success; the button disappears from
                  // the feed so the user can't double-click through
                  // an unexpected backend toggle (delete↔restore,
                  // etc).
                  !revertedOpKeys.has(`${entry.opRef.device_id}:${entry.opRef.seq}`)
                const undoKey =
                  entry.opRef != null ? `${entry.opRef.device_id}:${entry.opRef.seq}` : null
                const isUndoing = undoKey !== null && undoingKeys.has(undoKey)
                // Slice 4 — session-header controls. The
                // header renders on the first-seen entry of each
                // session (in newest-first order, i.e. the most
                // recent row of that session) and only when the
                // session has ≥ 2 undoable ops.  One-action sessions
                // fall through to the per-entry Undo button.
                const sessionOps = undoableBySession.get(entry.sessionId) ?? []
                const isFirstSeenOfSession = firstSeenIdxBySession.get(entry.sessionId) === idx
                const showSessionHeader = isFirstSeenOfSession && sessionOps.length >= 2
                const isRevertingSession = revertingSessions.has(entry.sessionId)
                return (
                  <Fragment
                    key={undoKey ?? `${entry.timestamp}-${entry.sessionId}-${entry.toolName}`}
                  >
                    {showSessionHeader && (
                      <SessionRevertControls
                        sessionId={entry.sessionId}
                        opCount={sessionOps.length}
                        isReverting={isRevertingSession}
                        onClick={() => handleRevertSessionClick(entry.sessionId)}
                      />
                    )}
                    <li
                      className="activity-row flex items-start gap-3 p-3 text-sm"
                      data-testid="mcp-activity-row"
                    >
                      <Badge tone="outline" className="font-mono text-xs shrink-0">
                        {entry.toolName}
                      </Badge>
                      <div className="min-w-0 flex-1">
                        <span
                          className={cn(
                            'block break-words',
                            entry.result.kind === 'err' && 'text-destructive',
                          )}
                        >
                          {entry.summary}
                        </span>
                        {entry.actorKind === 'agent' && entry.agentName !== undefined && (
                          <span className="block text-xs text-muted-foreground break-words">
                            {entry.agentName}
                          </span>
                        )}
                      </div>
                      <time
                        className="text-xs text-muted-foreground shrink-0 tabular-nums"
                        dateTime={entry.timestamp}
                      >
                        {formatRelativeTime(entry.timestamp, t, now)}
                      </time>
                      {canUndo && entry.opRef != null && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="shrink-0"
                              onClick={() => {
                                if (entry.opRef != null) {
                                  void handleUndo(entry.opRef, entry.additionalOpRefs ?? [])
                                }
                              }}
                              disabled={isUndoing}
                              aria-busy={isUndoing}
                              aria-label={t('agentAccess.undoAgentOp.ariaLabel')}
                              data-testid="mcp-activity-undo"
                            >
                              {isUndoing ? (
                                <Spinner />
                              ) : (
                                <>
                                  <Undo2 />
                                  {/*
                                   * Hidden by default (icon-only on
                                   * desktop), revealed on coarse pointers so
                                   * touch-only users get a visible label
                                   * alongside the icon. The `aria-label` +
                                   * tooltip stay unchanged to avoid
                                   * double-labelling screen readers.
                                   */}
                                  <span className="hidden coarse:inline ml-1">
                                    {t('agentAccess.undoAgentOp.buttonText')}
                                  </span>
                                </>
                              )}
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>{t('agentAccess.undoAgentOp.tooltip')}</TooltipContent>
                        </Tooltip>
                      )}
                    </li>
                  </Fragment>
                )
              })}
            </ul>
          </div>
        </ScrollArea>
      )}
      {/*  slice 4 — per-session bulk revert confirmation */}
      <ConfirmDialog
        open={pendingSessionRevert !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSessionRevert(null)
        }}
        titleKey="agentAccess.revertSession.confirmTitle"
        descriptionKey="agentAccess.revertSession.confirmDescription"
        confirmKey="agentAccess.revertSession.confirmAction"
        values={{ count: pendingSessionRevert?.ops.length ?? 0 }}
        variant="destructive"
        onConfirm={() => void confirmRevertSession()}
      />
    </div>
  )
}
