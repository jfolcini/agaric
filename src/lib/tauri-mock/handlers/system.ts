/**
 * Tauri mock handlers -- Diagnostics, logging, recovery, and draft bookkeeping.
 *
 * Split out of the former monolithic `handlers.ts` (#2931). Every handler
 * body below is UNCHANGED from the original -- only relocated. Shared
 * mutable mock state (`blocks`, `opLog`, `properties`, ...) and cross-domain
 * helpers come from `./shared` / `@/lib/tauri-mock/seed`, the single source
 * every domain module reads and writes -- there is no per-domain copy of any
 * store.
 */

import type { MirrorStatus } from '@/lib/bindings'
import {
  type TypedHandlers,
  returnNull,
  validationRejection,
} from '@/lib/tauri-mock/handlers/shared'
import { appSettings, blocks } from '@/lib/tauri-mock/seed'

/** The `app_settings` key the backend keeps this device's mirror folder under (#5363). */
const MIRROR_FOLDER_KEY = 'mirror.folder'
/** The `app_settings` key holding `'false'` while outside changes are not read back. */
const MIRROR_READ_BACK_KEY = 'mirror.read_back'
/** The `app_settings` key holding `'true'` while attachments are copied into the folder. */
const MIRROR_COPY_FILES_KEY = 'mirror.copy_files'
/** The `app_settings` key holding `'false'` while many changed files are read in unasked. */
const MIRROR_ASK_MASS_CHANGE_KEY = 'mirror.ask_mass_change'
/** The `app_settings` key holding the unmirrored spaces' ids, as a JSON array. */
const MIRROR_UNMIRRORED_KEY = 'mirror.unmirrored_spaces'
/** The adopted space's id; the backend keeps the whole adoption under `mirror.adopted`. */
const MIRROR_ADOPTED_KEY = 'mirror.adopted'

function unmirroredSpaces(): string[] {
  const stored = appSettings.get(MIRROR_UNMIRRORED_KEY)
  return stored === undefined ? [] : (JSON.parse(stored) as string[])
}
/** What the mock's folder dialog answers: there is no OS dialog to drive. */
const MOCK_MIRROR_FOLDER = '/home/mock/Agaric mirror'
/** The notes of the folder the mock offers to adopt (#6540), by path. */
const MOCK_ADOPTION_FOLDER: Record<string, string> = {
  'Inbox.md': 'A loose thought\n',
  'Projects/Plan.md': '- First step\n- Second step\n',
}

/** 14 March 2026, 09:30 UTC: the mock's one daily snapshot. */
const MOCK_LAST_SNAPSHOT_MS = Date.UTC(2026, 2, 14, 9, 30)

function mirrorStatus(): MirrorStatus {
  return {
    supported: true,
    folder: appSettings.get(MIRROR_FOLDER_KEY) ?? null,
    paused: null,
    diverged: [],
    failed: [],
    last_pass_ms: null,
    read_back: appSettings.get(MIRROR_READ_BACK_KEY) !== 'false',
    pending: [],
    copy_files: appSettings.get(MIRROR_COPY_FILES_KEY) === 'true',
    ask_mass_change: appSettings.get(MIRROR_ASK_MASS_CHANGE_KEY) !== 'false',
    held: [],
    unmirrored_spaces: unmirroredSpaces(),
    adopted_space: appSettings.get(MIRROR_ADOPTED_KEY) ?? null,
  }
}

/** The report a vault with no divergence gives: every derived row agrees. */
function cleanReport() {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return {
    blocks_scanned: blocks.size,
    today: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    total_divergences: 0,
    artefacts: [],
  }
}

export const systemHandlers = {
  // #2110 M3b — OpenTelemetry frontend-span ingest. Off by default; the frontend
  // tracer only invokes it when observability is enabled, which the default e2e
  // runs never are, so the mock is a no-op that accepts the batch and returns
  // `Ok(())` (serialized as `null`). Keeps the handlers-drift guard satisfied
  // until the frontend producer + its own e2e coverage land.
  ingest_otel_spans: () => null,

  // #2110 M5 — runtime sampling↔full-tracing toggle. Sets a process-global ratio
  // on the real backend; in the mock it is a no-op that returns `Ok(())` (`null`).
  set_trace_sampling: () => null,

  // ---------------------------------------------------------------------------
  // Block listing & CRUD
  // ---------------------------------------------------------------------------

  get_status: () => ({
    foreground_queue_depth: 0,
    background_queue_depth: 0,
    total_ops_dispatched: 0,
    total_background_dispatched: 0,
    fg_high_water: 0,
    bg_high_water: 0,
    fg_errors: 0,
    bg_errors: 0,
    sql_only_fallback_count: 0,
    descendant_fanout_dropped: 0,
  }),

  // #2974 — the mock is a copy no package manager or store installed, so the
  // boot-time update check proceeds, unless a spec sets
  // `localStorage['__mockSelfUpdateDisabled']` to answer as a store copy would.
  self_update_disabled: () =>
    globalThis.localStorage?.getItem('__mockSelfUpdateDisabled') === 'true',

  // Android's check for a newer release (#6546): none, unless a spec with an Android user
  // agent names one in `localStorage['__mockNewerRelease']`.
  check_latest_release: () => globalThis.localStorage?.getItem('__mockNewerRelease') ?? null,

  // ---------------------------------------------------------------------------
  // Properties & tags queries
  // ---------------------------------------------------------------------------

  // #1255 — boot-recovery status. The mock represents a clean dev boot, so
  // replay never fails: always report a healthy (non-degraded) status.
  get_recovery_status: () => ({
    degraded: false,
    replay_errors: [],
    sync_quarantined_this_boot: 0,
  }),

  // ---------------------------------------------------------------------------
  // Peer address
  // ---------------------------------------------------------------------------

  log_frontend: returnNull,

  // Read aloud (#5745): the Chromium mock stands in for Linux, which has no engine. A spec
  // stands in for macOS or Windows with `localStorage['__mockSpeechStatus'] = 'Webview'`, and
  // for Android, whose backend speaks, with `'Native'`; the mock engine ends each utterance at
  // once and records its text in `__mockSpokenText`.
  get_speech_status: () => {
    const status = globalThis.localStorage?.getItem('__mockSpeechStatus')
    return status === 'Webview' || status === 'Native' ? status : 'Unsupported'
  },
  get_speech_engine_available: () => true,
  speak_text: (args) => {
    const scope = globalThis as { __mockSpokenText?: string[] }
    scope.__mockSpokenText = [
      ...(scope.__mockSpokenText ?? []),
      String((args as { text?: unknown }).text),
    ]
    return 'Done'
  },
  stop_speaking: returnNull,

  // ---------------------------------------------------------------------------
  // Bug report
  // ---------------------------------------------------------------------------

  collect_bug_report_metadata: () => ({
    app_version: '0.1.0',
    os: 'mock',
    arch: 'mock',
    device_id: 'mock-device-id',
    recent_errors: [],
    // #4854 — an empty summary, not `null`. The mock has no materializer and
    // so no `materializer_retry_queue`, but a backend vault with nothing
    // queued answers exactly this, and `null` means "the read failed" — a
    // different claim the mock has no grounds to make.
    retry_queue: { depth: 0, oldest_age_ms: null, max_attempts: 0, task_kinds: [] },
  }),

  read_logs_for_report: () => [],

  // #4886 — the reconciliation oracle. The backend rebuilds every derived
  // artefact (pages_cache, fts_blocks, page_link_cache, agenda_cache, …) from
  // base tables and diffs it against the maintained state. The mock keeps no
  // derived tables at all — every read recomputes from `blocks` — so there is
  // nothing to diverge, and "zero divergences over the blocks held" is the one
  // answer it can honestly give: a real vault whose derived state agrees with
  // its base tables answers exactly this. `today` is the local calendar date
  // the backend pins the projected-agenda rebuild to (`chrono::Local`).
  compute_reconciliation_report: cleanReport,
  // #6488 — the mock holds no derived cache to fall behind, so a rebuild has
  // nothing to rewrite and leaves the same clean report.
  rebuild_derived_state: cleanReport,

  // #6652, #6546 — the macOS and Android file save. The mock has no disk: a spec reads what
  // was saved from `__mockSavedFiles`, and the name comes back unchanged, as when it is free.
  save_to_downloads: (args) => {
    const { fileName, bytes } = args as Record<string, unknown>
    const scope = globalThis as { __mockSavedFiles?: unknown[] }
    scope.__mockSavedFiles = [...(scope.__mockSavedFiles ?? []), { fileName, bytes }]
    return String(fileName)
  },

  // #5363 — the Markdown mirror. The mock has no disk: the folder is only the
  // `app_settings` rows, so nothing is validated, written, ever diverges or
  // is pending.
  pick_mirror_folder: () => MOCK_MIRROR_FOLDER,
  set_mirror_folder: (args) => {
    const { path, readBack } = args as { path?: unknown; readBack?: unknown }
    // As the backend: the adopted folder chosen again stays adopted, unchanged.
    if (appSettings.has(MIRROR_ADOPTED_KEY) && path === appSettings.get(MIRROR_FOLDER_KEY)) {
      return mirrorStatus()
    }
    if (typeof path === 'string') {
      // As the backend: the choice applies only when the mirror turns on.
      if (!appSettings.has(MIRROR_FOLDER_KEY)) {
        appSettings.set(MIRROR_READ_BACK_KEY, String(readBack !== false))
      }
      appSettings.set(MIRROR_FOLDER_KEY, path)
    } else appSettings.delete(MIRROR_FOLDER_KEY)
    appSettings.delete(MIRROR_ADOPTED_KEY)
    return mirrorStatus()
  },
  // #6540 — the mock reads no folder: nothing would change and nothing is left alone.
  preview_mirror_adoption: () => ({ changes: [], left_alone: [] }),
  // The mock's folder of notes to adopt: two notes, read as the backend reads
  // them, as base64.
  list_adoption_folder: () =>
    Object.entries(MOCK_ADOPTION_FOLDER).map(([path, text]) => ({
      path,
      size_bytes: new TextEncoder().encode(text).length,
    })),
  read_adoption_file: (args) => {
    const text = MOCK_ADOPTION_FOLDER[(args as { path: string }).path]
    if (text === undefined) throw validationRejection('no file of the folder')
    return btoa(String.fromCodePoint(...new TextEncoder().encode(text)))
  },
  adopt_mirror_folder: (args) => {
    const { folder, spaceId, readBack } = args as {
      folder: string
      spaceId: string
      readBack?: unknown
    }
    if (appSettings.has(MIRROR_FOLDER_KEY)) {
      throw validationRejection('turn the mirror off before adopting a folder')
    }
    appSettings.set(MIRROR_READ_BACK_KEY, String(readBack !== false))
    appSettings.set(MIRROR_ADOPTED_KEY, spaceId.toUpperCase())
    appSettings.set(MIRROR_FOLDER_KEY, folder)
    return mirrorStatus()
  },
  set_mirror_space: (args) => {
    const { spaceId, mirrored } = args as { spaceId: string; mirrored: boolean }
    const id = spaceId.toUpperCase()
    const others = unmirroredSpaces().filter((space) => space !== id)
    appSettings.set(MIRROR_UNMIRRORED_KEY, JSON.stringify(mirrored ? others : [...others, id]))
    return mirrorStatus()
  },
  set_mirror_read_back: (args) => {
    appSettings.set(MIRROR_READ_BACK_KEY, String((args as { on?: unknown }).on === true))
    return mirrorStatus()
  },
  set_mirror_copy_files: (args) => {
    appSettings.set(MIRROR_COPY_FILES_KEY, String((args as { on?: unknown }).on === true))
    return mirrorStatus()
  },
  set_mirror_ask_mass_change: (args) => {
    appSettings.set(MIRROR_ASK_MASS_CHANGE_KEY, String((args as { on?: unknown }).on === true))
    return mirrorStatus()
  },
  get_mirror_status: mirrorStatus,

  // #6554 — the daily snapshot row. The mock has no disk, so the last
  // snapshot is a fixed time, the folder opens nowhere, and a restore
  // (#6744), which the backend runs at its next launch, changes nothing.
  get_last_snapshot_ms: () => MOCK_LAST_SNAPSHOT_MS,
  open_data_folder: () => null,
  list_daily_snapshots: () => [{ day: '2026-03-14', taken_ms: MOCK_LAST_SNAPSHOT_MS }],
  request_snapshot_restore: () => null,

  // ---------------------------------------------------------------------------
  // Op log compaction commands
  // ---------------------------------------------------------------------------
} satisfies Pick<
  TypedHandlers,
  | 'ingest_otel_spans'
  | 'set_trace_sampling'
  | 'get_status'
  | 'self_update_disabled'
  | 'check_latest_release'
  | 'get_recovery_status'
  | 'log_frontend'
  | 'get_speech_status'
  | 'get_speech_engine_available'
  | 'speak_text'
  | 'stop_speaking'
  | 'collect_bug_report_metadata'
  | 'read_logs_for_report'
  | 'compute_reconciliation_report'
  | 'rebuild_derived_state'
  | 'save_to_downloads'
  | 'pick_mirror_folder'
  | 'set_mirror_folder'
  | 'set_mirror_read_back'
  | 'set_mirror_copy_files'
  | 'set_mirror_ask_mass_change'
  | 'set_mirror_space'
  | 'get_mirror_status'
  | 'preview_mirror_adoption'
  | 'adopt_mirror_folder'
  | 'list_adoption_folder'
  | 'read_adoption_file'
  | 'get_last_snapshot_ms'
  | 'open_data_folder'
  | 'list_daily_snapshots'
  | 'request_snapshot_restore'
>
