import { invoke } from '@tauri-apps/api/core'
import JSZip from 'jszip'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makePageHeading } from '@/__tests__/fixtures'
import {
  mockInvokeCommands,
  strictInvokeFallback,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import type { PropertyRow } from '@/lib/bindings'
import {
  exportAllSpacesAsZip,
  exportGraphAsZip,
  pageMarkdownForCopy,
  resolveAttachmentRefsForCopy,
  sanitizeSegment,
} from '@/lib/export-graph'
import { scanAttachmentRefs } from '@/lib/import-attachments'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// Mocked so the ordering test below can observe when it fires
// relative to `export_page_markdown`; every other test gets a no-op
// resolved flush (reset in `beforeEach`) so existing assertions are
// unaffected.
vi.mock('@/lib/active-draft-flush', () => ({
  flushActiveDraft: vi.fn(),
}))

import { flushActiveDraft } from '@/lib/active-draft-flush'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'

const mockedInvoke = vi.mocked(invoke)
const mockedLogger = vi.mocked(logger)
const mockedFlushActiveDraft = vi.mocked(flushActiveDraft)

// Canonical active-space ULID. `exportGraphAsZip` is required-active (b1):
// the page fetch only runs for an active space.
const SPACE_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

/** A space with no property definitions of its own. */
const NO_DEFS = { items: [], next_cursor: null, has_more: false, total_count: null }

/**
 * Install the commands an export fires.
 *
 * `read_attachment` is the one that cannot be a handler key: it answers a
 * raw-byte `tauri::ipc::Response`, which carries no `specta::Type`, so it has
 * no generated binding and is not part of `CommandReturns`. It is modelled in
 * the FALLBACK instead — the same place `pageRowInvokeFallback` models
 * `load_page_subtree` — and only when a test passes the bytes it expects back;
 * `invoke` resolves that command as an ArrayBuffer, never a JSON
 * `number[]`. Every other unstubbed command still fails by name.
 */
function stubExport(handlers: TypedInvokeHandlers, attachmentBytes?: Uint8Array): void {
  mockedInvoke.mockImplementation(
    mockInvokeCommands(
      { list_property_defs: () => NO_DEFS, list_all_tags_in_space: () => [], ...handlers },
      {
        fallback: (command) =>
          command === 'read_attachment' && attachmentBytes
            ? Promise.resolve(attachmentBytes.buffer)
            : strictInvokeFallback(command),
      },
    ),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mockedFlushActiveDraft.mockResolvedValue(undefined)
})

describe('exportGraphAsZip', () => {
  it('creates a ZIP blob with markdown files for each page', async () => {
    // Mock list_all_pages_in_space to return 2 pages
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'My Notes' }),
        makePageHeading({ id: 'P2', content: 'Journal' }),
      ],
      export_page_markdown: () => '# Test content',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)

    expect(blob).toBeInstanceOf(Blob)
    expect(blob.size).toBeGreaterThan(0)
    // Verify export_page_markdown was called for each page
    const exportCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'export_page_markdown')
    expect(exportCalls).toHaveLength(2)
  })

  it('handles duplicate page names with ULID suffix', async () => {
    // Use realistic 26-char Crockford-base32 ULIDs; the exporter slices the
    // first 8 chars onto the duplicate filename to disambiguate.
    const ulid1 = '01HZA1B2C3D4E5F6G7H8J9K0M1'
    const ulid2 = '01HZA9X8Y7W6V5T4S3R2Q1P0N9'
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: ulid1, content: 'Same Name' }),
        makePageHeading({ id: ulid2, content: 'Same Name' }),
      ],
      export_page_markdown: () => '# Content',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    expect(blob).toBeInstanceOf(Blob)

    // Inspect the ZIP — a regression that collapsed duplicates into a single
    // overwritten entry must fail this test.
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)
    const sameNameMd = filenames.filter((f) => f.startsWith('Same Name') && f.endsWith('.md'))
    expect(sameNameMd).toHaveLength(2)
    // Two distinct entries — proves no overwrite/collision occurred.
    expect(new Set(sameNameMd).size).toBe(2)
    // At least one filename must carry a ULID-derived disambiguator suffix
    // (Crockford base32, excludes I/L/O/U). The exporter takes id.slice(0, 8).
    expect(sameNameMd.some((f) => /_[0-9A-HJKMNP-TV-Z]{8}\.md$/.test(f))).toBe(true)
  })

  it('re-checks the suffixed path so a 3-way same-millisecond collision never overwrites an entry (#2723)', async () => {
    // Three pages sharing a title, with ULIDs whose first 8 chars (the
    // timestamp component) are IDENTICAL — exactly what a bulk import's
    // single chunk transaction produces. Before #2723 the 3rd page's
    // id-suffixed candidate collided with the 2nd's and was never
    // re-checked, so `zip.file()` silently overwrote the 2nd entry.
    const ulid1 = '01HZA1B2C3AAAAAAAAAAAAAAAA'
    const ulid2 = '01HZA1B2C3BBBBBBBBBBBBBBBB'
    const ulid3 = '01HZA1B2C3CCCCCCCCCCCCCCCC'
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: ulid1, content: 'Same Name' }),
        makePageHeading({ id: ulid2, content: 'Same Name' }),
        makePageHeading({ id: ulid3, content: 'Same Name' }),
      ],
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        return `# ${id}`
      },
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)
    const sameNameMd = filenames.filter((f) => f.startsWith('Same Name') && f.endsWith('.md'))

    // All three pages must land as distinct entries — none silently dropped.
    expect(sameNameMd).toHaveLength(3)
    expect(new Set(sameNameMd).size).toBe(3)

    // Content round-trips correctly for every entry — proves no entry was
    // overwritten by a colliding path (the failure mode #2723 fixes).
    // A missing entry is the very failure mode under test, so name it here
    // rather than letting `?.` fold it into `undefined` and reporting it
    // below as a content mismatch.
    const contents = await Promise.all(
      sameNameMd.map((f) => {
        const entry = unzipped.file(f)
        if (!entry) throw new Error(`export zip is missing entry ${f}`)
        return entry.async('string')
      }),
    )
    expect(new Set(contents)).toEqual(new Set([`# ${ulid1}`, `# ${ulid2}`, `# ${ulid3}`]))
  })

  it('advances the collision counter UPWARD so a 4-way same-millisecond collision yields -2 then -3 (#2723)', async () => {
    // Four pages sharing a title AND the first 8 chars of their ULID, which is
    // what the disambiguation counter exists for: the id-suffixed candidate
    // `Same Name_01HZA1B2` is taken by page 2, so pages 3 and 4 fall through to
    // the `-<n>` counter. Pinning the EXACT emitted names (not just "4 distinct
    // entries") is what makes the counter's direction observable — a counter
    // that walked downward (2, 1, 0, …) would still produce four distinct
    // names, but they would be `-2` then `-1`, i.e. a suffix sequence that
    // marches toward and then past zero into negatives on a busier collision.
    const ulid1 = '01HZA1B2AAAAAAAAAAAAAAAAAA'
    const ulid2 = '01HZA1B2BBBBBBBBBBBBBBBBBB'
    const ulid3 = '01HZA1B2CCCCCCCCCCCCCCCCCC'
    const ulid4 = '01HZA1B2DDDDDDDDDDDDDDDDDD'
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: ulid1, content: 'Dup' }),
        makePageHeading({ id: ulid2, content: 'Dup' }),
        makePageHeading({ id: ulid3, content: 'Dup' }),
        makePageHeading({ id: ulid4, content: 'Dup' }),
      ],
      export_page_markdown: () => '# c',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(Object.keys(unzipped.files).toSorted()).toEqual([
      '.agaric/',
      '.agaric/space.json',
      'Dup.md',
      'Dup_01HZA1B2-2.md',
      'Dup_01HZA1B2-3.md',
      'Dup_01HZA1B2.md',
    ])
  })

  it('tracks `seen` case-insensitively so `API` and `api` do not clash on extraction (#2723)', async () => {
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'API' }),
        makePageHeading({ id: 'P2', content: 'api' }),
      ],
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        return `# ${id}`
      },
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)
    const mdFiles = filenames.filter((f) => f.endsWith('.md'))

    // Two distinct entries whose lowercased names differ, so extraction on a
    // case-insensitive filesystem (Windows/macOS) can't clash them.
    expect(mdFiles).toHaveLength(2)
    const lowered = mdFiles.map((f) => f.toLowerCase())
    expect(new Set(lowered).size).toBe(2)
  })

  it('splits a namespaced title into nested folders (#1446 Part A)', async () => {
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Project/Backend/API' }),
      ],
      export_page_markdown: () => '# content',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)

    // The namespace `/` must become nested folders, NOT the old flat `_`.
    expect(filenames).toContain('Project/Backend/API.md')
    expect(filenames).not.toContain('Project_Backend_API.md')
  })

  it('sanitizes illegal chars per segment but keeps the `/` separators', async () => {
    stubExport({
      // A namespace whose segments carry genuinely-illegal filename chars.
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Foo:bar/Baz?qux/A*PI' }),
      ],
      export_page_markdown: () => '# content',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)

    // `:`, `?`, `*` sanitized to `_` within each segment; `/` preserved.
    expect(filenames).toContain('Foo_bar/Baz_qux/A_PI.md')
  })

  it('neutralizes path-traversal segments in a crafted title (#1446 Part A — Zip-Slip)', async () => {
    stubExport({
      // A malicious title attempting to escape the ZIP root on extraction.
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: '../../etc/passwd' })],
      export_page_markdown: () => '# content',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)

    // No emitted entry may contain a `..` traversal segment — the `..` parts are
    // neutralized to `Untitled`, keeping the archive contained.
    expect(filenames.every((f) => !f.split('/').includes('..'))).toBe(true)
    expect(filenames).toContain('Untitled/Untitled/etc/passwd.md')
  })

  it('maps an absolute-looking title’s LEADING EMPTY segment to Untitled instead of dropping it', async () => {
    // `'/etc/x'.split('/')` yields a leading EMPTY segment, and `sanitizeSegment`
    // turns that into `'Untitled'`, so nothing is ever dropped and the archive
    // gains an extra level. Two doc comments in `export-graph.ts` used to assert
    // the opposite ("Empty segments … are dropped" / "A leading empty segment
    // (absolute `/etc/...`) is already dropped by the caller's `filter`"); #3798
    // fixed them to match the code and removed the provably-dead filter they
    // described. This test pins what the code ACTUALLY does: a later "fix" that
    // made `sanitizeSegment` return `''` for an empty segment would silently
    // change `/etc/x.md`'s depth in the archive. The Zip-Slip test above does NOT
    // cover this — `../../etc/passwd` has no empty segment, it exercises the
    // dots-only branch of the sanitizer.
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: '/etc/x' })],
      export_page_markdown: () => '# content',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    // The implicit directory entries are pinned too: they are what makes the
    // extra `Untitled/` level (i.e. the NOT-dropped empty segment) visible.
    expect(Object.keys(unzipped.files).toSorted()).toEqual([
      'Untitled/',
      'Untitled/etc/',
      'Untitled/etc/x.md',
    ])
  })

  it('emits inline-image attachment bytes and rewrites to a portable path (#1490)', async () => {
    const attId = '01HZX9P3QABCDEF0123456789'
    stubExport(
      {
        list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Project/Notes' })],
        export_page_markdown: () => `![shot](attachment:${attId})`,
        read_attachment_meta: () => ({
          id: attId,
          block_id: 'B1',
          filename: 'shot.png',
          mime_type: 'image/png',
          size_bytes: 3,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }),
      },
      new Uint8Array([1, 2, 3]),
    )

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)

    // The attachment bytes land under assets/<id>/, so they never collide.
    const assetName = `assets/${attId}/shot.png`
    expect(filenames).toContain(assetName)
    const assetFile = unzipped.file(assetName)
    expect(assetFile).not.toBeNull()
    const assetBytes = await assetFile?.async('uint8array')
    expect(assetBytes && Array.from(assetBytes)).toEqual([1, 2, 3])

    // The page (one folder deep) rewrites the ref to a relative portable path.
    const md = await unzipped.file('Project/Notes.md')?.async('string')
    expect(md).toBe(`![shot](../${assetName})`)
    expect(md).not.toContain('attachment:')
  })

  it('leaves an inline-image ref unchanged when its attachment cannot be read (#1490)', async () => {
    const attId = '01HZX9P3QABCDEF0123456789'
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Notes' })],
      export_page_markdown: () => `![x](attachment:${attId})`,
      read_attachment_meta: () => {
        throw new Error('gone')
      },
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const md = await unzipped.file('Notes.md')?.async('string')
    // Unresolvable attachment → original ref preserved, nothing dropped.
    expect(md).toBe(`![x](attachment:${attId})`)
    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'export-graph',
      'attachment export failed',
      { attachmentId: attId },
      expect.any(Error),
    )
  })

  it('emits a block-scoped (non-inline) file attachment link and rewrites it, keeping it a plain link (#2961)', async () => {
    const attId = 'ATT_9'
    stubExport(
      {
        list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Project/Notes' })],
        export_page_markdown: () => `[report.pdf](attachment:${attId})`,
        read_attachment_meta: () => ({
          id: attId,
          block_id: 'B1',
          filename: 'report.pdf',
          mime_type: 'application/pdf',
          size_bytes: 3,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }),
      },
      new Uint8Array([9, 8, 7]),
    )

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)

    // The attachment bytes land under assets/<id>/, so they never collide.
    const assetName = `assets/${attId}/report.pdf`
    expect(filenames).toContain(assetName)
    const assetFile = unzipped.file(assetName)
    expect(assetFile).not.toBeNull()
    const assetBytes = await assetFile?.async('uint8array')
    expect(assetBytes && Array.from(assetBytes)).toEqual([9, 8, 7])

    // The page (one folder deep) rewrites the ref to a relative portable path,
    // preserving it as a PLAIN link (no leading `!`) — not an image.
    const md = await unzipped.file('Project/Notes.md')?.async('string')
    expect(md).toBe(`[report.pdf](../${assetName})`)
    expect(md).not.toContain('attachment:')
    expect(md?.startsWith('!')).toBe(false)
  })

  it('writes each file at assets/<id>/<name> and points an attachments value at it (#6277 G3)', async () => {
    const attId = 'ATT_G3'
    stubExport(
      {
        list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Project/Notes' })],
        export_page_markdown: () =>
          `---\nattachments: ["[report.pdf](attachment:${attId})"]\n---\n\n` +
          `See it\n  attachments:: [report.pdf](attachment:${attId})\n`,
        read_attachment_meta: () => ({
          id: attId,
          block_id: 'B1',
          filename: 'report.pdf',
          mime_type: 'application/pdf',
          size_bytes: 3,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }),
      },
      new Uint8Array([9, 8, 7]),
    )

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    expect(Object.keys(unzipped.files)).toContain(`assets/${attId}/report.pdf`)
    const md = await unzipped.file('Project/Notes.md')?.async('string')
    expect(md).toBe(
      `---\nattachments: ["[report.pdf](../assets/${attId}/report.pdf)"]\n---\n\n` +
        `See it\n  attachments:: [report.pdf](../assets/${attId}/report.pdf)\n`,
    )
  })

  it('writes a file link whose name holds a parenthesis so a folder import reads it (#6032)', async () => {
    const attId = 'ATT_SP'
    stubExport(
      {
        list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Project/Notes' })],
        export_page_markdown: () => `[paper](attachment:${attId})`,
        read_attachment_meta: () => ({
          id: attId,
          block_id: 'B1',
          filename: 'paper(v2.pdf',
          mime_type: 'application/pdf',
          size_bytes: 3,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }),
      },
      new Uint8Array([9, 8, 7]),
    )

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const assetName = `assets/${attId}/paper(v2.pdf`
    expect(Object.keys(unzipped.files)).toContain(assetName)
    const md = (await unzipped.file('Project/Notes.md')?.async('string')) ?? ''
    expect(scanAttachmentRefs(md)).toEqual([`../${assetName}`])
  })

  it('collapses path separators in an attachment filename so the asset name cannot escape assets/ (#2961 Zip-Slip)', async () => {
    const attId = 'ATT_EVIL'
    stubExport(
      {
        list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Notes' })],
        export_page_markdown: () => `[doc](attachment:${attId})`,
        read_attachment_meta: () => ({
          id: attId,
          block_id: 'B1',
          // A traversal-shaped filename (settable via rename_attachment).
          filename: '../../evil.sh',
          mime_type: 'text/x-sh',
          size_bytes: 1,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }),
      },
      new Uint8Array([1]),
    )

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)

    // Every emitted entry stays inside assets/ (or is a page .md) — no entry
    // contains a `/../` traversal or starts with `..`.
    for (const name of filenames) {
      expect(name.includes('/../')).toBe(false)
      expect(name.startsWith('..')).toBe(false)
    }
    // The asset lands under assets/ with `/` collapsed to `_`.
    expect(filenames).toContain(`assets/${attId}/.._.._evil.sh`)
  })

  it('leaves a block-scoped file link unchanged when its attachment cannot be read (#2961)', async () => {
    const attId = 'ATT_GONE'
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Notes' })],
      export_page_markdown: () => `[missing.pdf](attachment:${attId})`,
      read_attachment_meta: () => {
        throw new Error('gone')
      },
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const md = await unzipped.file('Notes.md')?.async('string')
    // Unresolvable attachment → original ref preserved, nothing dropped.
    expect(md).toBe(`[missing.pdf](attachment:${attId})`)
    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'export-graph',
      'attachment export failed',
      { attachmentId: attId },
      expect.any(Error),
    )
  })

  it('resolves both an inline image ref and a block-file link on the same page, keeping each form distinct (#2961)', async () => {
    const imgId = 'ATT_IMG'
    const fileId = 'ATT_FILE'
    stubExport(
      {
        list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Mixed' })],
        export_page_markdown: () =>
          `![shot](attachment:${imgId})\n\n- [report.pdf](attachment:${fileId})`,
        read_attachment_meta: (args) => {
          const id = args['attachmentId'] as string
          return {
            id,
            block_id: 'B1',
            filename: id === imgId ? 'shot.png' : 'report.pdf',
            mime_type: id === imgId ? 'image/png' : 'application/pdf',
            size_bytes: 1,
            fs_path: 'x',
            created_at: 0,
            content_hash: null,
          }
        },
      },
      new Uint8Array([1]),
    )

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const md = await unzipped.file('Mixed.md')?.async('string')

    expect(md).toContain(`![shot](assets/${imgId}/shot.png)`)
    expect(md).toContain(`- [report.pdf](assets/${fileId}/report.pdf)`)
    expect(md).not.toContain('attachment:')
  })

  it('returns empty ZIP when no pages exist', async () => {
    stubExport({ list_all_pages_in_space: () => [] })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    expect(blob).toBeInstanceOf(Blob)
  })

  it('skips and logs pages whose export fails, returning the rest', async () => {
    // Pin the partial-export contract: a single per-page IPC failure
    // must not reject the whole export. The successful pages still land in the
    // ZIP and the failure is surfaced through `logger.warn` with the page id.
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Good One' }),
        makePageHeading({ id: 'P2', content: 'Broken' }),
        makePageHeading({ id: 'P3', content: 'Good Two' }),
      ],
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        if (id === 'P2') throw new Error('boom')
        return `# ${id}`
      },
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)

    expect(filenames).toContain('Good One.md')
    expect(filenames).toContain('Good Two.md')
    expect(filenames).not.toContain('Broken.md')

    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'export-graph',
      'page export failed',
      { pageId: 'P2' },
      expect.any(Error),
    )
  })

  it('short-circuits to an empty ZIP with no active space, never calling list_all_pages_in_space (b1)', async () => {
    // b1 — the page fetch is required-active. With `spaceId == null` the
    // export must short-circuit to an empty page set (an empty but valid ZIP)
    // WITHOUT dispatching `list_all_pages_in_space` (a Global scope would be
    // rejected by the backend).
    stubExport({})

    const { blob } = await exportGraphAsZip(null)

    expect(blob).toBeInstanceOf(Blob)
    expect(mockedInvoke).not.toHaveBeenCalledWith('list_all_pages_in_space', expect.anything())
  })

  it('reports a CLEAN empty result (no skips, no export-report.txt) with no active space (b1)', async () => {
    // The no-active-space short-circuit substitutes a hand-built empty
    // accumulation for the real per-space export. Its two entry lists must be
    // genuinely EMPTY, not merely present: a non-empty stand-in would be
    // reported to the caller as skipped work that never existed, and would
    // additionally cause an `export-report.txt` to be written into an
    // otherwise-empty ZIP.
    stubExport({})

    const result = await exportGraphAsZip(null)

    expect(result.exportedPages).toBe(0)
    expect(result.skippedPages).toBe(0)
    expect(result.skippedAttachments).toBe(0)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(Object.keys(unzipped.files)).toEqual([])
  })

  it('falls back to an Untitled path for a page with no content', async () => {
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: null })],
      export_page_markdown: () => '# untitled page',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(Object.keys(unzipped.files)).toEqual(['Untitled.md'])
  })

  it('reads a shared attachment ONCE even when several pages reference it (#1490 asset cache)', async () => {
    // `emittedAssets` is threaded across every page of a space precisely so a
    // logo referenced from 50 pages costs one `read_attachment` round-trip and
    // one ZIP entry, not 50 of each. Without the cache short-circuit the bytes
    // are re-fetched (and the same ZIP entry re-written) once per referencing
    // page.
    const attId = '01HZX9P3QABCDEF0123456789'
    stubExport(
      {
        list_all_pages_in_space: () => [
          makePageHeading({ id: 'P1', content: 'One' }),
          makePageHeading({ id: 'P2', content: 'Two' }),
          makePageHeading({ id: 'P3', content: 'Three' }),
        ],
        export_page_markdown: () => `![logo](attachment:${attId})`,
        read_attachment_meta: () => ({
          id: attId,
          block_id: 'B1',
          filename: 'logo.png',
          mime_type: 'image/png',
          size_bytes: 3,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }),
      },
      new Uint8Array([1, 2, 3]),
    )

    const { blob } = await exportGraphAsZip(SPACE_ID)

    const metaCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'read_attachment_meta')
    const byteCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'read_attachment')
    expect(metaCalls).toHaveLength(1)
    expect(byteCalls).toHaveLength(1)

    // …and all three pages still link to the one shared asset.
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())
    const assetName = `assets/${attId}/logo.png`
    expect(Object.keys(unzipped.files)).toContain(assetName)
    for (const page of ['One.md', 'Two.md', 'Three.md']) {
      expect(await unzipped.file(page)?.async('string')).toBe(`![logo](${assetName})`)
    }
  })

  it('does not count a malformed ref alongside a valid one as a skipped attachment (#2965)', async () => {
    // A ref whose id fails the shape check is left verbatim in the ZIP's
    // markdown (a ZIP entry is inert — see `resolveAttachmentRefsForCopy` for
    // the clipboard path, which strips it instead). It is NOT an attachment
    // that "could not be read": there is no attachment. Counting it would
    // inflate `skippedAttachments` and fabricate an `export-report.txt` line
    // for an id that was never a real attachment id.
    //
    // The valid ref on the same page is load-bearing: with NO valid ref the
    // whole rewrite pass is short-circuited before the per-ref callback ever
    // sees the malformed one.
    const goodId = '01HZX9P3QABCDEF0123456789'
    stubExport(
      {
        list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Mixed' })],
        export_page_markdown: () => `![ok](attachment:${goodId})\n\n![bad](attachment:../../etc)`,
        read_attachment_meta: () => ({
          id: goodId,
          block_id: 'B1',
          filename: 'ok.png',
          mime_type: 'image/png',
          size_bytes: 1,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }),
      },
      new Uint8Array([7]),
    )

    const result = await exportGraphAsZip(SPACE_ID)

    expect(result.exportedPages).toBe(1)
    expect(result.skippedAttachments).toBe(0)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(unzipped.file('.agaric/export-report.txt')).toBeNull()
    const md = await unzipped.file('Mixed.md')?.async('string')
    expect(md).toBe(`![ok](assets/${goodId}/ok.png)\n\n![bad](attachment:../../etc)`)
  })

  // The focused block's pending debounced content commit must be
  // flushed (and AWAITED) before any page markdown is read, so a just-typed
  // run of keystrokes (most notably via the Ctrl+Shift+E shortcut, which
  // never blurs the editor) isn't silently missing from the export.
  it('awaits flushActiveDraft before reading any page markdown (#2969)', async () => {
    const order: string[] = []
    mockedFlushActiveDraft.mockImplementation(async () => {
      order.push('flush')
    })
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Notes' })],
      export_page_markdown: () => {
        order.push('export')
        return '# content'
      },
    })

    await exportGraphAsZip(SPACE_ID)

    expect(order).toEqual(['flush', 'export'])
  })
})

describe('exportGraphAsZip skip accounting (#2965)', () => {
  it('counts a failed page export, writes export-report.txt naming it, and still returns the successful pages', async () => {
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Good' }),
        makePageHeading({ id: 'P2', content: 'Broken' }),
      ],
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        if (id === 'P2') throw new Error('boom')
        return '# ok'
      },
    })

    const result = await exportGraphAsZip(SPACE_ID)

    expect(result.exportedPages).toBe(1)
    expect(result.skippedPages).toBe(1)
    expect(result.skippedAttachments).toBe(0)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(Object.keys(unzipped.files)).toContain('Good.md')
    const report = await unzipped.file('.agaric/export-report.txt')?.async('string')
    expect(report).toBeDefined()
    expect(report).toContain('Skipped pages (1):')
    expect(report).toContain('Broken')
  })

  it('counts a failed attachment ONCE even when referenced from multiple pages, and lists it in export-report.txt', async () => {
    const attId = 'ATT_GONE'
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Page One' }),
        makePageHeading({ id: 'P2', content: 'Page Two' }),
      ],
      export_page_markdown: () => `[missing](attachment:${attId})`,
      read_attachment_meta: () => {
        throw new Error('gone')
      },
    })

    const result = await exportGraphAsZip(SPACE_ID)

    expect(result.exportedPages).toBe(2)
    expect(result.skippedPages).toBe(0)
    // Same broken attachment referenced from both pages — distinct count, not
    // per-reference.
    expect(result.skippedAttachments).toBe(1)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const report = await unzipped.file('.agaric/export-report.txt')?.async('string')
    expect(report).toBeDefined()
    expect(report).toContain('Skipped attachments (1):')
    expect(report).toContain(attId)
    expect(report).toContain('Page One.md')
  })

  it('does not re-read an attachment whose read already failed on an earlier page', async () => {
    // `emittedAssets` caches the FAILURE (`null`), not just the success path.
    // Without that entry a later page re-reads the same attachment, and a read
    // that succeeds the second time produces a self-contradictory export: one
    // page reports the attachment as missing while another links to its bytes.
    const attId = '01HZX9P3QABCDEF0123456789'
    let metaCalls = 0
    stubExport(
      {
        list_all_pages_in_space: () => [
          makePageHeading({ id: 'P1', content: 'Page One' }),
          makePageHeading({ id: 'P2', content: 'Page Two' }),
        ],
        export_page_markdown: () => `[missing](attachment:${attId})`,
        read_attachment_meta: () => {
          metaCalls += 1
          if (metaCalls === 1) throw new Error('transient')
          return {
            id: attId,
            block_id: 'B1',
            filename: 'logo.png',
            mime_type: 'image/png',
            size_bytes: 1,
            fs_path: 'x',
            created_at: 0,
            content_hash: null,
          }
        },
      },
      new Uint8Array([1]),
    )

    const result = await exportGraphAsZip(SPACE_ID)

    expect(metaCalls).toBe(1)
    expect(result.skippedAttachments).toBe(1)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(Object.keys(unzipped.files)).not.toContain(`assets/${attId}/logo.png`)
    // Both pages keep the original ref — neither links to bytes the other
    // was told were unreadable.
    for (const page of ['Page One.md', 'Page Two.md']) {
      expect(await unzipped.file(page)?.async('string')).toBe(`[missing](attachment:${attId})`)
    }
  })

  it('omits export-report.txt and reports zero skips on the happy path (behavior unchanged)', async () => {
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Fine' })],
      export_page_markdown: () => '# fine',
    })

    const result = await exportGraphAsZip(SPACE_ID)

    expect(result.exportedPages).toBe(1)
    expect(result.skippedPages).toBe(0)
    expect(result.skippedAttachments).toBe(0)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(unzipped.file('.agaric/export-report.txt')).toBeNull()
  })
})

// `export-report.txt` is the ONLY channel through which a user learns that
// part of their export silently went missing, and it is read by a human in a
// text editor after the fact — there is no UI around it to add context. Its
// wording and layout are therefore the artifact's whole contract, and the
// tests above only ever spot-checked it with `toContain`, which cannot see a
// blanked heading, a lost blank-line separator, a collapsed newline join, or
// a section header emitted for a section with nothing in it. These three
// pin the exact bytes for the three shapes the report can take.
const REPORT_PREAMBLE =
  'Agaric export report\n' +
  '\n' +
  'Some items could not be exported and were skipped. Everything else in\n' +
  'this ZIP exported normally.\n' +
  '\n'

describe('export-report.txt exact format (#2965)', () => {
  it('renders the pages-only report verbatim, with no empty attachments section', async () => {
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Good' }),
        makePageHeading({ id: 'P2', content: 'Broken One' }),
        makePageHeading({ id: 'P3', content: 'Broken Two' }),
      ],
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        if (id !== 'P1') throw new Error('boom')
        return '# ok'
      },
    })

    const result = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())

    expect(await unzipped.file('.agaric/export-report.txt')?.async('string')).toBe(
      `${REPORT_PREAMBLE}Skipped pages (2):\n  - Broken One\n  - Broken Two\n`,
    )
  })

  it('renders the attachments-only report verbatim, with no empty pages section', async () => {
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Page One' })],
      export_page_markdown: () => '[missing](attachment:ATT_GONE)',
      read_attachment_meta: () => {
        throw new Error('gone')
      },
    })

    const result = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())

    expect(await unzipped.file('.agaric/export-report.txt')?.async('string')).toBe(
      `${REPORT_PREAMBLE}Skipped attachments (1):\n  - ATT_GONE (referenced in Page One.md)\n`,
    )
  })

  it('renders both sections verbatim, pages first, separated by a blank line', async () => {
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Alpha' }),
        makePageHeading({ id: 'P2', content: 'Beta' }),
      ],
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        if (id === 'P2') throw new Error('boom')
        return '[doc](attachment:ATT_X)'
      },
      read_attachment_meta: () => {
        throw new Error('gone')
      },
    })

    const result = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())

    expect(await unzipped.file('.agaric/export-report.txt')?.async('string')).toBe(
      `${REPORT_PREAMBLE}Skipped pages (1):\n  - Beta\n\nSkipped attachments (1):\n  - ATT_X (referenced in Alpha.md)\n`,
    )
  })
})

describe('exportAllSpacesAsZip (#2964)', () => {
  it('iterates every space and nests each one under its own top-level folder', async () => {
    stubExport({
      list_spaces: () => [
        { id: 'SPACE_A', name: 'Personal', accent_color: null },
        { id: 'SPACE_B', name: 'Work', accent_color: null },
      ],
      list_all_pages_in_space: (args) => {
        const scoped = (args['scope'] as { space_id: string }).space_id
        if (scoped === 'SPACE_A') return [makePageHeading({ id: 'P1', content: 'Notes' })]
        if (scoped === 'SPACE_B') return [makePageHeading({ id: 'P2', content: 'Roadmap' })]
        return []
      },
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        return `# ${id}`
      },
    })

    const result = await exportAllSpacesAsZip()

    expect(result.spaceCount).toBe(2)
    expect(result.exportedPages).toBe(2)
    expect(result.skippedPages).toBe(0)
    expect(result.skippedAttachments).toBe(0)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const filenames = Object.keys(unzipped.files)
    expect(filenames).toContain('Personal/Notes.md')
    expect(filenames).toContain('Work/Roadmap.md')

    // Each space is scoped to its OWN page list — Work's folder never picks
    // up Personal's pages or vice versa.
    const personalMd = await unzipped.file('Personal/Notes.md')?.async('string')
    const workMd = await unzipped.file('Work/Roadmap.md')?.async('string')
    expect(personalMd).toBe('# P1')
    expect(workMd).toBe('# P2')
  })

  it('disambiguates two spaces whose names sanitize to the same folder name', async () => {
    stubExport({
      list_spaces: () => [
        { id: 'SPACE_1AAAAAAA', name: 'Team', accent_color: null },
        { id: 'SPACE_2BBBBBBB', name: 'Team', accent_color: null },
      ],
      list_all_pages_in_space: (args) => {
        const scoped = (args['scope'] as { space_id: string }).space_id
        return [makePageHeading({ id: `P_${scoped}`, content: 'Notes' })]
      },
      export_page_markdown: () => '# content',
    })

    const result = await exportAllSpacesAsZip()
    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const topLevelFolders = new Set(
      Object.keys(unzipped.files)
        .filter((f) => f.endsWith('.md'))
        .map((f) => f.split('/')[0] ?? ''),
    )

    // Two distinct folders — the second space's id-derived suffix
    // disambiguates it from the first, same scheme as duplicate page titles.
    expect(topLevelFolders.size).toBe(2)
    expect(topLevelFolders).toContain('Team')
    expect([...topLevelFolders].some((f) => f !== 'Team' && f.startsWith('Team_'))).toBe(true)
  })

  it('handles the zero-spaces case without producing a silent empty ZIP', async () => {
    stubExport({
      list_spaces: () => [],
    })

    const result = await exportAllSpacesAsZip()

    expect(result.spaceCount).toBe(0)
    expect(result.exportedPages).toBe(0)
    expect(result.blob).toBeInstanceOf(Blob)
    // No per-space page fetch is ever dispatched when there are no spaces.
    expect(mockedInvoke).not.toHaveBeenCalledWith('list_all_pages_in_space', expect.anything())
  })

  it('sums skipped pages/attachments across spaces and writes one combined export-report.txt', async () => {
    stubExport({
      list_spaces: () => [
        { id: 'SPACE_A', name: 'Personal', accent_color: null },
        { id: 'SPACE_B', name: 'Work', accent_color: null },
      ],
      list_all_pages_in_space: (args) => {
        const scoped = (args['scope'] as { space_id: string }).space_id
        if (scoped === 'SPACE_A') return [makePageHeading({ id: 'PA_OK', content: 'Good' })]
        if (scoped === 'SPACE_B') return [makePageHeading({ id: 'PB_BAD', content: 'Broken' })]
        return []
      },
      export_page_markdown: (args) => {
        const id = args['pageId'] as string
        if (id === 'PB_BAD') throw new Error('boom')
        return '# ok'
      },
    })

    const result = await exportAllSpacesAsZip()

    expect(result.exportedPages).toBe(1)
    expect(result.skippedPages).toBe(1)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const report = await unzipped.file('.agaric/export-report.txt')?.async('string')
    expect(report).toBeDefined()
    expect(report).toContain('Broken')
  })

  it('awaits flushActiveDraft before reading any space or page (#2969 parity)', async () => {
    const order: string[] = []
    mockedFlushActiveDraft.mockImplementation(async () => {
      order.push('flush')
    })
    stubExport({
      list_spaces: () => {
        order.push('list_spaces')
        return [{ id: 'SPACE_A', name: 'Personal', accent_color: null }]
      },
      list_all_pages_in_space: () => [],
    })

    await exportAllSpacesAsZip()

    expect(order).toEqual(['flush', 'list_spaces'])
  })

  it('flattens a `/` in a space name to `_` instead of nesting the space folder', async () => {
    // Unlike a page title, a space name is NOT namespaced, so a literal `/` in
    // it is part of the name — nesting on it would scatter one space's pages
    // under a folder shared with any other space whose name starts the same
    // way, and would break the "one top-level folder per space" contract.
    stubExport({
      list_spaces: () => [{ id: 'SPACE_A', name: 'Team/Docs', accent_color: null }],
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Notes' })],
      export_page_markdown: () => '# c',
    })

    const result = await exportAllSpacesAsZip()
    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())

    expect(Object.keys(unzipped.files)).toContain('Team_Docs/Notes.md')
  })

  it('omits export-report.txt entirely when every space exports cleanly', async () => {
    stubExport({
      list_spaces: () => [
        { id: 'SPACE_A', name: 'Personal', accent_color: null },
        { id: 'SPACE_B', name: 'Work', accent_color: null },
      ],
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Notes' })],
      export_page_markdown: () => '# c',
    })

    const result = await exportAllSpacesAsZip()

    expect(result.skippedPages).toBe(0)
    expect(result.skippedAttachments).toBe(0)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    // A skip ledger in a ZIP where nothing was skipped is worse than no
    // ledger: it tells the user their export is incomplete when it is not.
    expect(unzipped.file('.agaric/export-report.txt')).toBeNull()
  })

  it('writes export-report.txt when ONLY attachments were skipped (no page failed)', async () => {
    // The all-spaces report trigger is a disjunction, and this is the arm that
    // a pages-only fixture can never exercise: every page exports fine, yet an
    // attachment inside one of them could not be read.
    stubExport({
      list_spaces: () => [{ id: 'SPACE_A', name: 'Personal', accent_color: null }],
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Notes' })],
      export_page_markdown: () => '[missing](attachment:ATT_GONE)',
      read_attachment_meta: () => {
        throw new Error('gone')
      },
    })

    const result = await exportAllSpacesAsZip()

    expect(result.exportedPages).toBe(1)
    expect(result.skippedPages).toBe(0)
    expect(result.skippedAttachments).toBe(1)

    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(await unzipped.file('.agaric/export-report.txt')?.async('string')).toBe(
      `${REPORT_PREAMBLE}Skipped attachments (1):\n  - ATT_GONE (referenced in Personal/Notes.md)\n`,
    )
  })
})

// #6277 decision 8 — what a file of the ZIP cannot carry goes in `.agaric/`,
// so a folder import of the unzipped export restores it.
describe('the space file and the title line (#6277 decision 8)', () => {
  const def = (key: string, value_type: string, options: string | null = null) => ({
    key,
    value_type,
    options,
    created_at: '2026-01-01T00:00:00.000Z',
    builtin: false,
  })

  async function spaceFile(zip: JSZip, path = '.agaric/space.json'): Promise<unknown> {
    const text = await zip.file(path)?.async('string')
    return text === undefined ? null : JSON.parse(text)
  }

  it("writes the space's own definitions, every page of them, and each title its path does not read back as", async () => {
    stubExport({
      list_property_defs: (args) =>
        args['cursor'] == null
          ? {
              items: [{ ...def('due_date', 'date'), builtin: true }, def('effort', 'number')],
              next_cursor: 'C1',
              has_more: true,
              total_count: null,
            }
          : {
              ...NO_DEFS,
              items: [
                { ...def('stage', 'select', '["a","b"]'), description: 'How far along it is' },
                { ...def('authors', 'text'), multiple: true },
              ],
            },
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'a:b' }),
        makePageHeading({ id: 'P2', content: 'Project/API' }),
        // No path reads back as this title, so recording it would retitle nothing.
        makePageHeading({ id: 'P3', content: 'Q1 / Q2' }),
      ],
      export_page_markdown: () => '- body\n',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(await spaceFile(unzipped)).toEqual({
      propertyDefinitions: [
        { key: 'effort', value_type: 'number', options: null },
        // The description, written only on a key that has one.
        {
          key: 'stage',
          value_type: 'select',
          options: '["a","b"]',
          description: 'How far along it is',
        },
        // The flag, written only on a key that holds several values.
        { key: 'authors', value_type: 'text', options: null, multiple: true },
      ],
      titles: { 'a_b.md': 'a:b' },
    })
  })

  it('writes no flag on a key whose definition says it holds one value, and no description where it has none', async () => {
    stubExport({
      list_property_defs: () => ({
        ...NO_DEFS,
        // A null description would be written as one, which the folder import refuses.
        items: [{ ...def('effort', 'number'), multiple: false, description: null }],
      }),
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Plain' })],
      export_page_markdown: () => '- body\n',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(await spaceFile(unzipped)).toEqual({
      propertyDefinitions: [{ key: 'effort', value_type: 'number', options: null }],
      titles: {},
    })
  })

  // A tag's colour and offered keys are block properties, which no note carries.
  it("writes each tag's colour and offered keys, and no tag that has neither", async () => {
    const tag = (tag_id: string, name: string) => ({
      tag_id,
      name,
      usage_count: 0,
      updated_at: '2026-01-01T00:00:00.000Z',
    })
    const row = (key: string, value: Partial<PropertyRow>): PropertyRow => ({
      key,
      value_text: null,
      value_num: null,
      value_date: null,
      value_ref: null,
      value_bool: null,
      value_list: null,
      ...value,
    })
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Plain' })],
      export_page_markdown: () => '- body\n',
      list_all_tags_in_space: () => [
        tag('T1', 'work'),
        tag('T2', 'bare'),
        tag('T3', 'work/meeting'),
        tag('T4', 'red'),
        tag('T5', 'no-colour'),
        tag('T6', 'empty-colour'),
        tag('T7', 'no-keys'),
        tag('T8', 'unread'),
        tag('T9', 'mixed-keys'),
      ],
      get_batch_properties: (args) => {
        expect(args['blockIds']).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9'])
        return {
          T1: [
            row('color', { value_text: 'accent-blue' }),
            row('tag_properties', { value_list: ['effort', 'owner'] }),
          ],
          T2: [row('note', { value_text: 'kept elsewhere' })],
          T3: [row('tag_properties', { value_list: ['agenda'] })],
          T4: [row('color', { value_text: '#ff0000' })],
          T5: [row('color', {}), row('tag_properties', {})],
          T6: [row('color', { value_text: '' })],
          T7: [row('tag_properties', { value_list: [] })],
          T9: [row('tag_properties', { value_list: ['owner', 3] })],
        }
      },
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(await spaceFile(unzipped)).toEqual({
      propertyDefinitions: [],
      titles: {},
      tags: [
        { name: 'work', color: 'accent-blue', properties: ['effort', 'owner'] },
        { name: 'work/meeting', properties: ['agenda'] },
        { name: 'red', color: '#ff0000' },
        { name: 'mixed-keys', properties: ['owner'] },
      ],
    })
  })

  // The backend refuses a `get_batch_properties` call over MAX_BATCH_BLOCK_IDS ids.
  it('reads the tags of a space holding more tags than one batch takes', async () => {
    const tags = Array.from({ length: MAX_BATCH_BLOCK_IDS + 1 }, (_, i) => ({
      tag_id: `T${i}`,
      name: `tag-${i}`,
      usage_count: 0,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))
    stubExport({
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Plain' })],
      export_page_markdown: () => '- body\n',
      list_all_tags_in_space: () => tags,
      get_batch_properties: (args) => {
        const ids = args['blockIds'] as string[]
        if (ids.length > MAX_BATCH_BLOCK_IDS) throw new Error(`${ids.length} ids in one batch`)
        return ids.includes('T5000')
          ? {
              T5000: [
                {
                  key: 'color',
                  value_text: 'accent-blue',
                  value_num: null,
                  value_date: null,
                  value_ref: null,
                  value_bool: null,
                  value_list: null,
                },
              ],
            }
          : {}
      },
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(await spaceFile(unzipped)).toEqual({
      propertyDefinitions: [],
      titles: {},
      tags: [{ name: 'tag-5000', color: 'accent-blue' }],
    })
  })

  it('writes no space file when the space defines nothing and every path reads back as its title', async () => {
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Plain' }),
        makePageHeading({ id: 'P2', content: 'Project/API' }),
      ],
      export_page_markdown: () => '- body\n',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(Object.keys(unzipped.files).toSorted()).toEqual([
      'Plain.md',
      'Project/',
      'Project/API.md',
    ])
  })

  it('drops the leading `# Title` line, before or after front matter, and no other heading', async () => {
    const markdown: Record<string, string> = {
      P1: '# Notes\n\n- body\n',
      P2: '---\nstage: a\n---\n# Front\n\n- body\n',
      P3: '# Not the title\n\n- body\n',
      P4: '- first\n# Late\n\n- body\n',
      // A rule is no front matter, and front matter that never closes holds no title line.
      P5: '- first\n---\n# Rule\n\n- body\n',
      P6: '---\n# Open\n\n- body\n',
      // No front matter: a title line further in is a heading of the body.
      P7: '- abc\n# Six\n\n- body\n',
      // The blank line `render_page_markdown` writes after front matter.
      P8: '---\nstage: b\n---\n\n# Spaced\n\nbody\n',
    }
    stubExport({
      list_all_pages_in_space: () => [
        makePageHeading({ id: 'P1', content: 'Notes' }),
        makePageHeading({ id: 'P2', content: 'Front' }),
        makePageHeading({ id: 'P3', content: 'Other' }),
        makePageHeading({ id: 'P4', content: 'Late' }),
        makePageHeading({ id: 'P5', content: 'Rule' }),
        makePageHeading({ id: 'P6', content: 'Open' }),
        makePageHeading({ id: 'P7', content: 'Six' }),
        makePageHeading({ id: 'P8', content: 'Spaced' }),
      ],
      export_page_markdown: (args) => markdown[args['pageId'] as string] ?? '',
    })

    const { blob } = await exportGraphAsZip(SPACE_ID)
    const unzipped = await JSZip.loadAsync(await blob.arrayBuffer())

    expect(await unzipped.file('Notes.md')?.async('string')).toBe('- body\n')
    expect(await unzipped.file('Front.md')?.async('string')).toBe('---\nstage: a\n---\n- body\n')
    expect(await unzipped.file('Other.md')?.async('string')).toBe(markdown['P3'])
    expect(await unzipped.file('Late.md')?.async('string')).toBe(markdown['P4'])
    expect(await unzipped.file('Rule.md')?.async('string')).toBe(markdown['P5'])
    expect(await unzipped.file('Open.md')?.async('string')).toBe(markdown['P6'])
    expect(await unzipped.file('Six.md')?.async('string')).toBe(markdown['P7'])
    expect(await unzipped.file('Spaced.md')?.async('string')).toBe('---\nstage: b\n---\n\nbody\n')
  })

  it('gives each space folder of an all-spaces export its own space file, and the root the report', async () => {
    stubExport({
      list_spaces: () => [
        { id: 'SPACE_A', name: 'Personal', accent_color: null },
        { id: 'SPACE_B', name: 'Work', accent_color: null },
      ],
      list_property_defs: (args) =>
        args['spaceId'] === 'SPACE_B' ? { ...NO_DEFS, items: [def('effort', 'number')] } : NO_DEFS,
      list_all_pages_in_space: (args) => {
        const scoped = (args['scope'] as { space_id: string }).space_id
        return scoped === 'SPACE_A'
          ? [makePageHeading({ id: 'PA', content: 'a:b' })]
          : [makePageHeading({ id: 'PB_BAD', content: 'Broken' })]
      },
      export_page_markdown: (args) => {
        if (args['pageId'] === 'PB_BAD') throw new Error('boom')
        return '- body\n'
      },
    })

    const result = await exportAllSpacesAsZip()
    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())

    expect(await spaceFile(unzipped, 'Personal/.agaric/space.json')).toEqual({
      name: 'Personal',
      propertyDefinitions: [],
      titles: { 'a_b.md': 'a:b' },
    })
    expect(await spaceFile(unzipped, 'Work/.agaric/space.json')).toEqual({
      name: 'Work',
      propertyDefinitions: [{ key: 'effort', value_type: 'number', options: null }],
      titles: {},
    })
    expect(await unzipped.file('.agaric/export-report.txt')?.async('string')).toContain(
      'Work/Broken',
    )
    expect(unzipped.file('Work/.agaric/export-report.txt')).toBeNull()
  })

  // The space file is what tells a whole-vault pick its spaces.
  it('names every space folder of an all-spaces export in its space file, one with nothing else to carry too', async () => {
    stubExport({
      list_spaces: () => [{ id: 'SPACE_A', name: 'Team/Docs', accent_color: null }],
      list_all_pages_in_space: () => [makePageHeading({ id: 'P1', content: 'Plain' })],
      export_page_markdown: () => '- body\n',
    })

    const result = await exportAllSpacesAsZip()
    const unzipped = await JSZip.loadAsync(await result.blob.arrayBuffer())

    expect(await spaceFile(unzipped, 'Team_Docs/.agaric/space.json')).toEqual({
      name: 'Team/Docs',
      propertyDefinitions: [],
      titles: {},
    })
  })
})

describe('sanitizeSegment', () => {
  it('leaves an ordinary segment name unchanged', () => {
    expect(sanitizeSegment('My Notes')).toBe('My Notes')
  })

  it('still strips illegal-per-segment characters (existing Zip-Slip/illegal-char behavior unchanged)', () => {
    expect(sanitizeSegment('Foo:bar?baz*qux')).toBe('Foo_bar_baz_qux')
  })

  it('still neutralizes a dots-only segment to Untitled (Zip-Slip guard unchanged)', () => {
    expect(sanitizeSegment('..')).toBe('Untitled')
    expect(sanitizeSegment('...')).toBe('Untitled')
  })

  it('still falls back to Untitled for an empty/whitespace-only segment', () => {
    expect(sanitizeSegment('')).toBe('Untitled')
    expect(sanitizeSegment('   ')).toBe('Untitled')
  })

  // Windows reserved device names, case-insensitive, with or without extension.
  it.each([
    ['CON', 'CON_'],
    ['con', 'con_'],
    ['PRN', 'PRN_'],
    ['AUX', 'AUX_'],
    ['NUL', 'NUL_'],
    ['nul', 'nul_'],
    ['COM1', 'COM1_'],
    ['com9', 'com9_'],
    ['LPT1', 'LPT1_'],
    ['lpt9', 'lpt9_'],
    ['CON.txt', 'CON_.txt'],
    ['nul.md', 'nul_.md'],
    ['Com3.TAR.GZ', 'Com3_.TAR.GZ'],
  ])('escapes reserved device name %s -> %s', (input, expected) => {
    expect(sanitizeSegment(input)).toBe(expected)
  })

  it('does not escape a name that merely starts with a reserved token', () => {
    // `CONtent`/`comrade` are not reserved — only an EXACT basename match is.
    expect(sanitizeSegment('CONtent')).toBe('CONtent')
    expect(sanitizeSegment('comrade.txt')).toBe('comrade.txt')
    expect(sanitizeSegment('LPT10')).toBe('LPT10')
    expect(sanitizeSegment('COM0')).toBe('COM0')
  })

  // Trailing dots/spaces, which Windows silently strips on write.
  it('trims trailing dots and spaces', () => {
    expect(sanitizeSegment('Notes.')).toBe('Notes')
    expect(sanitizeSegment('Notes ')).toBe('Notes')
    expect(sanitizeSegment('Notes...')).toBe('Notes')
    expect(sanitizeSegment('Notes. . .')).toBe('Notes')
  })

  it('falls back to Untitled when trailing-dot/space trimming empties the segment', () => {
    expect(sanitizeSegment('. . .')).toBe('Untitled')
  })

  it('combines trailing-dot trimming with reserved-name escaping', () => {
    expect(sanitizeSegment('CON...')).toBe('CON_')
    expect(sanitizeSegment('CON ')).toBe('CON_')
  })

  it('does not escape a name that merely ENDS with a reserved token', () => {
    // The reserved-name test is anchored at BOTH ends: only an exact basename
    // match is reserved on Windows. `BACON` / `bacon.txt` end with `CON` but
    // are perfectly legal filenames — escaping them would mangle ordinary
    // titles. (The `starts with` half is pinned by the test above; this pins
    // the other half of the same anchor, so neither `^` nor `$` can be
    // dropped from `RESERVED_DEVICE_NAME_RE` unnoticed.)
    expect(sanitizeSegment('BACON')).toBe('BACON')
    expect(sanitizeSegment('bacon.txt')).toBe('bacon.txt')
    expect(sanitizeSegment('SITCOM1')).toBe('SITCOM1')
  })

  it('escapes a reserved basename whose trailing space is INSIDE the name (before the extension)', () => {
    // `CON .txt` keeps its space mid-string, so the segment-level
    // trailing-dot/space trim (which only looks at the very end) leaves it
    // alone. Windows still strips the space when resolving the basename, so
    // `CON .txt` resolves to the reserved `CON` device — the escape must
    // therefore test the basename with its TRAILING whitespace removed.
    expect(sanitizeSegment('CON .txt')).toBe('CON _.txt')
    expect(sanitizeSegment('nul  .md')).toBe('nul  _.md')
  })

  it('trims LEADING whitespace as well as trailing', () => {
    // The trailing-only `[. ]+$` pass later in the function cannot remove a
    // leading run, so the initial `.trim()` is what keeps `  Notes  ` from
    // becoming a ZIP entry whose name starts with spaces.
    expect(sanitizeSegment('  Notes  ')).toBe('Notes')
    expect(sanitizeSegment('\tTabbed')).toBe('Tabbed')
  })
})

describe('resolveAttachmentRefsForCopy (#2967)', () => {
  it('returns markdown unchanged when it has no attachment refs', async () => {
    const md = '# Just text\n\nNo images here.'
    expect(await resolveAttachmentRefsForCopy(md)).toBe(md)
    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('rewrites an inline-image ref to the attachment filename, dropping the dead scheme', async () => {
    const attId = '01HZX9P3QABCDEF0123456789'
    stubExport({
      read_attachment_meta: () => ({
        id: attId,
        block_id: 'B1',
        filename: 'shot.png',
        mime_type: 'image/png',
        size_bytes: 3,
        fs_path: 'x',
        created_at: 0,
        content_hash: null,
      }),
    })

    const md = `![shot](attachment:${attId})`
    const result = await resolveAttachmentRefsForCopy(md)

    expect(result).toBe('![shot](shot.png)')
    expect(result).not.toContain('attachment:')
  })

  it('rewrites a block-scoped file link to the attachment filename, keeping it a plain link', async () => {
    const attId = 'ATT_9'
    stubExport({
      read_attachment_meta: () => ({
        id: attId,
        block_id: 'B1',
        filename: 'report.pdf',
        mime_type: 'application/pdf',
        size_bytes: 3,
        fs_path: 'x',
        created_at: 0,
        content_hash: null,
      }),
    })

    const md = `[report.pdf](attachment:${attId})`
    const result = await resolveAttachmentRefsForCopy(md)

    expect(result).toBe('[report.pdf](report.pdf)')
    expect(result).not.toContain('attachment:')
    expect(result.startsWith('!')).toBe(false)
  })

  it('writes a filename holding a space as a destination a Markdown reader takes whole (#6032)', async () => {
    const attId = 'ATT_SP'
    stubExport({
      read_attachment_meta: () => ({
        id: attId,
        block_id: 'B1',
        filename: 'my paper.pdf',
        mime_type: 'application/pdf',
        size_bytes: 3,
        fs_path: 'x',
        created_at: 0,
        content_hash: null,
      }),
    })

    const result = await resolveAttachmentRefsForCopy(`[paper](attachment:${attId})`)

    expect(scanAttachmentRefs(result)).toEqual(['my paper.pdf'])
  })

  it('flattens a path separator in a hostile attachment filename', async () => {
    const attId = 'ATT_EVIL'
    stubExport({
      read_attachment_meta: () => ({
        id: attId,
        block_id: 'B1',
        filename: '../../evil.sh',
        mime_type: 'text/x-sh',
        size_bytes: 1,
        fs_path: 'x',
        created_at: 0,
        content_hash: null,
      }),
    })

    const md = `[doc](attachment:${attId})`
    const result = await resolveAttachmentRefsForCopy(md)

    expect(result).toBe('[doc](.._.._evil.sh)')
    expect(result).not.toContain('/')
  })

  it('strips a ref down to bare alt/label text (no dead scheme) when the attachment cannot be resolved', async () => {
    const attId = '01HZX9P3QABCDEF0123456789'
    stubExport({
      read_attachment_meta: () => {
        throw new Error('gone')
      },
    })

    const md = `![x](attachment:${attId})`
    const result = await resolveAttachmentRefsForCopy(md)

    expect(result).toBe('x')
    expect(result).not.toContain('attachment:')
    expect(mockedLogger.warn).toHaveBeenCalledWith(
      'export-graph',
      'attachment resolve failed',
      { attachmentId: attId },
      expect.any(Error),
    )
  })

  it('strips a malformed/hostile ref (fails the id-shape check) to bare alt text instead of leaving the dead scheme', async () => {
    // `../../etc` matches the loose outer regex (no `)`/whitespace) but fails
    // `ATTACHMENT_ID_PATTERN`, so `parseAttachmentRef` returns null and this
    // id never reaches `readAttachmentMeta` at all — the invariant must still
    // hold via the `id == null` branch, not via a resolved lookup.
    const md = '![alt](attachment:../../etc)'
    const result = await resolveAttachmentRefsForCopy(md)

    expect(result).toBe('alt')
    expect(result).not.toContain('attachment:')
    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('resolves multiple distinct refs on the same page independently', async () => {
    const imgId = 'ATT_IMG'
    const fileId = 'ATT_FILE'
    stubExport({
      read_attachment_meta: (args) => {
        const id = args['attachmentId'] as string
        return {
          id,
          block_id: 'B1',
          filename: id === imgId ? 'shot.png' : 'report.pdf',
          mime_type: id === imgId ? 'image/png' : 'application/pdf',
          size_bytes: 1,
          fs_path: 'x',
          created_at: 0,
          content_hash: null,
        }
      },
    })

    const md = `![shot](attachment:${imgId})\n\n- [report.pdf](attachment:${fileId})`
    const result = await resolveAttachmentRefsForCopy(md)

    expect(result).toContain('![shot](shot.png)')
    expect(result).toContain('- [report.pdf](report.pdf)')
    expect(result).not.toContain('attachment:')
  })
})

/*
 * ---------------------------------------------------------------------------
 * EQUIVALENT-MUTANT LEDGER — src/lib/export-graph.ts
 * ---------------------------------------------------------------------------
 * Mutants below survive the Stryker run and CANNOT be killed: each provably
 * produces output identical to the original for every input. Recorded here so
 * the next triage pass does not re-derive them. Format: line:col [mutator]
 * verbatim replacement → argument. Line numbers are from the 2026-08-31
 * Stryker run (#3753 re-file); they were three higher when first written and
 * will drift again — the col/mutator/replacement triple is the stable id.
 *
 * Two structural lemmas do most of the work:
 *
 *   L1. `sanitizeSegment` NEVER returns an empty/falsy string. It has three
 *       `return` statements — `'Untitled'` (line 105), `'Untitled'` (line 108)
 *       and `escapeReservedDeviceName(cleaned)` (line 110) — but FOUR distinct
 *       exit values, because the third delegates: `escapeReservedDeviceName`
 *       itself returns either its own argument (`return name`) or
 *       `` `${basename}_${rest}` `` (≥ 1 char). Line 108 guarantees
 *       `cleaned.length > 0` before the delegation, so `return name` is
 *       non-empty too. Note the delegated exit is safe for EVERY argument,
 *       including `.`-leading ones: `'.md'` gives `basename === ''`, which is
 *       not reserved, so the input is returned unchanged rather than
 *       collapsing. This is a proof by enumeration of the exits, not a sampling
 *       result — no input can evade it.
 *
 *   L2. Therefore, in `titleToZipPath`, the mapped segment list always has
 *       exactly `title.split('/').length` non-empty entries — `split` returns
 *       ≥ 1 element, `map` preserves length, and no entry can be empty (L1).
 *       RESOLVED by #3798: the `.filter(s => s.length > 0)` and the
 *       `segments.length > 0 ? … : 'Untitled'` ternary that L2 proved dead have
 *       been DELETED, so the mutants they carried (formerly 106:20, 109:20,
 *       110:10, 110:53) no longer exist in the population. L1 is what now
 *       licenses the bare `.join('/')`.
 *       L2 was a DEDUCTIVE consequence of L1, not an empirical one: reaching
 *       `segments.length === 0` required the filter to drop every segment, which
 *       is precisely what L1 forbids. So no amount of sampling could corroborate
 *       L2 independently — if L1 holds, L2 holds; if L1 ever failed, a sweep
 *       that never observed `length === 0` would prove nothing.
 *
 * The sweep harness was validated against all 44 mutants Stryker KILLED in
 * lines 48-111 (pre-#3798 numbering; the same code now spans 48-139): every one
 * of them showed a difference (0 blind spots), so its null results below are
 * meaningful.
 *
 * 105:7  [ConditionalExpression] "false"
 * 105:7  [LogicalOperator]       "cleaned.length === 0 && /^\.+$/.test(cleaned)"
 * 105:7  [ConditionalExpression] "false"   (the `cleaned.length === 0` operand)
 * 105:31 [Regex]                 "/^\.$/"
 *      All four weaken or delete the `cleaned.length === 0 || /^\.+$/` guard,
 *      and all four are subsumed by lines 107-108:
 *      `cleaned.replace(/[. ]+$/, '')` erases a dots-only string entirely, and
 *      the `cleaned.length === 0` re-check two lines later then returns the same
 *      `'Untitled'` the guard would have returned. (For the `&&` variant
 *      specifically: it can never fire at all, since `/^\.+$/.test('')` is
 *      false — an empty string has no dots — so it degenerates to the
 *      deleted-guard case.) Line 105 is thus REDUNDANT with 107-108. It is kept
 *      deliberately as an explicit, documented Zip-Slip guard rather than
 *      relying on a coincidence of the trailing-trim regex; #3798 annotated it
 *      in place so the next reader does not re-derive this.
 *
 * (REMOVED by #3798 — formerly 106:20 [MethodExpression] on the `.map`, 109:20
 *      ×2 on the `.filter(s => s.length > 0)`, and 110:10 ×2 / 110:53 on the
 *      `segments.length > 0 ? … : 'Untitled'` ternary. The filter and ternary
 *      were dead by L2 — zero differences over 16,119 inputs — and have been
 *      deleted, so these six mutants are gone from the population rather than
 *      surviving in it.)
 *
 * 326:65 [StringLiteral] "\"\""  (`page.content ?? 'Untitled'`)
 *      Only reachable when a page has no content, and then
 *      `titleToZipPath('Untitled')` and `titleToZipPath('')` both return
 *      `'Untitled'` (the empty title splits to `['']`, which `sanitizeSegment`
 *      maps to `'Untitled'`). The `Untitled.md` path is now pinned by the
 *      "falls back to an Untitled path for a page with no content" test above,
 *      which converts this from NoCoverage to covered-but-equivalent.
 *
 * 491:43 [StringLiteral] "\"Stryker was here!\""  (NoCoverage — `m[3] ?? ''`)
 *      Capture group 3 of `ATTACHMENT_REF_RE` is neither optional nor inside an
 *      alternation, so it always participates in a successful match and `m[3]`
 *      is always a string — the `?? ''` arm is unreachable. Originally checked
 *      over 636 real matches from 1,008 ref-shaped inputs (group 3 was nullish
 *      0 times) via a sweep that was never committed. Re-verified over
 *      50,000 cases (0 differing) with a harness since deleted by #4556.
 *
 * (REMOVED — formerly 529:22 [StringLiteral], the `assetsPathPrefix = ''` DEFAULT
 *      parameter of `rewriteAttachmentRefs`. The sole call site (line 332) always
 *      passed the argument, so the default was never evaluated and no test could
 *      reach it; the parameter is now required, which `tsc` checks, and the mutant
 *      is gone from the population. Drop the argument at that call site and the
 *      four asset-path tests above go red, so the prefix actually passed stays
 *      pinned.)
 *
 * 532:7  [ConditionalExpression] "false"  (`if (ids.size === 0) return …`)
 *      A pure fast path. When `ids` is empty, every ref the regex finds must
 *      have failed `parseAttachmentRef` (that is exactly why it is not in
 *      `ids`), so the rewrite callback hits `if (id == null) return match` for
 *      every match and `String.replace` reproduces the input string verbatim;
 *      the emit loop runs zero iterations and `skippedAttachmentIds` stays
 *      empty. Both branches therefore return `{ md, skippedAttachmentIds: [] }`
 *      with identical values.
 *
 * 554:53 [StringLiteral] "\"\""  (NoCoverage — `sanitizeSegment(flatName) || 'attachment'`)
 *      Unreachable by L1: `sanitizeSegment` never returns a falsy value, so the
 *      `||` right operand is never evaluated.
 *
 * 622:7  [ConditionalExpression] "false"  (`if (!md.includes(ATTACHMENT_REF_SCHEME)) return md`)
 *      Another pure fast path. `ATTACHMENT_REF_SCHEME` is the literal
 *      `'attachment:'`, which appears verbatim inside `ATTACHMENT_REF_RE`, so a
 *      string lacking the substring cannot match the regex: `collectAttachmentIds`
 *      returns an empty set and `md.replace` with no matches returns the input
 *      string. Verified over 11,111 scheme-free generated inputs: 0 matches.
 *
 * 636:7  [CallExpression] ";"  (`resolved.set(id, null)` in the catch arm of
 *      `resolveAttachmentRefsForCopy`)
 *      Deleting the call leaves the id absent from `resolved` instead of
 *      mapped to `null`. `resolved` is a function-local Map with exactly one
 *      reader — `const filename = resolved.get(id)` followed by
 *      `filename == null ? alt : …` — and `Map.get` returns `undefined` for a
 *      missing key, which `== null` treats identically to `null`. Nothing else
 *      reads the map (no `has`, no `size`) and `ids` is a Set, so no id is
 *      visited twice. Both forms therefore yield the bare `alt` text.
 *      (Contrast the same-shaped `emittedAssets.set(id, null)` at 560:7, which
 *      is NOT equivalent and is killed by the "does not re-read an attachment
 *      whose read already failed on an earlier page" test above: that map is
 *      threaded ACROSS pages and is read with `.has()`, so dropping the entry
 *      makes a later page retry the failed read.)
 *
 * 642:9  [ConditionalExpression] "false"  (`if (id == null) return alt`)
 *      Falling through is indistinguishable: `resolved`'s keys all come from
 *      `parseAttachmentRef` and are therefore non-null strings, so
 *      `resolved.get(null)` is `undefined`, and the very next line's
 *      `filename == null ? alt : …` returns the same `alt` the guard would
 *      have. Note this is NOT dead code in the defensive sense — it is the
 *      documented "malformed ref is stripped to bare text" contract, pinned by
 *      the "strips a malformed/hostile ref" test above; the two paths simply
 *      converge on the same value.
 *
 * ---------------------------------------------------------------------------
 * CODE FINDINGS
 * ---------------------------------------------------------------------------
 * 1. RESOLVED by #3798. `titleToZipPath`'s `.filter((s) => s.length > 0)` and
 *    its `segments.length > 0 ? … : 'Untitled'` ternary were both DEAD (L2),
 *    and two doc comments asserted the opposite: `titleToZipPath`'s said "Empty
 *    segments (leading/trailing or doubled slashes) are dropped" and
 *    `sanitizeSegment`'s said "A leading empty segment (absolute `/etc/...`) is
 *    already dropped by the caller's `filter`". Neither was true — an empty
 *    segment becomes `'Untitled'` before the filter ever sees it, so `'/etc/x'`
 *    exports as `Untitled/etc/x.md` — confirmed by running it, and pinned by
 *    the "maps an absolute-looking title's LEADING EMPTY segment to Untitled"
 *    test above. (The `../../etc/passwd` Zip-Slip test does NOT cover this: that
 *    title has no empty segment, it exercises the dots-only branch.) The
 *    behavior is safe, so #3798 took the docs-follow-code option: both comments
 *    now describe the `Untitled` mapping and the dead filter/ternary are gone.
 * 2. RESOLVED by #3798 (annotated, deliberately NOT removed). Line 105's
 *    traversal guard is subsumed by the trailing-dot trim on lines 107-108 for
 *    ALL inputs, not merely the tested ones — the argument is total, not
 *    empirical: line 105 fires iff `cleaned` is `''` or matches `/^\.+$/`, and
 *    in BOTH of those cases `cleaned.replace(/[. ]+$/, '')` erases the whole
 *    string (a string of only dots is matched end-to-end by `[. ]+$`), so line
 *    108 returns the identical `'Untitled'`. There is no input for which the two
 *    paths differ. It is kept as explicit security intent — belt-and-braces, not
 *    load-bearing — and now says so in a comment at the guard itself.
 * 3. PARTLY RESOLVED. `rewriteAttachmentRefs`'s dead `assetsPathPrefix = ''`
 *    default is gone (see the REMOVED entry above). The other two are not
 *    deletable: `collectAttachmentIds`'s `m[3] ?? ''` (491) is forced by
 *    `noUncheckedIndexedAccess`, which types `m[3]` as `string | undefined`, and
 *    oxlint's `no-non-null-assertion` rules out the alternative; the
 *    `|| 'attachment'` fallback (554) is kept as explicit intent for the same
 *    reason as line 105. Both mutants are permanently accepted.
 */

describe('pageMarkdownForCopy', () => {
  it('commits the focused draft, then copies the page with its attachment refs resolved', async () => {
    const attId = '01HZX9P3QABCDEF0123456789'
    const order: string[] = []
    mockedFlushActiveDraft.mockImplementation(async () => {
      order.push('flush')
    })
    stubExport({
      export_page_markdown: (args) => {
        order.push(`export ${args['pageId'] as string}`)
        return `# Notes\n\n![shot](attachment:${attId})`
      },
      read_attachment_meta: () => ({
        id: attId,
        block_id: 'B1',
        filename: 'shot.png',
        mime_type: 'image/png',
        size_bytes: 1,
        fs_path: 'x',
        created_at: 0,
        content_hash: null,
      }),
    })

    expect(await pageMarkdownForCopy('P1')).toBe('# Notes\n\n![shot](shot.png)')
    expect(order).toEqual(['flush', 'export P1'])
  })
})
