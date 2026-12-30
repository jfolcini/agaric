/**
 * Tests for IntegrityCheckSection — the reconciliation oracle's
 * card in Settings › App health.
 *
 * The load-bearing property is that the sweep is O(pages × blocks) and must
 * never run on its own: rendering the card has to leave
 * `compute_reconciliation_report` uncalled; the Run button is the opt-in.
 * Everything else — the clean result, the diverged result, the copy and
 * report-a-bug hand-offs, the rejection path — is what the user sees once they
 * press Run.
 *
 * `SettingsView` owns the hook; the harness here does the same so the real
 * hook + IPC path runs. It also mounts the bug-report dialog the way `App`
 * does, so the Report a bug test sees the dialog the user gets.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { BugReportDialog } from '@/components/dialogs/BugReportDialog'
import { IntegrityCheckSection } from '@/components/settings/IntegrityCheckSection'
import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import { useAppDialogs } from '@/hooks/useAppDialogs'
import { useReconciliationReport } from '@/hooks/useReconciliationReport'
import type { ArtefactDivergences, BugReport, ReconciliationReport } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'

vi.mock('@/lib/clipboard', () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))
// A spy that still drops the caches; which caches is `derived-caches.test.ts`.
vi.mock('@/hooks/derived-caches', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/derived-caches')>()
  return { ...actual, invalidateDerivedCaches: vi.fn(actual.invalidateDerivedCaches) }
})
const mockedWriteText = vi.mocked(writeText)

const mockedInvoke = vi.mocked(invoke)
const mockedToastError = vi.mocked(toast.error)
const mockedToastSuccess = vi.mocked(toast.success)

// Typed, not inferred: this is an IPC contract, and an untyped literal lets
// the fixture go stale while `tsc` stays green.
const CLEAN: ReconciliationReport = {
  blocks_scanned: 1200,
  today: '2026-09-09',
  total_divergences: 0,
  artefacts: [],
}

const DIVERGED: ReconciliationReport = {
  blocks_scanned: 1200,
  today: '2026-09-09',
  total_divergences: 17,
  artefacts: [
    {
      artefact: 'pages_cache.child_block_count',
      count: 12,
      sample_keys: ['01ARZ3NDEKTSV4RRFFQ69G5FAV', '01BX5ZZKBKACTAV9WEVGEMMVRZ'],
    },
    { artefact: 'block_tag_inherited', count: 5, sample_keys: [] },
  ],
}

const METADATA: BugReport = {
  app_version: '0.1.0',
  os: 'linux',
  arch: 'x86_64',
  device_id: 'DEV-XYZ',
  recent_errors: [],
  retry_queue: { depth: 0, oldest_age_ms: null, max_attempts: 0, task_kinds: [] },
}

// The App shell's wiring from `BUG_REPORT_EVENT` to the dialog's props.
function AppBugReportDialog() {
  const { bugReportOpen, setBugReportOpen, bugReportPrefill } = useAppDialogs()
  if (!bugReportOpen || bugReportPrefill == null) return null
  return (
    <BugReportDialog
      open
      onOpenChange={setBugReportOpen}
      initialTitle={bugReportPrefill.message}
      initialDescription={bugReportPrefill.stack ?? ''}
      integrityReport={bugReportPrefill.integrityReport}
    />
  )
}

function Harness() {
  const integrity = useReconciliationReport('IntegrityCheckSection.test')
  return (
    <>
      <IntegrityCheckSection {...integrity} />
      <AppBugReportDialog />
    </>
  )
}

function mockReport(report: ReconciliationReport) {
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      compute_reconciliation_report: () => report,
      collect_bug_report_metadata: () => METADATA,
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mockedWriteText.mockResolvedValue(undefined)
  mockReport(CLEAN)
})

describe('IntegrityCheckSection', () => {
  it('is a setting row: its name and what it does beside the button', () => {
    render(<Harness />)

    const row = screen
      .getByText(t('integrity.title'))
      .closest<HTMLElement>('[data-slot="setting-row"]') as HTMLElement
    expect(within(row).getByText(t('integrity.description'))).toBeInTheDocument()
    expect(within(row).getByTestId('integrity-run-button')).toBeInTheDocument()
  })

  it('shows Run on mount with no switch, and sweeps nothing until it is pressed', () => {
    render(<Harness />)

    expect(screen.getByTestId('integrity-run-button')).toBeEnabled()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('reports a clean vault with the block count that makes it non-vacuous', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByTestId('integrity-run-button'))

    expect(await screen.findByText(t('integrity.cleanTitle'))).toBeInTheDocument()
    expect(screen.getByText(t('integrity.cleanDetail', { count: 1200 }))).toBeInTheDocument()
    expect(screen.queryByTestId('integrity-artefact-list')).not.toBeInTheDocument()
    expect(mockedInvoke).toHaveBeenCalledWith('compute_reconciliation_report')
  })

  it('names each diverged artefact, its row count and its sample keys', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ compute_reconciliation_report: () => DIVERGED }),
    )
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByTestId('integrity-run-button'))

    expect(await screen.findByTestId('integrity-summary')).toHaveTextContent(
      '17 rows in 2 caches are out of date (rebuildable). 1200 blocks checked on 2026-09-09.',
    )
    expect(
      screen.getByText('12 rows diverged in pages_cache.child_block_count'),
    ).toBeInTheDocument()
    expect(screen.getByText('5 rows diverged in block_tag_inherited')).toBeInTheDocument()
    expect(
      screen.getByText(
        t('integrity.sampleKeys', {
          keys: '01ARZ3NDEKTSV4RRFFQ69G5FAV, 01BX5ZZKBKACTAV9WEVGEMMVRZ',
        }),
      ),
    ).toBeInTheDocument()
    // The artefact with no sample keys renders its line and no empty examples
    // row. The matcher has no trailing space on purpose: testing-library
    // trims, so `/^Examples: /` would never match the empty row this asserts
    // the absence of.
    expect(screen.getAllByText(/^Examples:/)).toHaveLength(1)
  })

  it('copies the Markdown section a bug report wants', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({ compute_reconciliation_report: () => DIVERGED }),
    )
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))
    await screen.findByTestId('integrity-summary')

    await user.click(screen.getByTestId('integrity-copy-button'))

    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledTimes(1)
    })
    const copied = mockedWriteText.mock.calls[0]?.[0] ?? ''
    expect(copied).toContain('## Integrity check')
    expect(copied).toContain('17 divergences over 1200 blocks scanned, 2026-09-09.')
    expect(copied).toContain(
      '`pages_cache.child_block_count` — 12 rows: 01ARZ3NDEKTSV4RRFFQ69G5FAV',
    )
    expect(mockedToastSuccess).toHaveBeenCalledWith(t('integrity.copied'))
  })

  it('opens the bug report with a diverged result as its title and integrity section', async () => {
    mockReport(DIVERGED)
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))
    await screen.findByTestId('integrity-summary')

    await user.click(screen.getByTestId('integrity-report-bug-button'))

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.getByLabelText(t('bugReport.fieldTitleLabel'))).toHaveValue(
      'Integrity check: 17 divergences',
    )
    const preview = screen.getByTestId('bug-report-preview')
    await waitFor(() => {
      expect(preview).toHaveTextContent('## Integrity check')
    })
    expect(preview).toHaveTextContent('17 divergences over 1200 blocks scanned, 2026-09-09.')
    expect(preview).toHaveTextContent(
      '`pages_cache.child_block_count` — 12 rows: 01ARZ3NDEKTSV4RRFFQ69G5FAV',
    )
  })

  it('offers no bug report on a clean result', async () => {
    const user = userEvent.setup()
    const { container } = render(<Harness />)

    await user.click(screen.getByTestId('integrity-run-button'))
    await screen.findByText(t('integrity.cleanTitle'))

    expect(screen.getByTestId('integrity-copy-button')).toBeInTheDocument()
    expect(screen.queryByTestId('integrity-report-bug-button')).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('surfaces a clipboard failure instead of claiming the copy worked', async () => {
    const user = userEvent.setup()
    mockedWriteText.mockRejectedValue(new Error('clipboard unavailable'))
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))
    await screen.findByText(t('integrity.cleanTitle'))

    await user.click(screen.getByTestId('integrity-copy-button'))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('integrity.copyFailed'))
    })
    expect(mockedToastSuccess).not.toHaveBeenCalled()
  })

  it('surfaces an IPC rejection and holds no result', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        // `AppError::Database` reaches the frontend as a plain object, not an
        // `Error` — `typedError` rethrows only real `Error`s.
        compute_reconciliation_report: () =>
          Promise.reject({ kind: 'database', message: 'no such table: agenda_cache' }),
      }),
    )
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByTestId('integrity-run-button'))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('integrity.runFailed'))
    })
    expect(screen.queryByTestId('integrity-summary')).not.toBeInTheDocument()
    expect(screen.queryByText(t('integrity.cleanTitle'))).not.toBeInTheDocument()
    expect(screen.queryByTestId('integrity-copy-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('integrity-report-bug-button')).not.toBeInTheDocument()
    // The Run button comes back so the user can retry.
    expect(screen.getByTestId('integrity-run-button')).toBeEnabled()
  })

  it('has no a11y violations with a diverged result and its Report a bug button', async () => {
    mockReport(DIVERGED)
    const user = userEvent.setup()
    const { container } = render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))
    await screen.findByTestId('integrity-report-bug-button')

    expect(await axe(container)).toHaveNoViolations()
  })
})

// The report in plain words: two groups, each table by its name and
// problem, one rebuilt-versus-stored pair on the screen and never in the copy,
// and a Rebuild that replaces the report with the one it leaves.
const STALE_SEARCH_TEXT = 'Meeting notes with Ana about the budget'
const FIRST_STALE_ROW = '01KNHVPXFE9T6SFZMNJXAYAPMJ'

const STALE_SEARCH_ROWS: ArtefactDivergences = {
  artefact: 'fts_blocks.stripped',
  count: 27,
  sample_keys: ['01KNHVPXFE9T6SFZMNJXAYAPMJ'],
}

const ENGINE_ROWS: ArtefactDivergences = {
  artefact: 'engine.blocks.content',
  count: 3,
  sample_keys: ['01SPACE / 01BLOCK'],
}

const MIXED: ReconciliationReport = {
  blocks_scanned: 2441,
  today: '2026-11-11',
  total_divergences: 30,
  artefacts: [STALE_SEARCH_ROWS, ENGINE_ROWS],
  samples: [
    {
      artefact: 'fts_blocks.stripped',
      key: FIRST_STALE_ROW,
      expected: STALE_SEARCH_TEXT,
      actual: '**Meeting** notes with [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]',
    },
  ],
}

const STALE_SEARCH_ONLY: ReconciliationReport = {
  ...MIXED,
  total_divergences: 27,
  artefacts: [STALE_SEARCH_ROWS],
}

describe('IntegrityCheckSection in plain words (#6488)', () => {
  it('says how many search-index rows are out of date, in one sentence', async () => {
    mockReport(STALE_SEARCH_ONLY)
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByTestId('integrity-run-button'))

    expect(await screen.findByTestId('integrity-summary')).toHaveTextContent(
      '27 rows in the search index are out of date (rebuildable). 2441 blocks checked on 2026-11-11.',
    )
    expect(screen.queryByTestId('integrity-group-engine')).not.toBeInTheDocument()
  })

  it('groups caches apart from the engine, each saying what it is and what to do', async () => {
    mockReport(MIXED)
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByTestId('integrity-run-button'))

    expect(await screen.findByTestId('integrity-summary')).toHaveTextContent(
      '27 rows in the search index are out of date (rebuildable). 3 rows disagree with the sync engine. 2441 blocks checked on 2026-11-11.',
    )
    const caches = within(screen.getByTestId('integrity-group-rebuildable'))
    expect(
      caches.getByRole('heading', { name: t('integrity.groupRebuildableTitle') }),
    ).toBeInTheDocument()
    expect(caches.getByText(t('integrity.groupRebuildableAction'))).toBeInTheDocument()
    expect(caches.getByText('Search index: text indexed with an older rule')).toBeInTheDocument()
    expect(caches.getByText('27 rows diverged in fts_blocks.stripped')).toBeInTheDocument()

    const engine = within(screen.getByTestId('integrity-group-engine'))
    expect(
      engine.getByRole('heading', { name: t('integrity.groupEngineTitle') }),
    ).toBeInTheDocument()
    expect(engine.getByText(t('integrity.groupEngineAction'))).toBeInTheDocument()
    expect(engine.getByText('Blocks: values that differ from the sync engine')).toBeInTheDocument()
  })

  it('shows the rebuilt and stored text on screen and leaves both out of the copy', async () => {
    mockReport(MIXED)
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    const sample = await screen.findByTestId('integrity-sample')
    expect(sample).toHaveTextContent(`Expected: ${STALE_SEARCH_TEXT}`)
    expect(sample).toHaveTextContent('Found: **Meeting** notes with')

    await user.click(screen.getByTestId('integrity-copy-button'))
    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledTimes(1)
    })
    const copied = mockedWriteText.mock.calls[0]?.[0] ?? ''
    expect(copied).toContain('`fts_blocks.stripped` — 27 rows: 01KNHVPXFE9T6SFZMNJXAYAPMJ')
    expect(copied).not.toContain('Meeting')
  })

  it('copies one group on its own from the button inside it', async () => {
    mockReport(MIXED)
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    await user.click(await screen.findByTestId('integrity-group-copy-engine'))
    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledTimes(1)
    })
    const copied = mockedWriteText.mock.calls[0]?.[0] ?? ''
    expect(copied).toContain('3 divergences over 2441 blocks scanned, 2026-11-11.')
    expect(copied).toContain('`engine.blocks.content` — 3 rows: 01SPACE / 01BLOCK')
    expect(copied).not.toContain('fts_blocks.stripped')
  })

  it('rebuilds the caches and shows the report the rebuild leaves', async () => {
    const rebuild = vi.fn(() => CLEAN)
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        compute_reconciliation_report: () => STALE_SEARCH_ONLY,
        rebuild_derived_state: rebuild,
      }),
    )
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    await user.click(await screen.findByTestId('integrity-rebuild-button'))

    expect(await screen.findByText(t('integrity.cleanTitle'))).toBeInTheDocument()
    expect(rebuild).toHaveBeenCalledTimes(1)
    // It appends no op, so no change-feed event drops the views' caches.
    expect(vi.mocked(invalidateDerivedCaches)).toHaveBeenCalledTimes(1)
    expect(mockedToastSuccess).toHaveBeenCalledWith(t('integrity.rebuilt'))
    expect(screen.queryByTestId('integrity-rebuild-button')).not.toBeInTheDocument()
  })

  it('offers no rebuild when only the engine disagrees', async () => {
    mockReport({ ...MIXED, total_divergences: 3, artefacts: [ENGINE_ROWS] })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    await screen.findByTestId('integrity-group-engine')
    expect(screen.queryByTestId('integrity-rebuild-button')).not.toBeInTheDocument()
  })

  it('surfaces a rebuild rejection and keeps the report it had', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        compute_reconciliation_report: () => STALE_SEARCH_ONLY,
        rebuild_derived_state: () => Promise.reject({ kind: 'database', message: 'busy' }),
      }),
    )
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    await user.click(await screen.findByTestId('integrity-rebuild-button'))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('integrity.rebuildFailed'))
    })
    expect(vi.mocked(invalidateDerivedCaches)).not.toHaveBeenCalled()
    expect(screen.getByTestId('integrity-group-rebuildable')).toBeInTheDocument()
    expect(screen.getByTestId('integrity-rebuild-button')).toBeEnabled()
  })

  it('has no a11y violations with both groups and the Rebuild button', async () => {
    mockReport(MIXED)
    const user = userEvent.setup()
    const { container } = render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))
    await screen.findByTestId('integrity-rebuild-button')

    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('IntegrityCheckSection non-standard ids (#6488)', () => {
  it('says how many blocks bulk Trash actions skip, and offers no rebuild for them', async () => {
    mockReport({
      blocks_scanned: 2441,
      today: '2026-11-11',
      total_divergences: 2,
      artefacts: [{ artefact: 'blocks.id_form', count: 2, sample_keys: ['01lower', '01other'] }],
    })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    expect(await screen.findByTestId('integrity-summary')).toHaveTextContent(
      '2 blocks have ids in a non-standard form (bulk Trash actions skip them). 2441 blocks checked on 2026-11-11.',
    )
    const ids = within(screen.getByTestId('integrity-group-ids'))
    expect(ids.getByRole('heading', { name: t('integrity.groupIdsTitle') })).toBeInTheDocument()
    expect(ids.getByText('Blocks: ids in a non-standard form')).toBeInTheDocument()
    expect(screen.queryByTestId('integrity-rebuild-button')).not.toBeInTheDocument()
  })
})

describe('IntegrityCheckSection records no rebuild writes', () => {
  it('gives the attachment files and the spaces list their own advice, and offers no rebuild for them', async () => {
    mockReport({
      blocks_scanned: 2441,
      today: '2026-11-11',
      total_divergences: 3,
      artefacts: [
        { artefact: 'attachment_blobs.refcount', count: 2, sample_keys: ['abc123'] },
        { artefact: 'spaces.row', count: 1, sample_keys: ['01SPACE'] },
      ],
    })
    const user = userEvent.setup()
    const { container } = render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    expect(await screen.findByTestId('integrity-summary')).toHaveTextContent(
      '3 records of your attachment files or spaces do not match your notes (a rebuild does not fix them). 2441 blocks checked on 2026-11-11.',
    )
    const records = within(screen.getByTestId('integrity-group-records'))
    expect(
      records.getByRole('heading', { name: t('integrity.groupRecordsTitle') }),
    ).toBeInTheDocument()
    expect(records.getByText(t('integrity.groupRecordsDetail'))).toBeInTheDocument()
    expect(records.getByText(t('integrity.groupRecordsAction'))).toBeInTheDocument()
    expect(records.getByText('Attachment files: counts out of date')).toBeInTheDocument()
    expect(records.getByText('Spaces list: rows missing or left behind')).toBeInTheDocument()
    expect(screen.queryByTestId('integrity-group-rebuildable')).not.toBeInTheDocument()
    expect(screen.queryByTestId('integrity-rebuild-button')).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('IntegrityCheckSection sample keys and id samples (#6488)', () => {
  it('shows three keys and how many rows more, and copies every key', async () => {
    const keys = Array.from({ length: 10 }, (_k, i) => `01KNHVPXFE9T6SFZMNJXAYAP0${i}`)
    mockReport({
      ...STALE_SEARCH_ONLY,
      artefacts: [{ ...STALE_SEARCH_ROWS, sample_keys: keys }],
    })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    expect(
      await screen.findByText(
        'Examples: 01KNHVPXFE9T6SFZMNJXAYAP00, 01KNHVPXFE9T6SFZMNJXAYAP01, 01KNHVPXFE9T6SFZMNJXAYAP02 and 24 more',
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByTestId('integrity-copy-button'))
    await waitFor(() => {
      expect(mockedWriteText).toHaveBeenCalledTimes(1)
    })
    expect(mockedWriteText.mock.calls[0]?.[0] ?? '').toContain(keys.join(', '))
  })

  it('shows a non-standard id as found, with the form it should have', async () => {
    mockReport({
      blocks_scanned: 2441,
      today: '2026-11-11',
      total_divergences: 1,
      artefacts: [
        { artefact: 'blocks.id_form', count: 1, sample_keys: ['01aaaaaaaaaaaaaaaaaaaaaaaa'] },
      ],
      samples: [
        {
          artefact: 'blocks.id_form',
          key: '01aaaaaaaaaaaaaaaaaaaaaaaa',
          expected: 'uppercase ids',
          actual: 'id = 01aaaaaaaaaaaaaaaaaaaaaaaa',
        },
      ],
    })
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByTestId('integrity-run-button'))

    expect(await screen.findByTestId('integrity-sample')).toHaveTextContent(
      'Found: 01aaaaaaaaaaaaaaaaaaaaaaaa (expected 01AAAAAAAAAAAAAAAAAAAAAAAA)',
    )
    expect(screen.queryByText(/^Expected:/)).not.toBeInTheDocument()
  })
})
