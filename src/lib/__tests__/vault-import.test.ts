/**
 * Unit tests for the pure import logic extracted from `DataTab.tsx`
 * (`@/lib/vault-import`): path/name/format helpers, the vault index +
 * attachment resolver/collector, and the per-format `*ToUnits` producers.
 */

import { invoke } from '@tauri-apps/api/core'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { withOps } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import type { PropertyDefinition, PropertyList } from '@/lib/bindings'
import { enexNoteToMarkdown, type EnexNote } from '@/lib/enex-import'
import { MAX_ATTACHMENT_BYTES } from '@/lib/file-utils'
import { formatBytes } from '@/lib/format'
import { t } from '@/lib/i18n'
import { jexNoteToMarkdown, type JexNote } from '@/lib/jex-import'
import { logger } from '@/lib/logger'
import { __resetPlatformCacheForTests } from '@/lib/platform'
import { listAllPropertyDefs } from '@/lib/property-save-utils'
import { parse } from '@/lib/search-query'
import {
  basename,
  collectVaultFiles,
  enexNotesToUnits,
  type ImportUnit,
  indexVaultFiles,
  inferBibliographyFormat,
  isNotionPick,
  jexNotesToUnits,
  mdFilesToUnits,
  pathTitle,
  resolveVaultRef,
  restoreSpaceFile,
  sanitizeSpaceNameForFilename,
  skippedFiles,
  type SpaceFile,
  type VaultEntry,
  vaultRelativePath,
  vaultRestoreSpaces,
} from '@/lib/vault-import'

/** Build a `File` carrying a `webkitRelativePath` (the folder-pick shape). */
function folderFile(
  bytes: BlobPart[],
  name: string,
  relativePath: string,
  type = 'text/markdown',
): File {
  const f = new File(bytes, name, { type })
  Object.defineProperty(f, 'webkitRelativePath', { value: relativePath })
  return f
}

describe('vaultRelativePath', () => {
  it('strips the top folder segment (browser prefixes the picked folder name)', () => {
    expect(vaultRelativePath('MyVault/assets/a.png')).toBe('assets/a.png')
    expect(vaultRelativePath('MyVault/note.md')).toBe('note.md')
  })

  it('normalizes backslashes and strips a leading ./ before the top-folder strip', () => {
    expect(vaultRelativePath('MyVault\\assets\\a.png')).toBe('assets/a.png')
    // Leading `./` removed first, then the top folder (`MyVault`) is stripped.
    expect(vaultRelativePath('./MyVault/a.png')).toBe('a.png')
  })

  it('keeps a top-level (no-slash) path as-is and treats empty/undefined as empty', () => {
    expect(vaultRelativePath('note.md')).toBe('note.md')
    expect(vaultRelativePath('')).toBe('')
    expect(vaultRelativePath(undefined)).toBe('')
  })

  it('only strips a leading "./" — a stray "./" elsewhere in the path is left for the ordinary top-folder strip', () => {
    // No leading './', so the top-folder strip treats 'a.' as the folder name.
    expect(vaultRelativePath('a./b.png')).toBe('b.png')
  })

  it('removes a leading "./" outright (not by substitution) even with no other slash present', () => {
    expect(vaultRelativePath('./note.md')).toBe('note.md')
  })

  it('strips the top segment even when it is a single character (first slash at index 1)', () => {
    expect(vaultRelativePath('a/b.png')).toBe('b.png')
  })
})

describe('basename', () => {
  it('returns the final segment of a /-separated path', () => {
    expect(basename('a/b/c.png')).toBe('c.png')
    expect(basename('c.png')).toBe('c.png')
    expect(basename('a/b/')).toBe('')
  })
})

describe('sanitizeSpaceNameForFilename', () => {
  it('lowercases, collapses non-alphanumeric runs, and trims dashes', () => {
    expect(sanitizeSpaceNameForFilename('Personal')).toBe('personal')
    expect(sanitizeSpaceNameForFilename('My Project')).toBe('my-project')
    expect(sanitizeSpaceNameForFilename('🌟 Star Space')).toBe('star-space')
    expect(sanitizeSpaceNameForFilename('Work / Home!!!')).toBe('work-home')
  })

  it('returns empty string for an all-non-alphanumeric name', () => {
    expect(sanitizeSpaceNameForFilename('🌟🌟🌟')).toBe('')
    expect(sanitizeSpaceNameForFilename('')).toBe('')
  })
})

describe('inferBibliographyFormat', () => {
  it('maps .bib → bibtex and .json → csl-json (case-insensitive)', () => {
    expect(inferBibliographyFormat('refs.bib')).toBe('bibtex')
    expect(inferBibliographyFormat('REFS.BIB')).toBe('bibtex')
    expect(inferBibliographyFormat('refs.json')).toBe('csl-json')
    expect(inferBibliographyFormat('refs.JSON')).toBe('csl-json')
  })

  it('returns null for any other extension', () => {
    expect(inferBibliographyFormat('notes.md')).toBeNull()
    expect(inferBibliographyFormat('archive.enex')).toBeNull()
    expect(inferBibliographyFormat('noext')).toBeNull()
  })
})

describe('indexVaultFiles / resolveVaultRef', () => {
  it('resolves an exact vault-relative path first, then falls back to basename', () => {
    const md = folderFile(['# note'], 'note.md', 'MyVault/note.md')
    const png = folderFile([new Uint8Array([1])], 'diagram.png', 'MyVault/assets/diagram.png')
    const index = indexVaultFiles([md, png])

    // Exact vault-relative path.
    expect(resolveVaultRef('assets/diagram.png', '', index)).toEqual([png])
    // Basename fallback (Obsidian ![[diagram.png]] style).
    expect(resolveVaultRef('diagram.png', '', index)).toEqual([png])
    // Backslash + ./ normalization on the reference.
    expect(resolveVaultRef('.\\assets\\diagram.png', '', index)).toEqual([png])
    // Unknown ref resolves to nothing.
    expect(resolveVaultRef('missing.png', '', index)).toEqual([])
  })

  it('#6032 — ships every file of a basename collision, in pick order', () => {
    const a = folderFile([new Uint8Array([1])], 'img.png', 'MyVault/a/img.png')
    const b = folderFile([new Uint8Array([2])], 'img.png', 'MyVault/b/img.png')
    const index = indexVaultFiles([a, b])

    // Distinct exact paths both resolve precisely.
    expect(resolveVaultRef('a/img.png', '', index)).toEqual([a])
    expect(resolveVaultRef('b/img.png', '', index)).toEqual([b])
    // Basename collision → both ship; the backend takes the first and warns.
    expect(resolveVaultRef('img.png', '', index)).toEqual([a, b])
  })

  it('#6032 — ships only the first two files of a basename tie', () => {
    const files = ['a', 'b', 'c'].map((dir, i) =>
      folderFile([new Uint8Array([i])], 'img.png', `MyVault/${dir}/img.png`),
    )
    expect(resolveVaultRef('img.png', '', indexVaultFiles(files))).toEqual(files.slice(0, 2))
  })

  it('keeps the FIRST file on an exact vault-relative-path collision too (byPath dedup, not just byBase)', () => {
    // Two different top-level vault picks that normalize to the same vault-relative path.
    const first = folderFile(['# a'], 'x.png', 'Vault1/notes/x.png')
    const second = folderFile(['# b'], 'x.png', 'Vault2/notes/x.png')
    const index = indexVaultFiles([first, second])

    expect(resolveVaultRef('notes/x.png', '', index)).toEqual([first])
  })

  it('only strips a leading "./" on the reference — a stray "./" elsewhere falls through to the basename fallback', () => {
    const target = folderFile(['b'], 'b.png', 'MyVault/x/b.png')
    const index = indexVaultFiles([target])

    // want stays 'a./b.png' (no leading './'); no exact-path match, so it
    // falls back to the basename ('b.png'), which does resolve.
    expect(resolveVaultRef('a./b.png', '', index)).toEqual([target])
  })

  it('removes a leading "./" on the reference outright (not by substitution)', () => {
    const target = folderFile(['n'], 'note.md', 'MyVault/note.md')
    const index = indexVaultFiles([target])

    expect(resolveVaultRef('./note.md', '', index)).toEqual([target])
  })

  it("#6032 — resolves from the note's folder, then the vault root, then by basename", () => {
    const png = (path: string) => folderFile([new Uint8Array([1])], basename(path), `V/${path}`)
    const root = png('img.png')
    const inNotes = png('notes/img.png')
    const inSub = png('notes/sub/img.png')
    const pic = png('other/pic.png')
    const index = indexVaultFiles([root, inNotes, inSub, pic])

    expect(resolveVaultRef('img.png', 'notes', index)).toEqual([inNotes])
    expect(resolveVaultRef('sub/img.png', 'notes', index)).toEqual([inSub])
    expect(resolveVaultRef('img.png', '', index)).toEqual([root])
    expect(resolveVaultRef('notes/img.png', 'journal', index)).toEqual([inNotes])
    expect(resolveVaultRef('../img.png', 'notes/sub', index)).toEqual([inNotes])
    expect(resolveVaultRef('./../other/pic.png', 'notes', index)).toEqual([pic])
    // Climbing above the root fails both path steps rather than stopping at
    // the root, so the basename's tie ships.
    expect(resolveVaultRef('../../img.png', 'notes', index)).toEqual([root, inNotes])
  })

  it('drops a "." segment inside the reference, so the exact path wins over a basename tie', () => {
    const a = folderFile([new Uint8Array([1])], 'img.png', 'MyVault/a/img.png')
    const b = folderFile([new Uint8Array([2])], 'img.png', 'MyVault/b/img.png')
    const index = indexVaultFiles([a, b])

    // Were the "." kept, 'a/./img.png' would miss byPath and ship the tie [a, b].
    expect(resolveVaultRef('a/./img.png', '', index)).toEqual([a])
    expect(resolveVaultRef('./img.png', 'b', index)).toEqual([b])
  })
})

describe('collectVaultFiles', () => {
  it('reads the bytes of a referenced sibling and ships a vault-root-relative path', async () => {
    const md = folderFile(['![](assets/diagram.png)'], 'note.md', 'MyVault/note.md')
    const png = folderFile(
      [new Uint8Array([1, 2, 3, 4])],
      'diagram.png',
      'MyVault/assets/diagram.png',
      'image/png',
    )
    const index = indexVaultFiles([md, png])

    const collected = await collectVaultFiles('![](assets/diagram.png)', '', index)
    expect(collected).toHaveLength(1)
    expect(collected?.[0]?.path).toBe('assets/diagram.png')
    expect(collected?.[0]?.bytes).toBe('AQIDBA==')
  })

  it('reads a sibling the desktop app serves from disk through its own reader (#6540)', async () => {
    const png = {
      name: 'diagram.png',
      webkitRelativePath: 'MyVault/assets/diagram.png',
      size: 4,
      text: async () => '',
      base64: async () => 'AQIDBA==',
    }
    const collected = await collectVaultFiles('![](assets/diagram.png)', '', indexVaultFiles([png]))
    expect(collected).toEqual([{ path: 'assets/diagram.png', bytes: 'AQIDBA==' }])
  })

  it('leaves out a sibling that cannot be read, says why and logs it', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const entry = (name: string): VaultEntry => ({
      name,
      webkitRelativePath: `V/${name}`,
      size: 4,
      text: async () => '',
    })
    const broken = { ...entry('b.png'), base64: () => Promise.reject(new Error('gone')) }
    const index = indexVaultFiles([entry('a.png'), broken])
    expect(await collectVaultFiles('![](a.png) ![](b.png)', '', index)).toEqual([
      { path: 'a.png', bytes: { left_out: 'a.png has no reader' } },
      { path: 'b.png', bytes: { left_out: 'gone' } },
    ])
    expect(warn).toHaveBeenCalledWith(
      'vault-import',
      'an attachment could not be read',
      { path: 'b.png' },
      new Error('gone'),
    )
    warn.mockRestore()
  })

  describe('large files (#8331)', () => {
    const MB = 1024 * 1024
    /** A file of the folder picked on a phone, `read` counting its reads and naming its bytes. */
    const large = (name: string, size: number) => {
      const read = vi.fn(async () => btoa(name))
      return {
        read,
        entry: {
          name,
          webkitRelativePath: `V/${name}`,
          size,
          text: async () => '',
          base64: read,
        } satisfies VaultEntry,
      }
    }
    const collect = (files: VaultEntry[]) =>
      collectVaultFiles(files.map((f) => `![[${f.name}]]`).join('\n'), '', indexVaultFiles(files))

    it('does not read a file over the limit, and says its size', async () => {
      const over = large('atlas.pdf', MAX_ATTACHMENT_BYTES + 1)
      const at = large('map.pdf', MAX_ATTACHMENT_BYTES)
      expect(await collect([over.entry, at.entry])).toEqual([
        {
          path: 'atlas.pdf',
          bytes: {
            left_out: t('blockTree.attachmentTooLarge', { size: formatBytes(50 * MB + 1) }),
          },
        },
        { path: 'map.pdf', bytes: btoa('map.pdf') },
      ])
      expect(over.read).not.toHaveBeenCalled()
      expect(at.read).toHaveBeenCalledOnce()
    })

    it('leaves the files of a folder the app listed to the backend', async () => {
      const listed = { folder: 'content://tree', file: 'map.pdf' }
      const map = large('map.pdf', 45 * MB)
      const over = large('atlas.pdf', MAX_ATTACHMENT_BYTES + 1)
      expect(
        await collect([
          { ...map.entry, listed },
          { ...over.entry, listed: { ...listed, file: 'atlas.pdf' } },
        ]),
      ).toEqual([
        { path: 'map.pdf', bytes: listed },
        {
          path: 'atlas.pdf',
          bytes: {
            left_out: t('blockTree.attachmentTooLarge', { size: formatBytes(50 * MB + 1) }),
          },
        },
      ])
      expect(map.read).not.toHaveBeenCalled()
    })

    it('leaves out what goes over the limit of a note, and takes a smaller file after it', async () => {
      const files = Array.from({ length: 11 }, (_, i) => large(`f${i}`, 50 * MB))
      const last = large('small', 12 * MB)
      const collected = (await collect([...files, last].map((f) => f.entry))) ?? []
      expect(collected[9]?.bytes).toBe(btoa('f9'))
      expect(collected[10]?.bytes).toEqual({
        left_out: t('data.importNoteFilesTooLarge', { limit: formatBytes(512 * MB) }),
      })
      expect(files[10]?.read).not.toHaveBeenCalled()
      expect(collected[11]?.bytes).toBe(btoa('small'))
    })

    it('sends less with a note on Android, but names as much of a listed folder', async () => {
      const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 16')
      __resetPlatformCacheForTests()
      onTestFinished(() => {
        agent.mockRestore()
        __resetPlatformCacheForTests()
      })
      const [a, b] = [large('a', 30 * MB), large('b', 30 * MB)]
      expect(await collect([a.entry, b.entry])).toEqual([
        { path: 'a', bytes: btoa('a') },
        {
          path: 'b',
          bytes: {
            left_out: t('data.importNoteFilesTooLarge', { limit: formatBytes(50 * MB) }),
          },
        },
      ])
      const listed = { folder: 'f', file: 'x' }
      const named = await collect([
        { ...a.entry, listed },
        { ...b.entry, listed },
      ])
      expect(named?.map((f) => f.bytes)).toEqual([listed, listed])
    })
  })

  it('returns null when there are no refs or none resolve', async () => {
    const md = folderFile(['no refs here'], 'note.md', 'MyVault/note.md')
    const index = indexVaultFiles([md])
    // No refs at all.
    expect(await collectVaultFiles('no refs here', '', index)).toBeNull()
    // A ref that matches no file.
    expect(await collectVaultFiles('![](assets/missing.png)', '', index)).toBeNull()
  })

  it("#6032 — ships every file of a basename tie, and only the note's own for a note-relative ref", async () => {
    const a = folderFile([new Uint8Array([0xa])], 'image.png', 'V/a/image.png', 'image/png')
    const b = folderFile([new Uint8Array([0xb])], 'image.png', 'V/b/image.png', 'image/png')
    const index = indexVaultFiles([a, b])

    const tie = await collectVaultFiles('![](image.png)', 'c', index)
    expect(tie?.map((f) => [f.path, f.bytes])).toEqual([
      ['a/image.png', 'Cg=='],
      ['b/image.png', 'Cw=='],
    ])
    const beside = await collectVaultFiles('![](image.png)', 'b', index)
    expect(beside?.map((f) => [f.path, f.bytes])).toEqual([['b/image.png', 'Cw==']])
  })

  it('#6032 — resolves a `<…>` or `%20` name holding a space', async () => {
    const png = folderFile([new Uint8Array([7])], 'my image.png', 'V/my image.png', 'image/png')
    const index = indexVaultFiles([png])

    for (const content of ['![](<my image.png>)', '![](my%20image.png "title")']) {
      const collected = await collectVaultFiles(content, '', index)
      expect(
        collected?.map((f) => f.path),
        content,
      ).toEqual(['my image.png'])
    }
  })

  it('#6032 — ships a file a note links to, and nothing for a link to a note', async () => {
    const pdf = folderFile(
      [new Uint8Array([5])],
      'paper.pdf',
      'V/docs/paper.pdf',
      'application/pdf',
    )
    const other = folderFile(['- o'], 'other.md', 'V/docs/other.md')
    const index = indexVaultFiles([pdf, other])

    const collected = await collectVaultFiles('[paper](paper.pdf) [o](other.md)', 'docs', index)
    expect(collected?.map((f) => [f.path, f.bytes])).toEqual([['docs/paper.pdf', 'BQ==']])
  })
})

describe('mdFilesToUnits', () => {
  it('uses the basename as name and file.size as bytes; load reads content + basename path', async () => {
    const file = new File(['# Hello'], 'test.md', { type: 'text/markdown' })
    const [unit] = mdFilesToUnits([file], null, false)
    expect(unit?.name).toBe('test.md')
    expect(unit?.bytes).toBe(file.size)
    // A plain pick is no folder's file, so the folder import reports no path for it.
    expect(unit?.source).toBeUndefined()

    const loaded = await unit?.load()
    expect(loaded?.content).toBe('# Hello')
    // Plain pick (empty webkitRelativePath) ⇒ path falls back to basename.
    expect(loaded?.path).toBe('test.md')
    // No vault index ⇒ no siblings.
    expect(loaded?.vaultFiles).toBeNull()
  })

  it('passes the folder-relative path (namespace mapping) and matched vault siblings', async () => {
    const md = folderFile(['![](assets/diagram.png)'], 'note.md', 'MyVault/note.md')
    const png = folderFile(
      [new Uint8Array([9, 9])],
      'diagram.png',
      'MyVault/assets/diagram.png',
      'image/png',
    )
    const index = indexVaultFiles([md, png])
    const [unit] = mdFilesToUnits([md], index, false)
    expect(unit?.source).toBe('note.md')

    const loaded = await unit?.load()
    // The path below the picked folder drives the namespace mapping;
    // the folder's own name is no part of the title.
    expect(loaded?.path).toBe('note.md')
    expect(loaded?.vaultFiles).toHaveLength(1)
    expect(loaded?.vaultFiles?.[0]?.path).toBe('assets/diagram.png')
    expect(loaded?.vaultFiles?.[0]?.bytes).toBe('CQk=')
  })

  it("#6032 — resolves a note's refs from the note's own folder", async () => {
    const md = folderFile(['![](image.png)'], 'note.md', 'V/b/note.md')
    const a = folderFile([new Uint8Array([0xa])], 'image.png', 'V/a/image.png', 'image/png')
    const b = folderFile([new Uint8Array([0xb])], 'image.png', 'V/b/image.png', 'image/png')
    const [unit] = mdFilesToUnits([md, a, b], indexVaultFiles([md, a, b]), false)

    const loaded = await unit?.load()
    expect(loaded?.vaultFiles?.map((f) => f.path)).toEqual(['b/image.png'])
  })

  it('short-circuits to vaultFiles: null on a null vault index without ever calling collectVaultFiles, even when the content has attachment refs', async () => {
    // A plain (non-folder) pick has no vault index. If load() tried to
    // collect vault files anyway it would read a null index and throw.
    const file = new File(['![](assets/diagram.png)'], 'note.md', { type: 'text/markdown' })
    const [unit] = mdFilesToUnits([file], null, false)

    const loaded = await unit?.load()
    expect(loaded?.vaultFiles).toBeNull()
  })

  // Every non-Markdown file of a folder pick used to become a page
  // holding its bytes as text; it is an attachment only.
  it('makes a page of each Markdown file only, any case of `.md`, while an image still ships', async () => {
    const note = folderFile(['- ![[pic.png]]'], 'note.md', 'Vault/note.md')
    const pic = folderFile([new Uint8Array([7])], 'pic.png', 'Vault/pic.png', 'image/png')
    const loud = folderFile(['- loud'], 'LOUD.MD', 'Vault/LOUD.MD')
    const files = [note, pic, loud]

    const units = mdFilesToUnits(files, indexVaultFiles(files), false)

    expect(units.map((u) => u.name)).toEqual(['note.md', 'LOUD.MD'])
    const loaded = await units[0]?.load()
    expect(loaded?.vaultFiles).toEqual([{ path: 'pic.png', bytes: 'Bw==' }])
  })

  // The backend writes a `[[Name]]` naming a note of the pick with
  // that note's title, so each file ships the paths of the notes its links
  // and embeds may name, every note of a shared name included, and none when
  // there are none: a folder's note always ships them, which tells the
  // backend it is one.
  it("ships the paths of the folder's notes a `[[Name]]` names, or none", async () => {
    const home = folderFile(['- [[Topic]] ![[twin#h|x]] [[none]]'], 'home.md', 'Vault/home.md')
    const topic = folderFile(['- body'], 'topic.md', 'Vault/sub/topic.md')
    const twin = folderFile(['- twin'], 'twin.md', 'Vault/twin.md')
    const deepTwin = folderFile(['- deep twin'], 'twin.md', 'Vault/a/twin.md')
    const files = [home, topic, deepTwin, twin]

    const [homeUnit, topicUnit] = mdFilesToUnits(files, indexVaultFiles(files), false)

    expect((await homeUnit?.load())?.vaultNotes).toEqual(['sub/topic.md', 'a/twin.md', 'twin.md'])
    expect((await topicUnit?.load())?.vaultNotes).toEqual([])
  })

  it('matches a `[[Name]]` to its note in any case and with padding spaces', async () => {
    const plain = folderFile(['- [[note]]'], 'plain.md', 'Vault/plain.md')
    const padded = folderFile(['- [[ Note ]]'], 'padded.md', 'Vault/padded.md')
    const note = folderFile(['- body'], 'Note.md', 'Vault/Note.md')
    const files = [plain, padded, note]

    const [plainUnit, paddedUnit] = mdFilesToUnits(files, indexVaultFiles(files), false)

    expect((await plainUnit?.load())?.vaultNotes).toEqual(['Note.md'])
    expect((await paddedUnit?.load())?.vaultNotes).toEqual(['Note.md'])
  })

  // A table cell escapes an aliased link's pipe, as Obsidian requires there;
  // the name ends before the escape, so the note it names ships.
  it("ships the note a table cell's `[[Name\\|alias]]` names", async () => {
    const home = folderFile(
      ['| [[Note\\|alias]] | x |', '| --- | --- |'],
      'home.md',
      'Vault/home.md',
    )
    const note = folderFile(['- body'], 'Note.md', 'Vault/Note.md')
    const files = [home, note]

    const [homeUnit] = mdFilesToUnits(files, indexVaultFiles(files), false)

    expect((await homeUnit?.load())?.vaultNotes).toEqual(['Note.md'])
  })

  it('ships no note paths on a plain pick, whose links already name its titles', async () => {
    const home = new File(['- [[topic]]'], 'home.md', { type: 'text/markdown' })
    const topic = new File(['- body'], 'topic.md', { type: 'text/markdown' })

    const [homeUnit] = mdFilesToUnits([home, topic], null, false)

    expect((await homeUnit?.load())?.vaultNotes).toBeNull()
  })

  // #6277 decision 7 — every note may merge into the page of its title.
  it("names the page a note may merge into: a Markdown note's, a folder's, and an Org file's or a Logseq page's from its text", async () => {
    const plain = [
      new File(['- a'], 'note.md', { type: 'text/markdown' }),
      new File(['- b'], 'plain.txt', { type: 'text/plain' }),
      new File(['#+TITLE: Done Tasks\n* c'], 'tasks.org'),
    ]
    const folder = [folderFile(['- d'], 'note.md', 'Vault/note.md')]
    const graph = [
      folderFile(['title:: Renamed\n\n- e'], 'page.md', 'Graph/pages/page.md'),
      folderFile(['- f'], '2026_10_21.md', 'Graph/journals/2026_10_21.md'),
    ]
    const resolved = async (units: ImportUnit[]) => {
      const names: (string | undefined)[] = []
      for (const unit of units) {
        names.push(typeof unit.merges === 'function' ? await unit.merges() : unit.merges)
      }
      return names
    }
    const loaded = async (units: ImportUnit[]) => {
      const paths: string[] = []
      for (const unit of units) paths.push((await unit.load()).path)
      return paths
    }

    const plainUnits = mdFilesToUnits(plain, null, false)
    // A Markdown note's is known before the run, without reading it.
    expect(plainUnits.slice(0, 2).map((u) => u.merges)).toEqual(['note.md', 'plain.md'])
    expect(await resolved(plainUnits)).toEqual(['note.md', 'plain.md', 'Done Tasks.md'])
    expect(await resolved(plainUnits)).toEqual(await loaded(plainUnits))
    expect(await resolved(mdFilesToUnits(folder, indexVaultFiles(folder), false))).toEqual([
      'note.md',
    ])
    const graphUnits = mdFilesToUnits(graph, null, false)
    expect(await resolved(graphUnits)).toEqual(await loaded(graphUnits))
    expect(await resolved(graphUnits)).toContain('Renamed.md')
  })

  it('reads a Markdown note as Markdown, and an Org file or a Logseq page as Logseq', async () => {
    const plain = [new File(['- a'], 'note.md'), new File(['* b'], 'tasks.org')]
    const graph = [
      folderFile(['- c'], 'page.md', 'Graph/pages/page.md'),
      folderFile(['- d'], '2026_10_21.md', 'Graph/journals/2026_10_21.md'),
    ]
    const dialects = (units: ImportUnit[]) =>
      Promise.all(units.map(async (u) => (await u.load()).dialect))

    expect(await dialects(mdFilesToUnits(plain, null, false))).toEqual(['Markdown', 'LogseqOrg'])
    expect(await dialects(mdFilesToUnits(graph, null, false))).toEqual(['LogseqOrg', 'LogseqOrg'])
  })

  // A Logseq simple query is a query block, or stays visible and counted.
  it('imports a translatable Logseq query as a query block that parses whole, and counts one it keeps', async () => {
    const page = [
      '- {{query (and (task TODO DOING) (or [[work]] [[home]]) (not (priority C)))}}',
      '- {{query (between -7d today)}}',
      '- tagged #work and #home',
    ].join('\n')
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile([page], 'Dash.md', 'Graph/pages/Dash.md'),
    ]
    const keptQueries = { count: 0 }
    const units = mdFilesToUnits(files, null, false, { keptQueries })

    const { content, dialect } = await (units[0] as ImportUnit).load()

    const lines = content.split('\n')
    expect(dialect).toBe('LogseqOrg')
    expect(lines[0]).toBe(
      '- {{query state:TODO state:DOING (under:#work OR under:#home) not-priority:3}}',
    )
    const text = (lines[0] as string).slice('- {{query '.length, -'}}'.length)
    expect(parse(text).filters.filter((token) => token.kind === 'invalid')).toEqual([])
    expect(lines.slice(1, 5)).toEqual([
      '- ```logseq-query',
      '  Logseq query, not translated:',
      '  {{query (between -7d today)}}',
      '  ```',
    ])
    expect(keptQueries.count).toBe(1)
  })

  it('leaves the `[[name]]` of a query a tag the pick never makes untranslated', async () => {
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(['- {{query [[Project]]}}'], 'Dash.md', 'Graph/pages/Dash.md'),
      folderFile(['- see [[Project]]'], 'Other.md', 'Graph/pages/Other.md'),
    ]
    const keptQueries = { count: 0 }
    const units = mdFilesToUnits(files, null, false, { keptQueries })

    expect((await (units[0] as ImportUnit).load()).content).toContain('```logseq-query')
    expect(keptQueries.count).toBe(1)
  })

  it('leaves a query of a note outside a Logseq graph as written', async () => {
    const files = [new File(['- {{query (task TODO)}}'], 'note.md', { type: 'text/markdown' })]
    const keptQueries = { count: 0 }
    const [unit] = mdFilesToUnits(files, null, false, { keptQueries })

    expect((await (unit as ImportUnit).load()).content).toBe('- {{query (task TODO)}}')
    expect(keptQueries.count).toBe(0)
  })

  it('keeps the file name of a note outside a Logseq graph that holds a `title::` line', async () => {
    const files = [folderFile(['title:: Other\n\n- body'], 'note.md', 'Vault/note.md')]

    expect(await loadAll(files)).toEqual([{ path: 'note.md', content: 'title:: Other\n\n- body' }])
  })
})

/** The content and path each unit of a pick loads, in pick order. */
async function loadAll(files: File[]): Promise<Array<{ path: string; content: string }>> {
  const units = mdFilesToUnits(files, indexVaultFiles(files), isNotionPick(files))
  return Promise.all(
    units.map(async (unit) => {
      const { path, content } = await unit.load()
      return { path, content }
    }),
  )
}

/** `file`, whose text cannot be read, as one deleted or locked after the pick. */
function unreadable(file: File): File {
  Object.defineProperty(file, 'text', {
    value: () => Promise.reject(new Error(`cannot read ${file.name}`)),
  })
  return file
}

/** What each unit of a pick may merge into and loads, in pick order; a refusal as its message. */
async function settleUnits(files: File[]): Promise<Array<{ merges: unknown; load: string }>> {
  const units = mdFilesToUnits(files, indexVaultFiles(files), false)
  const settled: Array<{ merges: unknown; load: string }> = []
  for (const unit of units) {
    const { merges } = unit
    settled.push({
      merges: await (typeof merges === 'function' ? merges() : merges),
      load: await unit.load().then(
        ({ path, content }) => `${path}: ${content}`,
        (err: Error) => err.message,
      ),
    })
  }
  return settled
}

describe('a pick holding a file that cannot be read', () => {
  it('imports the rest of a Logseq graph, and only that page fails', async () => {
    const files = [
      folderFile([''], 'config.edn', 'Graph/logseq/config.edn', ''),
      folderFile(['title:: Real\n\n- see [[a]]'], 'home.md', 'Graph/pages/home.md'),
      unreadable(folderFile(['- a'], 'a.md', 'Graph/pages/a.md')),
      unreadable(folderFile(['* b'], 'b.org', 'Graph/pages/b.org', '')),
    ]

    expect(await settleUnits(files)).toEqual([
      { merges: 'Real.md', load: 'Real.md: title:: Real\n\n- see [[a]]' },
      { merges: 'a.md', load: 'cannot read a.md' },
      { merges: 'b.md', load: 'cannot read b.org' },
    ])
  })

  it('imports the rest of a folder of Org files, a link to the lost one keeping its name', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const files = [
      unreadable(folderFile(['#+TITLE: Lost'], 'a.org', 'Vault/a.org', '')),
      folderFile(['#+TITLE: Beta\n* see [[file:a.org][a]]'], 'b.org', 'Vault/b.org', ''),
    ]

    expect(await settleUnits(files)).toEqual([
      { merges: 'a.md', load: 'cannot read a.org' },
      { merges: 'Beta.md', load: 'Beta.md: - see [a](a.md)\n' },
    ])
    expect(warn).toHaveBeenCalledWith(
      'vault-import',
      'a picked note could not be read',
      { name: 'a.org' },
      new Error('cannot read a.org'),
    )
    warn.mockRestore()
  })
})

// A folder pick dropped every note that was not `.md`, saying nothing.
// #6277 decision 8 — an unzipped export folder-picked back in.
describe('restoring an export', () => {
  it('titles a note its space file lists by the recorded title, which its links then name', async () => {
    const files = [
      folderFile(['- body'], 'a_b.md', 'Export/a_b.md'),
      folderFile(['- see [[a:b]]'], 'home.md', 'Export/home.md'),
    ]
    const units = mdFilesToUnits(files, indexVaultFiles(files), false, {
      titles: new Map([['a_b.md', 'a:b']]),
    })

    const loaded = await Promise.all(units.map((unit) => unit.load()))
    expect(loaded.map((unit) => unit.path)).toEqual(['a:b.md', 'home.md'])
    expect(loaded[1]?.vaultNotes).toEqual(['a:b.md'])
  })

  it('imports no note under `.agaric/`, and every page the export filed under a leading dot', () => {
    const files = [
      folderFile(['report'], 'export-report.txt', 'Export/.agaric/export-report.txt', 'text/plain'),
      folderFile(['x'], '.NET.md', 'Export/.NET.md'),
      folderFile(['x'], 'Core.md', 'Export/.NET/Core.md'),
    ]
    expect(mdFilesToUnits(files, indexVaultFiles(files), false).map((unit) => unit.name)).toEqual([
      '.NET.md',
      'Core.md',
    ])
  })

  it.each([
    ['no definitions', '{"titles": {}}', 'not a space file'],
    ['null titles', '{"propertyDefinitions": [], "titles": null}', 'not a space file'],
    [
      'a title that is no string',
      '{"propertyDefinitions": [], "titles": {"a.md": 1}}',
      'not a space file',
    ],
    [
      'a definition without a type',
      '{"propertyDefinitions": [{"key": "k", "options": null}], "titles": {}}',
      'not a property definition',
    ],
    ['a list for a file', '[]', 'not a space file'],
    ['a list for titles', '{"propertyDefinitions": [], "titles": []}', 'not a space file'],
    [
      'a list for a definition',
      '{"propertyDefinitions": [[]], "titles": {}}',
      'not a property definition',
    ],
    [
      'a definition whose key is no string',
      '{"propertyDefinitions": [{"key": 1, "value_type": "text", "options": null}], "titles": {}}',
      'not a property definition',
    ],
    [
      'a definition whose options are no string',
      '{"propertyDefinitions": [{"key": "k", "value_type": "select", "options": 1}], "titles": {}}',
      'not a property definition',
    ],
  ])('says a space file with %s, and restores nothing from it', async (_, text, reason) => {
    const files = [folderFile([text], 'space.json', 'Export/.agaric/space.json', '')]
    const restored = await restoreSpaceFile(files, 'SPACE')
    expect(restored.titles.size).toBe(0)
    expect(restored.warnings).toEqual([t('data.importSpaceFileFailed', { reason })])
  })

  it('reads no space file from a plain pick, which has no folder', async () => {
    const file = new File(['{"propertyDefinitions": [], "titles": {"a.md": "b"}}'], 'space.json')
    expect(await restoreSpaceFile([file], 'SPACE')).toEqual({ titles: new Map(), warnings: [] })
  })

  it('reads a path back as the importer titles it: no `.md`, segments trimmed, empty ones dropped', () => {
    expect(pathTitle(' a / /b .md')).toBe('a/b')
    expect(pathTitle('a_b.md')).toBe('a_b')
    expect(pathTitle('a/https://b.c.md')).toBe('a/https://b.c')
    expect(pathTitle('Notes.MD')).toBe('Notes.MD')
  })

  it('reads a backslash in a path as a folder separator', () => {
    expect(pathTitle('a\\b.md')).toBe('a/b')
  })
})

// A pick of the whole unzipped *Export all spaces* ZIP restores each space.
describe('vaultRestoreSpaces', () => {
  const named = (name: string) =>
    JSON.stringify({ name, propertyDefinitions: [], titles: {} } satisfies SpaceFile)
  const spaceJson = (path: string, text: string) => folderFile([text], 'space.json', path, '')
  const vault = (): File[] => [
    spaceJson('Vault/Personal_x/.agaric/space.json', named('Personal/x')),
    folderFile(['- a'], 'a.md', 'Vault/Personal_x/a.md'),
    // An export from before the space file named its space.
    spaceJson('Vault/Work/.agaric/space.json', '{"propertyDefinitions": [], "titles": {}}'),
    folderFile(['- b'], 'b.md', 'Vault/Work/sub/b.md'),
    folderFile(['report'], 'export-report.txt', 'Vault/.agaric/export-report.txt', 'text/plain'),
  ]
  const relPaths = (files: readonly VaultEntry[]) =>
    files.map((file) => vaultRelativePath(file.webkitRelativePath))

  it("reads each top-level folder as a space named by its space file, else the folder, with the folder's files as if it were picked", async () => {
    const spaces = await vaultRestoreSpaces(vault())

    expect(spaces?.map(({ name, files }) => ({ name, paths: relPaths(files) }))).toEqual([
      { name: 'Personal/x', paths: ['.agaric/space.json', 'a.md'] },
      { name: 'Work', paths: ['.agaric/space.json', 'sub/b.md'] },
    ])
  })

  it('names a space by its folder when its space file names it with anything but text', async () => {
    const spaces = await vaultRestoreSpaces([
      spaceJson(
        'Vault/Work/.agaric/space.json',
        '{"name": 7, "propertyDefinitions": [], "titles": {}}',
      ),
      folderFile(['- b'], 'b.md', 'Vault/Work/b.md'),
    ])

    expect(spaces?.map(({ name }) => name)).toEqual(['Work'])
  })

  it('names a space by its folder, and logs why, when its space file is not JSON', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const spaces = await vaultRestoreSpaces([
      spaceJson('Vault/Work/.agaric/space.json', '{"name": "Wo'),
      folderFile(['- b'], 'b.md', 'Vault/Work/b.md'),
    ])

    expect(spaces?.map(({ name }) => name)).toEqual(['Work'])
    expect(warn).toHaveBeenCalledWith(
      'vault-import',
      'space file unreadable',
      { folder: 'Work' },
      expect.any(SyntaxError),
    )
  })

  it('restores a space whose folder name is one character long', async () => {
    const spaces = await vaultRestoreSpaces([
      spaceJson('Vault/A/.agaric/space.json', named('A')),
      folderFile(['- a'], 'a.md', 'Vault/A/a.md'),
    ])

    expect(spaces?.map(({ name, files }) => ({ name, paths: relPaths(files) }))).toEqual([
      { name: 'A', paths: ['.agaric/space.json', 'a.md'] },
    ])
  })

  // The desktop app's folder pick reads each file from disk on demand.
  it('moves a file read from disk below the picked folder with its reader kept', async () => {
    const onDisk = (path: string, text: string): VaultEntry => ({
      name: path.slice(path.lastIndexOf('/') + 1),
      webkitRelativePath: `Vault/${path}`,
      size: text.length,
      text: () => Promise.resolve(text),
    })

    const spaces = await vaultRestoreSpaces([
      onDisk('Work/.agaric/space.json', named('Work')),
      onDisk('Work/sub/b.md', '- b'),
    ])

    const files = spaces?.[0]?.files ?? []
    expect(relPaths(files)).toEqual(['.agaric/space.json', 'sub/b.md'])
    expect(await files[1]?.text()).toBe('- b')
  })

  it('is not put off by a hidden file the system left at the top level', async () => {
    const spaces = await vaultRestoreSpaces([
      folderFile(['\0'], '.DS_Store', 'Vault/.DS_Store', ''),
      ...vault(),
    ])

    expect(spaces?.map(({ name }) => name)).toEqual(['Personal/x', 'Work'])
  })

  it.each([
    [
      'a single-space export',
      [spaceJson('Vault/.agaric/space.json', named('Personal')), ...vault()],
    ],
    [
      'a plain Markdown folder',
      [folderFile(['- a'], 'a.md', 'Notes/A/a.md'), folderFile(['- b'], 'b.md', 'Notes/B/b.md')],
    ],
    [
      'a vault beside a top-level note',
      [...vault(), folderFile(['- r'], 'README.md', 'Vault/README.md')],
    ],
    [
      'a vault beside a top-level file named as a space folder is, but for one more letter',
      [...vault(), folderFile(['x'], 'Works', 'Vault/Works', '')],
    ],
    [
      'a vault one of whose folders has no space file',
      [...vault(), folderFile(['- c'], 'c.md', 'Vault/Other/c.md')],
    ],
    [
      'nothing but the root `.agaric/`',
      [folderFile(['report'], 'export-report.txt', 'Vault/.agaric/export-report.txt')],
    ],
  ])('reads %s as no vault', async (_, files) => {
    expect(await vaultRestoreSpaces(files)).toBeNull()
  })
})

describe('restoring a space file', () => {
  const CREATED_AT = '2026-01-01T00:00:00Z'

  /**
   * Serve the space's `stored` definitions as the backend keeps them: a create
   * of a key the space holds writes nothing, one of a built-in key or a key in
   * `refused` is refused. `stored` is the state the test re-queries.
   */
  function serveDefinitions(stored: PropertyDefinition[], refused: readonly string[] = []): void {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        list_property_defs: () => ({
          items: [...stored],
          next_cursor: null,
          has_more: false,
          total_count: stored.length,
        }),
        create_property_def: (args) => {
          const key = args['key'] as string
          const held = stored.find((def) => def.key === key)
          if (held?.builtin === true || refused.includes(key)) {
            return Promise.reject({ kind: 'validation', message: `cannot define ${key}` })
          }
          if (held !== undefined) return withOps(held)
          const def: PropertyDefinition = {
            key,
            value_type: args['valueType'] as string,
            options: args['options'] as string | null,
            created_at: CREATED_AT,
            builtin: false,
            ...(args['multiple'] === true ? { multiple: true } : {}),
            ...(typeof args['description'] === 'string'
              ? { description: args['description'] }
              : {}),
          }
          stored.push(def)
          return withOps(def)
        },
      }),
    )
  }

  const userDef = (
    key: string,
    value_type: string,
    options: string | null,
  ): PropertyDefinition => ({
    key,
    value_type,
    options,
    created_at: CREATED_AT,
    builtin: false,
  })

  /** The space's definitions, re-queried, without their bookkeeping. */
  async function definitions(): Promise<
    Array<Pick<PropertyDefinition, 'key' | 'value_type' | 'options'>>
  > {
    return (await listAllPropertyDefs('SPACE')).map(({ key, value_type, options }) => ({
      key,
      value_type,
      options,
    }))
  }

  const spaceFile = (space: unknown) => [
    folderFile([JSON.stringify(space)], 'space.json', 'Export/.agaric/space.json', ''),
  ]

  afterEach(() => {
    vi.mocked(invoke).mockReset()
    vi.restoreAllMocks()
  })

  it('creates each definition of the space file and answers its titles by path', async () => {
    const stored: PropertyDefinition[] = []
    serveDefinitions(stored)

    const restored = await restoreSpaceFile(
      spaceFile({
        propertyDefinitions: [
          { key: 'status', value_type: 'select', options: '["open","done"]' },
          { key: 'due', value_type: 'date', options: null },
        ],
        titles: { 'a_b.md': 'a:b', 'q.md': 'q?' },
      }),
      'SPACE',
    )

    expect(restored).toEqual({
      titles: new Map([
        ['a_b.md', 'a:b'],
        ['q.md', 'q?'],
      ]),
      warnings: [],
    })
    expect(await definitions()).toEqual([
      { key: 'status', value_type: 'select', options: '["open","done"]' },
      { key: 'due', value_type: 'date', options: null },
    ])
  })

  // A key that holds several values comes back holding several; one
  // written before the flag, without it, holds one.
  it('restores whether each definition holds several values', async () => {
    const stored: PropertyDefinition[] = []
    serveDefinitions(stored)

    await restoreSpaceFile(
      spaceFile({
        propertyDefinitions: [
          { key: 'authors', value_type: 'text', options: null, multiple: true },
          { key: 'due', value_type: 'date', options: null },
        ],
        titles: {},
      }),
      'SPACE',
    )

    const held = await listAllPropertyDefs('SPACE')
    expect(held.map(({ key, multiple }) => ({ key, multiple }))).toEqual([
      { key: 'authors', multiple: true },
      { key: 'due', multiple: undefined },
    ])
  })

  it("restores each definition's description, and none on one written without it", async () => {
    const stored: PropertyDefinition[] = []
    serveDefinitions(stored)

    await restoreSpaceFile(
      spaceFile({
        propertyDefinitions: [
          { key: 'effort', value_type: 'number', options: null, description: 'Hours it takes' },
          { key: 'due', value_type: 'date', options: null },
        ],
        titles: {},
      }),
      'SPACE',
    )

    const held = await listAllPropertyDefs('SPACE')
    expect(held.map(({ key, description }) => ({ key, description }))).toEqual([
      { key: 'effort', description: 'Hours it takes' },
      { key: 'due', description: undefined },
    ])
  })

  // An export from before a key became built-in still lists it.
  it('leaves alone each definition the space holds, a built-in one included, and warns of none', async () => {
    const stored = [
      userDef('status', 'select', '["mine"]'),
      { ...userDef('repeat', 'text', null), builtin: true },
    ]
    serveDefinitions(stored)

    const restored = await restoreSpaceFile(
      spaceFile({
        propertyDefinitions: [
          { key: 'status', value_type: 'select', options: '["theirs"]' },
          { key: 'repeat', value_type: 'text', options: null },
          { key: 'owner', value_type: 'text', options: null },
        ],
        titles: {},
      }),
      'SPACE',
    )

    expect(restored.warnings).toEqual([])
    expect(await definitions()).toEqual([
      { key: 'status', value_type: 'select', options: '["mine"]' },
      { key: 'repeat', value_type: 'text', options: null },
      { key: 'owner', value_type: 'text', options: null },
    ])
  })

  it('warns of and logs a definition the space refuses, and restores the others', async () => {
    const stored: PropertyDefinition[] = []
    serveDefinitions(stored, ['bad'])
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const restored = await restoreSpaceFile(
      spaceFile({
        propertyDefinitions: [
          { key: 'bad', value_type: 'text', options: null },
          { key: 'good', value_type: 'number', options: null },
        ],
        titles: { 'a.md': 'b' },
      }),
      'SPACE',
    )

    expect(restored).toEqual({
      titles: new Map([['a.md', 'b']]),
      warnings: [t('data.importPropertyDefFailed', { key: 'bad', reason: 'cannot define bad' })],
    })
    expect(await definitions()).toEqual([{ key: 'good', value_type: 'number', options: null }])
    expect(warn).toHaveBeenCalledWith(
      'vault-import',
      'property definition restore failed',
      { key: 'bad' },
      { kind: 'validation', message: 'cannot define bad' },
    )
  })

  it("warns of and logs a space whose definitions cannot be read, still answering the file's titles", async () => {
    const failure = { kind: 'database', message: 'list failed' }
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({ list_property_defs: () => Promise.reject(failure) }),
    )
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const restored = await restoreSpaceFile(
      spaceFile({
        propertyDefinitions: [{ key: 'k', value_type: 'text', options: null }],
        titles: { 'a.md': 'b' },
      }),
      'SPACE',
    )

    expect(restored).toEqual({
      titles: new Map([['a.md', 'b']]),
      warnings: [t('data.importSpaceFileFailed', { reason: 'list failed' })],
    })
    expect(warn).toHaveBeenCalledWith(
      'vault-import',
      'property definitions unreadable',
      undefined,
      failure,
    )
  })

  it('logs a space file it cannot read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    await restoreSpaceFile(spaceFile({ titles: {} }), 'SPACE')

    expect(warn).toHaveBeenCalledWith(
      'vault-import',
      'space file unreadable',
      undefined,
      new TypeError('not a space file'),
    )
  })

  // A tag's colour and offered keys come back on the tag of its name.
  describe('tags', () => {
    type Props = Map<string, { value_text: string | null; value_list: PropertyList | null }>

    /**
     * Serve the space's tags as the backend keeps them: `create_block` of a tag
     * answers the one of that name or makes it, and each tag's properties are
     * kept by id. `refused` names tags whose properties cannot be written.
     */
    function serveTags(tags: Map<string, Props>, refused: readonly string[] = []): void {
      const names = () => [...tags.keys()]
      const nameOf = (id: string) => names()[Number(id.slice('TAG'.length))] ?? ''
      const row = (
        key: string,
        value: { value_text: string | null; value_list: PropertyList | null },
      ) => ({
        key,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
        ...value,
      })
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          list_property_defs: () => ({
            items: [],
            next_cursor: null,
            has_more: false,
            total_count: 0,
          }),
          create_block: (args) => {
            expect(args['blockType']).toBe('tag')
            expect(args['scope']).toEqual({ kind: 'active', space_id: 'SPACE' })
            const name = args['content'] as string
            if (!tags.has(name)) tags.set(name, new Map())
            return withOps({ id: `TAG${names().indexOf(name)}` }) as never
          },
          get_properties: (args) =>
            [...(tags.get(nameOf(args['blockId'] as string)) ?? new Map())].map(([key, value]) =>
              row(key, value),
            ),
          set_property: (args) => {
            const name = nameOf(args['blockId'] as string)
            if (refused.includes(name)) {
              return Promise.reject({ kind: 'validation', message: `cannot set ${name}` })
            }
            const value = args['value'] as { value_text: string | null; value_list?: PropertyList }
            tags.get(name)?.set(args['key'] as string, {
              value_text: value.value_text,
              value_list: value.value_list ?? null,
            })
            return withOps({ id: args['blockId'] }) as never
          },
        }),
      )
    }

    interface TagSettings {
      color?: string | null
      properties?: PropertyList | null
      defaults?: string | null
      table?: string | null
      referencedBy?: PropertyList | null
    }

    /** Each tag's colour, key lists, defaults and table, re-queried by name. */
    async function tagSettings(tags: Map<string, Props>): Promise<Record<string, TagSettings>> {
      const out: Record<string, TagSettings> = {}
      for (const [index, name] of [...tags.keys()].entries()) {
        const rows = (await invoke('get_properties', { blockId: `TAG${index}` })) as Array<{
          key: string
          value_text: string | null
          value_list: PropertyList | null
        }>
        const color = rows.find((r) => r.key === 'color')
        const properties = rows.find((r) => r.key === 'tag_properties')
        const defaults = rows.find((r) => r.key === 'tag_defaults')
        const table = rows.find((r) => r.key === 'tag_table')
        const referencedBy = rows.find((r) => r.key === 'tag_referenced_by')
        out[name] = {
          ...(color === undefined ? {} : { color: color.value_text }),
          ...(properties === undefined ? {} : { properties: properties.value_list }),
          ...(defaults === undefined ? {} : { defaults: defaults.value_text }),
          ...(table === undefined ? {} : { table: table.value_text }),
          ...(referencedBy === undefined ? {} : { referencedBy: referencedBy.value_list }),
        }
      }
      return out
    }

    it('gives each tag of the space file its colour and offered keys, making the tag it lacks', async () => {
      const tags = new Map<string, Props>()
      serveTags(tags)

      const restored = await restoreSpaceFile(
        spaceFile({
          propertyDefinitions: [],
          titles: {},
          tags: [
            {
              name: 'work',
              color: 'accent-blue',
              properties: ['effort', 'owner'],
              defaults: '{"owner":"me"}',
              table: '{}',
            },
            { name: 'work/meeting', properties: ['agenda'], referencedBy: ['held_at'] },
            { name: 'red', color: '#ff0000' },
            { name: 'bare', properties: [] },
          ],
        }),
        'SPACE',
      )

      expect(restored.warnings).toEqual([])
      expect(await tagSettings(tags)).toStrictEqual({
        work: {
          color: 'accent-blue',
          properties: ['effort', 'owner'],
          defaults: '{"owner":"me"}',
          table: '{}',
        },
        'work/meeting': { properties: ['agenda'], referencedBy: ['held_at'] },
        red: { color: '#ff0000' },
        bare: {},
      })
    })

    it('leaves alone the colour and offered keys a tag of the space already holds', async () => {
      const tags = new Map<string, Props>([
        [
          'work',
          new Map([
            ['color', { value_text: 'accent-green', value_list: null }],
            ['tag_properties', { value_text: null, value_list: ['mine'] }],
            ['tag_table', { value_text: '{"sort":[]}', value_list: null }],
            ['tag_defaults', { value_text: '{"mine":"a"}', value_list: null }],
            ['tag_referenced_by', { value_text: null, value_list: ['author'] }],
          ]),
        ],
      ])
      serveTags(tags)

      await restoreSpaceFile(
        spaceFile({
          propertyDefinitions: [],
          titles: {},
          tags: [
            {
              name: 'work',
              color: 'accent-blue',
              properties: ['effort'],
              defaults: '{"effort":"1"}',
              table: '{}',
              referencedBy: ['editor'],
            },
          ],
        }),
        'SPACE',
      )

      expect(await tagSettings(tags)).toEqual({
        work: {
          color: 'accent-green',
          properties: ['mine'],
          defaults: '{"mine":"a"}',
          table: '{"sort":[]}',
          referencedBy: ['author'],
        },
      })
    })

    it('warns of and logs a tag it cannot restore, and restores the others', async () => {
      const tags = new Map<string, Props>()
      serveTags(tags, ['bad'])
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

      const restored = await restoreSpaceFile(
        spaceFile({
          propertyDefinitions: [],
          titles: {},
          tags: [
            { name: 'bad', color: 'accent-blue' },
            { name: 'good', color: 'accent-red' },
          ],
        }),
        'SPACE',
      )

      expect(restored.warnings).toEqual([
        t('data.importTagFailed', { name: 'bad', reason: 'cannot set bad' }),
      ])
      expect(await tagSettings(tags)).toEqual({ bad: {}, good: { color: 'accent-red' } })
      expect(warn).toHaveBeenCalledWith(
        'vault-import',
        'tag restore failed',
        { name: 'bad' },
        { kind: 'validation', message: 'cannot set bad' },
      )
    })
  })

  it.each([
    ['titles that are a string', { propertyDefinitions: [], titles: 'ab' }, 'not a space file'],
    [
      'one title that is no string among others',
      { propertyDefinitions: [], titles: { 'a.md': 'b', 'c.md': 1 } },
      'not a space file',
    ],
    ['a null definition', { propertyDefinitions: [null], titles: {} }, 'not a property definition'],
    [
      'a tag without a name',
      { propertyDefinitions: [], titles: {}, tags: [{ color: 'accent-blue' }] },
      'not a tag',
    ],
    [
      'a colour that is no string',
      { propertyDefinitions: [], titles: {}, tags: [{ name: 'a', color: 1 }] },
      'not a tag',
    ],
    [
      'a table that is no string',
      { propertyDefinitions: [], titles: {}, tags: [{ name: 'a', table: {} }] },
      'not a tag',
    ],
    [
      'an offered key that is no string',
      { propertyDefinitions: [], titles: {}, tags: [{ name: 'a', properties: ['k', 1] }] },
      'not a tag',
    ],
    [
      'keys that take its pages that are no list',
      { propertyDefinitions: [], titles: {}, tags: [{ name: 'a', referencedBy: 'author' }] },
      'not a tag',
    ],
    [
      'defaults that are no string',
      { propertyDefinitions: [], titles: {}, tags: [{ name: 'a', defaults: { k: 'v' } }] },
      'not a tag',
    ],
    [
      'tags that are no list',
      { propertyDefinitions: [], titles: {}, tags: {} },
      'not a space file',
    ],
    [
      'a flag that is not a boolean',
      {
        propertyDefinitions: [{ key: 'k', value_type: 'text', options: null, multiple: 'yes' }],
        titles: {},
      },
      'not a property definition',
    ],
    [
      'a description that is not a string',
      {
        propertyDefinitions: [{ key: 'k', value_type: 'text', options: null, description: 1 }],
        titles: {},
      },
      'not a property definition',
    ],
  ])('says a space file with %s, and restores nothing from it', async (_, space, reason) => {
    serveDefinitions([])

    const restored = await restoreSpaceFile(spaceFile(space), 'SPACE')

    expect(restored).toEqual({
      titles: new Map(),
      warnings: [t('data.importSpaceFileFailed', { reason })],
    })
  })
})

describe('folder picks of other note formats (#6032)', () => {
  it('imports `.markdown`, `.mdx` and `.txt` as Markdown, each titled without its extension', async () => {
    const files = [
      folderFile(['- one'], 'one.markdown', 'Vault/one.markdown'),
      folderFile(['- two'], 'two.mdx', 'Vault/two.mdx'),
      folderFile(['- three'], 'three.txt', 'Vault/sub/three.txt', 'text/plain'),
      folderFile([new Uint8Array([1])], 'pic.png', 'Vault/pic.png', 'image/png'),
    ]

    const units = mdFilesToUnits(files, indexVaultFiles(files), false)
    expect(await units[0]?.load()).toMatchObject({ attached: [] })
    expect(await loadAll(files)).toEqual([
      { path: 'one.md', content: '- one' },
      { path: 'two.md', content: '- two' },
      { path: 'sub/three.md', content: '- three' },
    ])
  })

  it('counts the files a pick skips: not a note, an image or a PDF, and not hidden', () => {
    const files = [
      folderFile(['- n'], 'note.md', 'Vault/note.md'),
      folderFile(['x'], 'pic.PNG', 'Vault/pic.PNG', 'image/png'),
      folderFile(['x'], 'paper.pdf', 'Vault/paper.pdf', 'application/pdf'),
      folderFile(['x'], 'data.bin', 'Vault/data.bin', ''),
      folderFile(['x'], 'sheet.csv', 'Vault/sheet.csv', 'text/csv'),
      folderFile(['x'], 'Part-1.ZIP', 'Vault/Part-1.ZIP', 'application/zip'),
      folderFile(['{}'], 'app.json', 'Vault/.obsidian/app.json', 'application/json'),
      folderFile(['x'], '.DS_Store', 'Vault/.DS_Store', ''),
    ]

    expect(skippedFiles(files, false, new Set())).toEqual({ other: 2, databases: 0, zips: 1 })
  })

  it('does not count as skipped a file a note embedded, whatever its type', () => {
    const files = [
      folderFile(['![[data.csv]]'], 'note.md', 'Vault/note.md'),
      folderFile(['a,b'], 'data.csv', 'Vault/data.csv', 'text/csv'),
      folderFile(['{}'], 'raw.json', 'Vault/sub/raw.json', 'application/json'),
    ]

    expect(skippedFiles(files, false, new Set(['data.csv']))).toEqual({
      other: 1,
      databases: 0,
      zips: 0,
    })
  })

  it('takes a `.jpg` as an image, and counts a file whose image extension is not its last', () => {
    const jpg = folderFile(['x'], 'photo.jpg', 'Vault/photo.jpg', 'image/jpeg')
    const bak = folderFile(['x'], 'pic.png.bak', 'Vault/pic.png.bak', '')

    expect(skippedFiles([jpg], false, new Set())).toEqual({ other: 0, databases: 0, zips: 0 })
    expect(skippedFiles([bak], false, new Set())).toEqual({ other: 1, databases: 0, zips: 0 })
  })

  it("does not count a Logseq graph's config.edn, which the import reads for titles", () => {
    const config = folderFile(['{}'], 'config.edn', 'Graph/logseq/config.edn', 'text/plain')
    const other = folderFile(['{}'], 'config.edn', 'Graph/other/config.edn', 'text/plain')

    expect(skippedFiles([config, other], false, new Set())).toEqual({
      other: 1,
      databases: 0,
      zips: 0,
    })
  })

  it('does not count a hidden file of a plain pick, which has no folder path', () => {
    const hidden = new File(['x'], '.DS_Store')
    const shown = new File(['x'], 'data.bin')

    expect(skippedFiles([hidden], false, new Set())).toEqual({ other: 0, databases: 0, zips: 0 })
    expect(skippedFiles([shown], false, new Set())).toEqual({ other: 1, databases: 0, zips: 0 })
  })
})

describe('Notion export (#6032)', () => {
  const PLAN = '0123456789abcdef0123456789abcdef'
  const OTHER = 'fedcba9876543210fedcba9876543210'
  const SUB = 'aaaabbbbccccddddeeeeffff00001111'

  const planMd = [
    '# Plan',
    '',
    'Status: In progress',
    'Due date: 2026-11-01',
    'Categoría: diseño',
    '',
    `See [Other](Other%20${OTHER}.md), [Sub](Plan%20${PLAN}/Sub%20${SUB}.md) and ![pic](Plan%20${PLAN}/pic.png).`,
    '',
    '<aside>',
    '💡 Mind the deadline.',
    '',
    'Second line.',
    '</aside>',
    '',
    '<details>',
    '<summary>More</summary>',
    '',
    'Hidden text',
    '',
    '</details>',
  ].join('\n')

  const notionFiles = (): File[] => [
    folderFile([planMd], `Plan ${PLAN}.md`, `Export/Plan ${PLAN}.md`),
    folderFile(['# Other\n\nBody'], `Other ${OTHER}.md`, `Export/Other ${OTHER}.md`),
    folderFile(['# Sub\n\nChild'], `Sub ${SUB}.md`, `Export/Plan ${PLAN}/Sub ${SUB}.md`),
    folderFile(['Name,Status'], `Tasks ${OTHER}.csv`, `Export/Tasks ${OTHER}.csv`, 'text/csv'),
    folderFile(
      ['Name,Status'],
      `Tasks ${OTHER}_all.csv`,
      `Export/Tasks ${OTHER}_all.csv`,
      'text/csv',
    ),
  ]

  it('titles each page without its id, and its links, `%20`-encoded or in a folder, name those titles', async () => {
    const [plan, other, sub] = await loadAll(notionFiles())

    expect([plan?.path, other?.path, sub?.path]).toEqual(['Plan.md', 'Other.md', 'Plan/Sub.md'])
    // The backend resolves `Other.md` and `Plan/Sub.md` against the folder of
    // `Plan` to the pages `Other` and `Plan/Sub`.
    expect(plan?.content).toContain(
      `See [Other](Other.md), [Sub](Plan/Sub.md) and ![pic](Plan%20${PLAN}/pic.png).`,
    )
  })

  it('makes the property lines page properties, and a callout of each aside and toggle', async () => {
    const [plan, other] = await loadAll(notionFiles())

    expect(plan?.content).toBe(
      [
        'status:: In progress',
        'due-date:: 2026-11-01',
        'categoria:: diseño',
        '',
        `See [Other](Other.md), [Sub](Plan/Sub.md) and ![pic](Plan%20${PLAN}/pic.png).`,
        '',
        '> [!note] 💡 Mind the deadline.',
        '>',
        '> Second line.',
        '',
        '> [!note] More',
        '> Hidden text',
      ].join('\n'),
    )
    // The `# Other` title heading goes; the body has no property lines.
    expect(other?.content).toBe('Body')
  })

  it('keeps a heading that is no longer form of the file name, after the properties, and prose that is not all properties', async () => {
    const page = folderFile(
      ['# Goals\n\nOwner: Ann\n\nNote: this line\nis prose\n'],
      `Plan ${PLAN}.md`,
      `Export/Plan ${PLAN}.md`,
    )

    const [loaded] = await loadAll([page])

    expect(loaded?.path).toBe('Plan.md')
    expect(loaded?.content).toBe('owner:: Ann\n\n# Goals\n\nNote: this line\nis prose\n')
  })

  it('leaves a code block as written: no callout and no link made of what it shows', async () => {
    const code = [
      '```html',
      '<details>',
      '<summary>More</summary>',
      `<a href="Other%20${OTHER}.md">[Other](Other%20${OTHER}.md)</a>`,
      '</details>',
      '```',
    ].join('\n')
    const page = folderFile([`# Plan\n\n${code}`], `Plan ${PLAN}.md`, `Export/Plan ${PLAN}.md`)

    const [loaded] = await loadAll([page])

    expect(loaded?.content).toBe(code)
  })

  /** The one page of an export whose text under its title is `body`. */
  const loadPlan = async (body: string) => {
    const page = folderFile([`# Plan\n\n${body}`], `Plan ${PLAN}.md`, `Export/Plan ${PLAN}.md`)
    const unit = mdFilesToUnits([page], null, true)[0]
    if (unit === undefined) throw new Error('no unit')
    return unit.load()
  }

  it('keeps as text a property no key can name, and reads the others beside it', async () => {
    const plan = await loadPlan('Space: Room 4\n状态: 完成\nOwner: Ann\n優先: \n\nBody')

    expect(plan.content).toBe('owner:: Ann\n\nSpace: Room 4\n状态: 完成\n\nBody')
    expect(plan.warnings).toEqual([
      'Plan.md: “Space: Room 4” was kept as text: no property can have that name.',
      'Plan.md: “状态: 完成” was kept as text: no property can have that name.',
    ])
  })

  it('reads a value that is one day as that day, and names its key a date', async () => {
    const plan = await loadPlan(
      [
        'Due date: December 30, 2026',
        'Met on: March 5, 2026 2:30 PM',
        'Call: April 1, 2026 14:30 (GMT+2)',
        'Trip: May 1, 2026 → May 4, 2026',
        'Never: February 30, 2026',
        'Note: on June 1, 2026',
        '',
        'Body',
      ].join('\n'),
    )

    expect(plan.content).toBe(
      [
        'due-date:: 2026-12-30',
        'met-on:: 2026-03-05',
        'call:: 2026-04-01',
        'trip:: May 1, 2026 → May 4, 2026',
        'never:: February 30, 2026',
        'note:: on June 1, 2026',
        '',
        'Body',
      ].join('\n'),
    )
    expect(plan.typedKeys).toEqual(
      ['due-date', 'met-on', 'call'].map((key) => ({ key, type: 'date' })),
    )
    expect(plan.warnings).toEqual([
      'Plan.md: “Met on: March 5, 2026 2:30 PM” was read as a day, without its time.',
      'Plan.md: “Call: April 1, 2026 14:30 (GMT+2)” was read as a day, without its time.',
    ])
  })

  it('reads any name without a colon, an empty value as none, and keeps two columns apart', async () => {
    const plan = await loadPlan(
      'Finished?: Yes\n✅ Done / not: No\nPrice ($): 3\nPrice (€): 4\nOwner [old]: Ann\nTeam: \n\nBody',
    )

    expect(plan.content).toBe(
      'finished:: Yes\ndone-not:: No\nprice:: 3\nprice-2:: 4\nowner-old:: Ann\n\nBody',
    )
  })

  it('gives each column a key no other column has, however the two are spelled', async () => {
    const plan = await loadPlan(
      'Price: 1\nPrice 2: 2\nPrice?: 3\nDue date: soon\nDue_date: later\n\nBody',
    )

    expect(plan.content).toBe(
      'price:: 1\nprice-2:: 2\nprice-3:: 3\ndue-date:: soon\ndue_date-2:: later\n\nBody',
    )
  })

  it.each([
    ['a line under a name no key can have', '注意: 明天'],
    ['a lone line that ends in a colon', 'Ingredients:'],
    ['lines under one that ends in a colon', 'Ingredients:\nFlour: 500 g\nSugar: 200 g'],
    ['an image with a caption', '![Figure 1: The plan](T/plan.png)'],
    ['a link with a colon in its name', 'See [the doc: v2](https://x.y): good'],
    ['a link before the colon', 'See [the doc](plan.md): good'],
    ['a footnote', '[^1]: The source'],
    ['a list', '- Milk: 2\n- Eggs: 6'],
    ['tasks', '- [ ] Call: Ann'],
    ['numbered steps', '1. Mix: well\n2. Bake: long'],
    ['a quote', '> Ann: hello'],
    ['bold lead-ins', '**Goal**: ship'],
    ['a name of more than 64 characters', `${'x'.repeat(65)}: y`],
  ])('keeps %s as text', async (_, body) => {
    expect((await loadPlan(`${body}\n\nBody`)).content).toBe(`${body}\n\nBody`)
  })

  it('reports the database tables apart from other skipped files, each once though Notion writes it twice', () => {
    const files = notionFiles()

    expect(isNotionPick(files)).toBe(true)
    expect(skippedFiles(files, true, new Set())).toEqual({ other: 0, databases: 1, zips: 0 })
  })

  it('counts a file of the export that is neither a page nor a table as other', () => {
    const files = [...notionFiles(), folderFile(['x'], 'data.bin', 'Export/data.bin', '')]

    expect(skippedFiles(files, true, new Set())).toEqual({ other: 1, databases: 1, zips: 0 })
  })

  it('takes `_all` off only the end of a table name, so a table named like a file stays one', () => {
    const files = [
      folderFile(['a'], `log_all.csv ${OTHER}.csv`, `Export/log_all.csv ${OTHER}.csv`, 'text/csv'),
      folderFile(
        ['a'],
        `log_all.csv ${OTHER}_all.csv`,
        `Export/log_all.csv ${OTHER}_all.csv`,
        'text/csv',
      ),
    ]

    expect(skippedFiles(files, true, new Set())).toEqual({ other: 0, databases: 1, zips: 0 })
  })

  it('reads a pick as Notion by its Markdown names alone, however many images its pages hold', async () => {
    const files = [
      ...notionFiles(),
      ...['a', 'b', 'c', 'd'].map((n) =>
        folderFile(['x'], `${n}.png`, `Export/Plan ${PLAN}/${n}.png`, 'image/png'),
      ),
    ]

    const loaded = await loadAll(files)

    expect(loaded.map((l) => l.path)).toEqual(['Plan.md', 'Other.md', 'Plan/Sub.md'])
  })

  /** What each note of a pick brings besides its text. */
  const loadedNotes = (files: File[]) =>
    Promise.all(
      mdFilesToUnits(files, indexVaultFiles(files), isNotionPick(files)).map((unit) => unit.load()),
    )
  const picture = (path: string) =>
    folderFile([new Uint8Array([1])], basename(path), path, 'image/png')

  it("ships a page's pictures where the page's own folder is once the ids are gone", async () => {
    const dir = `Export/Plan ${PLAN}`
    const [sub] = await loadedNotes([
      folderFile(
        [`# Sub\n\n![](a.png) ![](Sub%20${SUB}/b.png) ![](../logo.png)`],
        `Sub ${SUB}.md`,
        `${dir}/Sub ${SUB}.md`,
      ),
      picture(`${dir}/a.png`),
      picture(`${dir}/Sub ${SUB}/b.png`),
      picture('Export/logo.png'),
    ])

    expect(sub?.path).toBe('Plan/Sub.md')
    expect(sub?.vaultFiles?.map((file) => file.path)).toEqual([
      'Plan/a.png',
      `Plan/Sub ${SUB}/b.png`,
      'logo.png',
    ])
    // Told apart from the skipped files by their own paths in the export.
    expect(sub?.attached).toEqual([
      `Plan ${PLAN}/a.png`,
      `Plan ${PLAN}/Sub ${SUB}/b.png`,
      'logo.png',
    ])
  })

  it('reads a relation as links to pages, each by its whole title and shipped with the note', async () => {
    const dir = `Export/People ${SUB}`
    const [plan, ann] = await loadedNotes([
      folderFile(
        [`# Plan\n\nOwner: Ann (People%20${SUB}/Ann%20${OTHER}.md)\nDue: December 30, 2026`],
        `Plan ${PLAN}.md`,
        `Export/Plan ${PLAN}.md`,
      ),
      folderFile(['# Ann\n\nHi'], `Ann ${OTHER}.md`, `${dir}/Ann ${OTHER}.md`),
      // Not a page of Notion's, so its lines say nothing about a relation.
      folderFile(['Owner: me'], 'readme.txt', 'Export/readme.txt', 'text/plain'),
    ])

    expect(plan?.content).toBe('owner:: [[People/Ann]]\ndue:: 2026-12-30\n')
    expect(plan?.typedKeys).toEqual([
      { key: 'due', type: 'date' },
      { key: 'owner', type: 'ref' },
    ])
    expect(plan?.vaultNotes).toEqual(['People/Ann.md'])
    expect(ann).toMatchObject({ typedKeys: [], vaultNotes: [], attached: [] })
  })

  it('takes in the tables of a database whose rows a page now lists', async () => {
    const [plan] = await loadedNotes([
      folderFile(
        [`# Plan\n\n[Tasks](Tasks%20${OTHER}.csv)`],
        `Plan ${PLAN}.md`,
        `Export/Plan ${PLAN}.md`,
      ),
      folderFile(['# Row\n\nx'], `Row ${SUB}.md`, `Export/Tasks ${OTHER}/Row ${SUB}.md`),
    ])

    expect(plan?.content).toContain('{{query path:"Tasks/*"')
    expect(plan?.attached).toEqual([`Tasks ${OTHER}.csv`, `Tasks ${OTHER}_all.csv`])
  })

  it('reads an export with folders named as those of a Logseq graph as Notion’s', async () => {
    const files = [
      folderFile(
        [`# Plan\n\nSee [Day](../journals/Day%20${OTHER}.md)`],
        `Plan ${PLAN}.md`,
        `Export/pages/Plan ${PLAN}.md`,
      ),
      folderFile(['# Day\n\nx'], `Day ${OTHER}.md`, `Export/journals/Day ${OTHER}.md`),
    ]
    expect(await loadedNotes(files)).toMatchObject([
      { path: 'pages/Plan.md', content: 'See [Day](../journals/Day.md)', dialect: 'Markdown' },
      { path: 'journals/Day.md', content: 'x', dialect: 'Markdown' },
    ])
  })

  it('reads a Logseq graph full of pages copied from Notion as the graph it is', async () => {
    const files = [
      folderFile(['{}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(['- x'], `Plan ${PLAN}.md`, `Graph/pages/Plan ${PLAN}.md`),
      folderFile(['title:: Ann\n\n- y'], `Ann ${OTHER}.md`, `Graph/pages/Ann ${OTHER}.md`),
      folderFile(['- z'], '2024_01_02.md', 'Graph/journals/2024_01_02.md'),
    ]
    expect(await loadedNotes(files)).toMatchObject([
      { path: `Plan ${PLAN}.md` },
      { path: 'Ann.md' },
      { path: '2024-01-02.md' },
    ])
  })

  it('keeps a text note of the export as written, reading only its Markdown pages as Notion', async () => {
    const files = [
      ...notionFiles(),
      folderFile(['# readme\n\nStatus: draft'], 'readme.txt', 'Export/readme.txt', 'text/plain'),
    ]

    const loaded = await loadAll(files)

    expect(loaded[3]).toEqual({ path: 'readme.md', content: '# readme\n\nStatus: draft' })
  })

  it('titles a page by its heading', async () => {
    const page = folderFile(
      ['# Trip: Oslo\n\nx'],
      `Trip Oslo ${PLAN}.md`,
      `Export/Trip Oslo ${PLAN}.md`,
    )
    expect(await loadedNotes([page])).toMatchObject([{ path: 'Trip: Oslo.md', content: 'x' }])
  })

  it('leaves a plain folder alone when only some names end in an id', async () => {
    const aside = '# a\n\nStatus: draft\n\n<aside>\nx\n</aside>\n'
    const files = [
      folderFile([aside], 'a.md', 'Vault/a.md'),
      folderFile(['- b'], 'b.md', 'Vault/b.md'),
      folderFile(['- odd'], `Odd ${PLAN}.md`, `Vault/Odd ${PLAN}.md`),
      folderFile(['x,y'], 'table.csv', 'Vault/table.csv', 'text/csv'),
    ]

    const loaded = await loadAll(files)

    expect(loaded.map((l) => l.path)).toEqual(['a.md', 'b.md', `Odd ${PLAN}.md`])
    expect(loaded[0]?.content).toBe(aside)
    expect(skippedFiles(files, isNotionPick(files), new Set())).toEqual({
      other: 1,
      databases: 0,
      zips: 0,
    })
  })
})

describe('Org files (#6032)', () => {
  const org = [
    '#+TITLE: Org Tasks',
    '#+STARTUP: overview',
    ':PROPERTIES:',
    ':category: work',
    ':END:',
    '',
    'Intro with [[https://orgmode.org][Org]], [[file:notes/my other.org][Other]] and [[file:pic.png]].',
    '# a comment',
    '',
    '* TODO [#A] Write report',
    '  SCHEDULED: <2026-11-02 Mon> DEADLINE: <2026-11-05 Thu>',
    '  :PROPERTIES:',
    '  :Owner: Alice',
    '  :END:',
    '  Body line.',
    '  - nested item',
    '    - deeper',
    '** DONE Gather data',
    '   CLOSED: [2026-10-30 Fri 10:00]',
    '   #+BEGIN_SRC python',
    '   def f():',
    '       return 1',
    '   ,* not a headline',
    '   #+END_SRC',
    '| a | b |',
    '|---+---|',
    '* Plain [[Page][label]] and [[Page]]',
  ].join('\n')

  it('makes headlines nested blocks with their task syntax, drawers properties and links Markdown', async () => {
    const [loaded] = await loadAll([folderFile([org], 'tasks.org', 'Vault/tasks.org', '')])

    expect(loaded?.content).toBe(
      [
        'category:: work',
        '#+STARTUP: overview',
        '',
        'Intro with [Org](https://orgmode.org), [Other](notes/my%20other.md) and ![](pic.png).',
        '',
        '- TODO [#A] Write report',
        '  SCHEDULED: <2026-11-02 Mon> DEADLINE: <2026-11-05 Thu>',
        '  Owner:: Alice',
        '  Body line.',
        '  - nested item',
        '    - deeper',
        '  - DONE Gather data',
        '    ```python',
        '    def f():',
        '        return 1',
        '    * not a headline',
        '    ```',
        '    | a | b |',
        '    |---+---|',
        '- Plain [[Page|label]] and [[Page]]',
        '',
      ].join('\n'),
    )
  })

  it('titles the page by `#+TITLE`, else by its file name', async () => {
    const titled = folderFile([org], 'tasks.org', 'Vault/sub/tasks.org', '')
    const untitled = folderFile(['* Only a headline'], 'loose.org', 'Vault/loose.org', '')

    const loaded = await loadAll([titled, untitled])

    expect(loaded.map((l) => l.path)).toEqual(['sub/Org Tasks.md', 'loose.md'])
  })

  it('titles the page by its file name when its `#+TITLE` is empty', async () => {
    const loaded = await loadAll([
      folderFile(['#+TITLE:\n* A\n'], 'bare.org', 'Vault/bare.org', ''),
    ])

    expect(loaded.map((l) => l.path)).toEqual(['bare.md'])
  })

  it('#6032 — keeps a / in a `#+TITLE` as a look-alike, so the page stays in its folder', async () => {
    const titled = folderFile(['#+TITLE: TCP/IP\n* A\n'], 'net.org', 'Vault/net.org', '')

    const loaded = await loadAll([titled])

    expect(loaded.map((l) => l.path)).toEqual(['TCP∕IP.md'])
  })

  const orgContent = async (text: string): Promise<string | undefined> =>
    (await loadAll([folderFile([text], 'a.org', 'Vault/a.org', '')]))[0]?.content

  it('keeps as text a property drawer with no `:END:`, which Org does not read as one', async () => {
    const text = ['* Task', '  :PROPERTIES:', '  :Owner: Alice', '  Body line.', '* Next']

    expect(await orgContent(text.join('\n'))).toBe(
      ['- Task', '  :PROPERTIES:', '  :Owner: Alice', '  Body line.', '- Next', ''].join('\n'),
    )
  })

  it('fences a source block longer than any backtick run in it, so the code stays whole', async () => {
    const text = [
      '* Doc',
      '  #+BEGIN_SRC markdown',
      '  ```sh',
      '  ls',
      '  ```',
      '  #+END_SRC',
      '  After.',
    ]

    expect(await orgContent(text.join('\n'))).toBe(
      ['- Doc', '  ````markdown', '  ```sh', '  ls', '  ```', '  ````', '  After.', ''].join('\n'),
    )
  })

  it('keeps as text a page property the app reserves, which the import would drop unsaid', async () => {
    const text = [':PROPERTIES:', ':Space: Room 4', ':Owner: Ann', ':END:', 'Intro.']

    expect(await orgContent(text.join('\n'))).toBe('Owner:: Ann\n:Space: Room 4\nIntro.\n')
  })

  const TARGET_ID = '5f2c0000-0000-4000-8000-000000000001'
  const FILE_ID = '5f2c0000-0000-4000-8000-000000000002'
  const LOST_ID = '5f2c0000-0000-4000-8000-000000000003'

  it('#6032 N4 — escapes a link to a heading, a custom id or an unknown id, so it names no page', async () => {
    const text = `* See [[*Budget]], [[*Budget][the budget]], [[#custom-id]] and [[id:${LOST_ID}]]`

    expect(await orgContent(text)).toBe(
      `- See \\[[*Budget]], \\[[*Budget][the budget]], \\[[#custom-id]] and \\[[id:${LOST_ID}]]\n`,
    )
  })

  it('#6032 N4 — links an `id:` to the headline or the file of the pick holding that `:ID:`', async () => {
    const roam = [
      ':PROPERTIES:',
      `:ID: ${FILE_ID}`,
      ':END:',
      '#+TITLE: Roam Notes',
      '* Target',
      '  :PROPERTIES:',
      `  :ID: ${TARGET_ID}`,
      '  :END:',
      '* Custom',
      '  :PROPERTIES:',
      '  :ID: custom-1',
      '  :END:',
    ].join('\n')
    const links = [
      `* See [[id:${TARGET_ID}][the target]] and [[id:${TARGET_ID}]]`,
      `* Back to [[id:${FILE_ID}][notes]] and [[id:${FILE_ID}]]`,
      `* Lost [[id:${LOST_ID}]] and [[id:custom-1]]`,
    ].join('\n')

    const [, linked] = await loadAll([
      folderFile([roam], 'roam.org', 'Vault/roam.org', ''),
      folderFile([links], 'links.org', 'Vault/links.org', ''),
    ])

    expect(linked?.content).toBe(
      [
        `- See ((${TARGET_ID})) and ((${TARGET_ID}))`,
        '- Back to [[Roam Notes|notes]] and [[Roam Notes]]',
        `- Lost \\[[id:${LOST_ID}]] and \\[[id:custom-1]]`,
        '',
      ].join('\n'),
    )
  })

  it('links a `file:` link to an Org file of the pick to the page its `#+TITLE` names', async () => {
    const [, linking, nested] = await loadAll([
      folderFile(['#+TITLE: Alpha Title\n* a'], 'a.org', 'Vault/a.org', ''),
      folderFile(
        ['* See [[file:a.org][see]], [[file:./a.org]] and [[file:sub/c.org][down]]'],
        'b.org',
        'Vault/b.org',
        '',
      ),
      folderFile(
        ['#+TITLE: Gamma\n* Up [[file:../a.org][up]] and [[file:c.org]]'],
        'c.org',
        'Vault/sub/c.org',
        '',
      ),
    ])

    expect(linking?.content).toBe(
      '- See [[Alpha Title|see]], [[Alpha Title]] and [[sub/Gamma|down]]\n',
    )
    expect(nested?.content).toBe('- Up [[Alpha Title|up]] and [[sub/Gamma]]\n')
  })

  it('#6032 N7 — reads the keywords of `#+TODO` lines as task states, open before the `|`, leaving those the importer reads', async () => {
    const text = [
      '#+TODO: TODO NEXT(n) NOW DOING WAIT(w@/!) | DONE(d) CANCELED(c)',
      '#+SEQ_TODO: IDEA | DROPPED',
      '#+TYP_TODO: Fred Sara',
      '* NEXT Call Bob',
      '* NOW Write',
      '* WAIT [#A] Reply',
      '* DOING Draft',
      '* CANCELED Trip',
      '* DROPPED Old idea',
      '* IDEA New one',
      '* Fred Review',
      '* Sara Report',
      '* NEXTSTEP stays text',
    ]

    expect(await orgContent(text.join('\n'))).toBe(
      [
        '- TODO Call Bob',
        '- NOW Write',
        '- WAIT [#A] Reply',
        '- DOING Draft',
        '- CANCELED Trip',
        '- DONE Old idea',
        '- TODO New one',
        '- TODO Review',
        '- DONE Report',
        '- NEXTSTEP stays text',
        '',
      ].join('\n'),
    )
  })

  it('#6032 N7 — makes `#+FILETAGS` the page tags and headline tags block tags', async () => {
    const text = [
      '#+FILETAGS: :work:@home:',
      '#+FILETAGS: :2024:',
      '* TODO Call Bob   :errand:@phone:',
      '* :solo:',
      '* At 10:30: no tags',
    ]

    expect(await orgContent(text.join('\n'))).toBe(
      [
        'tags:: work, @home, 2024',
        '- TODO Call Bob #[[errand]] #[[@phone]]',
        '- #[[solo]]',
        '- At 10:30: no tags',
        '',
      ].join('\n'),
    )
  })

  it('leaves a `file:` link to a Markdown note of the pick a relative link, for the backend to resolve', async () => {
    const [linking] = await loadAll([
      folderFile(['* See [[file:notes.md][the notes]]'], 'a.org', 'Vault/a.org', ''),
      folderFile(['- body'], 'notes.md', 'Vault/notes.md'),
    ])

    expect(linking?.content).toBe('- See [the notes](notes.md)\n')
  })

  it('#6032 N7 — keeps a headline tag whole in NFD, its accent a combining mark', async () => {
    const nfd = 'cafe\u0301'

    expect(await orgContent(`* Visit :${nfd}:`)).toBe(`- Visit #[[${nfd}]]\n`)
  })
})

describe('Logseq graph (#6033)', () => {
  const graph = () => [
    folderFile(
      ['{:journal/page-title-format "MMM do, yyyy"\n :file/name-format :triple-lowbar}'],
      'config.edn',
      'Graph/logseq/config.edn',
      '',
    ),
    folderFile(['- old'], '2026.md', 'Graph/logseq/bak/pages/a___b/2026.md'),
    folderFile(['- see [[Oct 21st, 2026]] [[A/B]]'], 'a___b.md', 'Graph/pages/a___b.md'),
    folderFile(['title:: Real/Title\n\n- q'], 'What%3F.md', 'Graph/pages/What%3F.md'),
    folderFile(['- why [[b]]'], 'Why%3F.md', 'Graph/pages/Why%3F.md'),
    folderFile(['- day'], '2026_10_21.md', 'Graph/journals/2026_10_21.md'),
  ]

  it("titles pages and journals as Logseq does, skipping the graph's own folder", async () => {
    expect(await loadAll(graph())).toEqual([
      { path: 'a/b.md', content: '- see [[2026-10-21]] [[A/B]]' },
      { path: 'Real/Title.md', content: 'title:: Real/Title\n\n- q' },
      { path: 'Why?.md', content: '- why [[b]]' },
      { path: '2026-10-21.md', content: '- day' },
    ])
  })

  it('ships the notes a link names by their whole titles, never a namespaced one', async () => {
    const both = folderFile(['- [[A/B]] and [[b]]'], 'c.md', 'Graph/pages/c.md')
    const files = [...graph(), both]
    const [namespaced, , leaf, , c] = mdFilesToUnits(files, indexVaultFiles(files), false)

    expect((await namespaced?.load())?.vaultNotes).toEqual(['2026-10-21.md'])
    expect((await leaf?.load())?.vaultNotes).toEqual([])
    expect((await c?.load())?.vaultNotes).toEqual([])
  })

  it("links a page's alias to that page, unless a page has that title, and a coming day to its day", async () => {
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(
        [
          'reviewer:: [[Sweetgrass]]\n\n- [[Sweetgrass]] [[Plain]] [[Own]] [[Jan 15th, 2027]]\n  with:: [[Own]]',
        ],
        'diary.md',
        'Graph/pages/diary.md',
      ),
      folderFile(
        ['aliases:: [[Sweetgrass]], plain, Own\n\n- x'],
        'a___Own.md',
        'Graph/pages/a___Own.md',
      ),
      folderFile(['alias:: sweetgrass\n\n- y'], 'Plain.md', 'Graph/pages/Plain.md'),
    ]

    const [diary, own] = await loadAll(files)
    expect(own?.content).toBe('aliases:: [[Sweetgrass]], plain, Own\n\n- x')
    expect(diary?.content).toBe(
      'reviewer:: [[a/Own]]\n\n- [[a/Own|Sweetgrass]] [[Plain]] [[a/Own|Own]] [[2027-01-15]]\n  with:: [[a/Own]]',
    )
  })

  it("ships a page's picture where its folder is once the page has left `pages/`", async () => {
    const files = [
      ...graph(),
      folderFile(
        ['- ![](in.png) ![](sub/deep.png) ![](../assets/out.png)'],
        'c.md',
        'Graph/pages/c.md',
      ),
      ...['pages/in.png', 'pages/sub/deep.png', 'assets/out.png'].map((path) =>
        folderFile([new Uint8Array([1])], basename(path), `Graph/${path}`, 'image/png'),
      ),
    ]
    const units = mdFilesToUnits(files, indexVaultFiles(files), false)
    const note = await units.find((unit) => unit.name === 'c.md')?.load()
    expect(note?.path).toBe('c.md')
    expect(note?.vaultFiles?.map((file) => file.path)).toEqual([
      'in.png',
      'sub/deep.png',
      'assets/out.png',
    ])
  })

  it('reads the file names its config sets, wherever the config falls in the pick', async () => {
    const files = [
      folderFile(['- legacy'], 'a.b.md', 'Graph/pages/a.b.md'),
      folderFile(['- day'], '2026_10_21.md', 'Graph/journals/2026_10_21.md'),
      folderFile(
        ['{:journal/page-title-format "MMM do, yyyy"}'],
        'config.edn',
        'Graph/logseq/config.edn',
        '',
      ),
    ]

    expect((await loadAll(files)).map((l) => l.path)).toEqual(['a/b.md', '2026-10-21.md'])
  })

  it('reads a pick with `pages/` and `journals/` but no config as a graph of the defaults', async () => {
    expect((await loadAll(graph().slice(2))).map((l) => l.path)).toEqual([
      'a/b.md',
      'Real/Title.md',
      'Why?.md',
      '2026-10-21.md',
    ])
  })

  // A page the graph makes a tag is that tag's page.
  it("imports a page the graph makes a tag as the tag's page, and its links name that page", async () => {
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(
        ['- ship #project #[[project]] [[project]] [[Plain]]'],
        'notes.md',
        'Graph/pages/notes.md',
      ),
      folderFile(['- the plan'], 'Project.md', 'Graph/pages/Project.md'),
      folderFile(['- see [[a/b]]'], 'Plain.md', 'Graph/pages/Plain.md'),
      folderFile(['tags:: [[a/b]]\n\n- x'], 'a___b.md', 'Graph/pages/a___b.md'),
      folderFile(['title:: Named\n\n- y #named'], 'other.md', 'Graph/pages/other.md'),
      folderFile(['- day [[Project]]'], '2026_10_21.md', 'Graph/journals/2026_10_21.md'),
    ]

    expect(await loadAll(files)).toEqual([
      { path: 'notes.md', content: '- ship #project #[[project]] [[Tag/Project]] [[Plain]]' },
      { path: 'Tag/Project.md', content: '- the plan' },
      { path: 'Plain.md', content: '- see [[Tag/a/b]]' },
      { path: 'Tag/a/b.md', content: 'tags:: [[a/b]]\n\n- x' },
      { path: 'Tag/Named.md', content: 'title:: Named\n\n- y #named' },
      { path: '2026-10-21.md', content: '- day [[Tag/Project]]' },
    ])
    const merges = await Promise.all(
      mdFilesToUnits(files, null, false).map(async (unit) =>
        typeof unit.merges === 'function' ? unit.merges() : unit.merges,
      ),
    )
    expect(merges).toEqual([
      'notes.md',
      'Tag/Project.md',
      'Plain.md',
      'Tag/a/b.md',
      'Tag/Named.md',
      '2026-10-21.md',
    ])
  })

  // A `title::` line is a Markdown page's: an Org page is titled by its `#+TITLE` or its file name.
  it('titles an Org page by its file name, not by a `title::` line it holds', async () => {
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(['title:: Other\n* the plan'], 'plan.org', 'Graph/pages/plan.org'),
    ]

    expect((await loadAll(files)).map(({ path }) => path)).toEqual(['plan.md'])
  })

  // Only a page under `pages/` is a tag's page: a note elsewhere keeps its name.
  it("keeps the name of a note outside `pages/` that shares a tag page's title", async () => {
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(['- ship #project'], 'notes.md', 'Graph/pages/notes.md'),
      folderFile(['- the plan'], 'Project.md', 'Graph/pages/Project.md'),
      folderFile(['- loose'], 'project.md', 'Graph/project.md'),
    ]

    expect((await loadAll(files)).map(({ path }) => path)).toEqual([
      'notes.md',
      'Tag/Project.md',
      'project.md',
    ])
  })

  // A Markdown page merges into the page of its Logseq title; an Org `#+TITLE` line in it is text.
  it('names the page a Markdown page merges into by its Logseq title, not an Org title line', async () => {
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(['#+TITLE: Other\n- body'], 'page.md', 'Graph/pages/page.md'),
    ]
    const [unit] = mdFilesToUnits(files, null, false)

    expect(typeof unit?.merges === 'function' ? await unit.merges() : unit?.merges).toBe('page.md')
    expect((await unit?.load())?.path).toBe('page.md')
  })

  // An Org page of a graph is titled by its `#+TITLE`, read only as
  // it converts, so a tag page is a Markdown page: the Org one keeps its title.
  it('keeps the title of an Org page the graph makes a tag, and its links', async () => {
    const files = [
      folderFile(['{:file/name-format :triple-lowbar}'], 'config.edn', 'Graph/logseq/config.edn'),
      folderFile(['- ship #proj [[proj]] #named'], 'notes.md', 'Graph/pages/notes.md'),
      folderFile(['* the plan'], 'proj.org', 'Graph/pages/proj.org'),
      folderFile(['#+TITLE: named\n* y'], 'other.org', 'Graph/pages/other.org'),
    ]

    expect((await loadAll(files)).map(({ path }) => path)).toEqual([
      'notes.md',
      'proj.md',
      'named.md',
    ])
    expect((await loadAll(files))[0]?.content).toBe('- ship #proj [[proj]] #named')
  })
})

describe('the encoding of a picked note', () => {
  const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0))
  const load = async (file: File | VaultEntry) => {
    const unit = mdFilesToUnits([file], null, false)[0]
    if (unit === undefined) throw new Error('no unit')
    const { content, warnings } = await unit.load()
    return { content, warnings }
  }

  it('reads a UTF-8 text once, from its text alone, and declares no dates of it', async () => {
    const entry: VaultEntry = {
      name: 'plain.md',
      webkitRelativePath: 'Notes/plain.md',
      size: 4,
      text: async () => 'Café',
    }
    expect(await mdFilesToUnits([entry], null, false)[0]?.load()).toMatchObject({
      content: 'Café',
      warnings: [],
      typedKeys: [],
    })
  })

  it('reads a text that is not UTF-8 as Windows-1252, and says so', async () => {
    const warnings = [
      'old.txt is not UTF-8. It was read as an older Windows text file: check its accented letters.',
    ]
    expect(await load(new File([latin1('Caf\u00E9 \u0096 M\u00FCller\u007F')], 'old.txt'))).toEqual(
      {
        content: 'Café – Müller\u007F',
        warnings,
      },
    )
    const disk: VaultEntry = {
      name: 'old.txt',
      webkitRelativePath: 'Notes/old.txt',
      size: 4,
      text: async () => 'Caf\uFFFD',
      base64: async () => btoa('Caf\u00E9'),
    }
    expect(await load(disk)).toEqual({ content: 'Café', warnings })
  })

  it('keeps the reading of a UTF-8 text with broken bytes, and says so', async () => {
    const bytes = new Uint8Array([...new TextEncoder().encode('Málaga '), 0xe9])
    expect(await load(new File([bytes], 'cut.md'))).toEqual({
      content: 'Málaga \uFFFD',
      warnings: ['Some letters of cut.md could not be read, and show as \uFFFD.'],
    })
  })

  it.each([
    ['little', true],
    ['big', false],
  ])('reads a UTF-16 text by its byte order mark, %s endian', async (_, little) => {
    const text = '\uFEFFCafé 状态\n- x'
    const bytes = new DataView(new ArrayBuffer(text.length * 2))
    for (let i = 0; i < text.length; i++) bytes.setUint16(i * 2, text.charCodeAt(i), little)
    expect(await load(new File([bytes], 'unicode.txt'))).toEqual({
      content: 'Café 状态\n- x',
      warnings: [],
    })
  })

  it.each(['ÿa', 'aþ', 'þa', 'aÿ'])(
    'takes half a byte order mark for the letter it is: %s',
    async (text) => {
      const bytes = Uint8Array.from(text, (letter) => letter.charCodeAt(0))
      expect(await load(new File([bytes], 'old.txt'))).toEqual({
        content: text,
        warnings: [t('data.importOldEncoding', { name: 'old.txt' })],
      })
    },
  )

  it('reads UTF-8 without a word, a written \uFFFD included', async () => {
    expect(await load(new File(['Málaga \uFFFD'], 'note.md'))).toEqual({
      content: 'Málaga \uFFFD',
      warnings: [],
    })
  })
})

describe('enexNotesToUnits', () => {
  const note = (title: string, attachments: EnexNote['attachments'] = []): EnexNote => ({
    title,
    markdown: `body of ${title}`,
    tags: [],
    createdMs: null,
    updatedMs: null,
    sourceUrl: null,
    attachments,
  })

  it('produces one unit per note, filename from the sanitized title, content from enexNoteToMarkdown', async () => {
    const alpha = note('Alpha')
    const notes = [alpha, note('Beta')]
    const units = enexNotesToUnits(notes, 'export.enex')
    expect(units).toHaveLength(2)

    expect(units[0]?.name).toBe('export/Alpha.md')
    const content0 = enexNoteToMarkdown(alpha)
    expect(units[0]?.bytes).toBe(content0.length)
    const loaded0 = await units[0]?.load()
    expect(loaded0?.content).toBe(content0)
    // Note-based units use the name as the IPC path.
    expect(loaded0?.path).toBe('export/Alpha.md')
    // No attachments ⇒ null vaultFiles (consistent with the single-file path).
    expect(loaded0?.vaultFiles).toBeNull()
  })

  it('#6032 — names a note titled with a / as one page, the / a look-alike', async () => {
    const [unit] = enexNotesToUnits([note('TCP/IP')], 'export.enex')
    expect(unit?.name).toBe('export/TCP∕IP.md')
    expect((await unit?.load())?.path).toBe('export/TCP∕IP.md')
  })

  it('ships decoded en-media attachment bytes as vaultFiles', async () => {
    const withMedia = note('Pic', [
      { path: 'pic.png', bytes: new Uint8Array([104, 101, 108, 108, 111]), mime: 'image/png' },
    ])
    const [unit] = enexNotesToUnits([withMedia], 'export.enex')
    const loaded = await unit?.load()
    expect(loaded?.vaultFiles).toHaveLength(1)
    expect(loaded?.vaultFiles?.[0]?.path).toBe('pic.png')
    expect(loaded?.vaultFiles?.[0]?.bytes).toBe('aGVsbG8=')
  })

  it('returns an empty list for no notes', () => {
    expect(enexNotesToUnits([], 'export.enex')).toEqual([])
  })

  it('names the page each note may merge into, and reads each as Markdown', async () => {
    const pic = { path: 'pic.png', bytes: new Uint8Array([1]), mime: 'image/png' }
    const units = enexNotesToUnits([note('Plain'), note('Pic', [pic])], 'export.enex')

    expect(units.map((u) => u.merges)).toEqual(['export/Plain.md', 'export/Pic.md'])
    expect(await Promise.all(units.map(async (u) => (await u.load()).dialect))).toEqual([
      'Markdown',
      'Markdown',
    ])
  })

  it('#2899 — converts attachment bytes lazily inside load(), not up front for every note', async () => {
    // Track WHEN each attachment's `bytes` is actually read (a getter, not a
    // plain field, so the read is observable). The pre-#2899 code did
    // `note.attachments.map((a) => ({ ..., bytes: Array.from(a.bytes) }))`
    // INSIDE the `enexNotesToUnits` `.map()` callback (i.e. at unit-build
    // time, before any `load()` runs) — that would read `a.bytes` for every
    // note immediately, so the `expect(accessed).toEqual([])` assertion
    // right after `enexNotesToUnits(...)` below would fail against the old
    // code (it would already read `['a.png', 'b.png']`).
    const accessed: string[] = []
    const makeAttachment = (path: string, raw: number[]): EnexNote['attachments'][number] => {
      const bytes = new Uint8Array(raw)
      return {
        path,
        mime: 'application/octet-stream',
        get bytes() {
          accessed.push(path)
          return bytes
        },
      }
    }
    const notes = [
      note('Alpha', [makeAttachment('a.png', [1, 2, 3])]),
      note('Beta', [makeAttachment('b.png', [4, 5, 6])]),
    ]

    const units = enexNotesToUnits(notes, 'export.enex')
    // Building the units must not have touched any attachment's bytes yet.
    expect(accessed).toEqual([])

    await units[0]?.load()
    // Only the FIRST note's attachment was materialized so far — the
    // second note's bytes are still untouched (peak memory is O(one note),
    // not O(all notes)).
    expect(accessed).toEqual(['a.png'])

    await units[1]?.load()
    expect(accessed).toEqual(['a.png', 'b.png'])
  })
})

describe('jexNotesToUnits', () => {
  const note = (title: string, attachments: JexNote['attachments'] = []): JexNote => ({
    title,
    markdown: `body of ${title}`,
    createdMs: null,
    updatedMs: null,
    tags: [],
    attachments,
  })

  it('#6032 — keeps the / between a notebook and its note as the namespace', async () => {
    const [unit] = jexNotesToUnits([note('A∕B/TCP∕IP')])
    expect(unit?.name).toBe('A∕B/TCP∕IP.md')
    expect((await unit?.load())?.path).toBe('A∕B/TCP∕IP.md')
  })

  it('produces one unit per note, filename from the title, content from jexNoteToMarkdown', async () => {
    const pic = note('Picture Note')
    const [unit] = jexNotesToUnits([pic])
    expect(unit?.name).toBe('Picture Note.md')
    const content = jexNoteToMarkdown(pic)
    expect(unit?.bytes).toBe(content.length)
    const loaded = await unit?.load()
    expect(loaded?.content).toBe(content)
    expect(loaded?.path).toBe('Picture Note.md')
    expect(loaded?.vaultFiles).toBeNull()
  })

  it('#5160 D10 — imports the notes whose titles hold a `|` first, so links to them find their pages', () => {
    const units = jexNotesToUnits([
      note('Links'),
      note('Article | Medium'),
      note('Other'),
      note('A|B'),
    ])
    expect(units.map((u) => u.name)).toEqual([
      'Article | Medium.md',
      'A|B.md',
      'Links.md',
      'Other.md',
    ])
  })

  it('names the page each note may merge into, and reads each as Markdown', async () => {
    const pic = { path: 'pic.png', bytes: new Uint8Array([1]), mime: 'image/png' }
    const units = jexNotesToUnits([note('Plain'), note('Pic', [pic])])

    expect(units.map((u) => u.merges)).toEqual(['Plain.md', 'Pic.md'])
    expect(await Promise.all(units.map(async (u) => (await u.load()).dialect))).toEqual([
      'Markdown',
      'Markdown',
    ])
  })

  it('ships decoded resource bytes as vaultFiles', async () => {
    const withRes = note('Res', [
      { path: 'pic.png', bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' },
    ])
    const [unit] = jexNotesToUnits([withRes])
    const loaded = await unit?.load()
    expect(loaded?.vaultFiles).toHaveLength(1)
    expect(loaded?.vaultFiles?.[0]?.path).toBe('pic.png')
    expect(loaded?.vaultFiles?.[0]?.bytes).toBe('AQID')
  })

  it('#2899 — converts resource bytes lazily inside load(), not up front for every note', async () => {
    // Same proof as the `.enex` producer above: the pre-#2899 code read
    // every note's `a.bytes` inside the `jexNotesToUnits` `.map()` callback
    // (unit-build time), so `accessed` would already be non-empty right
    // after `jexNotesToUnits(...)` against that code.
    const accessed: string[] = []
    const makeResource = (path: string, raw: number[]): JexNote['attachments'][number] => {
      const bytes = new Uint8Array(raw)
      return {
        path,
        mime: 'application/octet-stream',
        get bytes() {
          accessed.push(path)
          return bytes
        },
      }
    }
    const notes = [
      note('Alpha', [makeResource('a.png', [1, 2, 3])]),
      note('Beta', [makeResource('b.png', [4, 5, 6])]),
    ]

    const units = jexNotesToUnits(notes)
    expect(accessed).toEqual([])

    await units[0]?.load()
    expect(accessed).toEqual(['a.png'])

    await units[1]?.load()
    expect(accessed).toEqual(['a.png', 'b.png'])
  })
})

describe('a heading that repeats the file name', () => {
  const heading = async (path: string, text: string, extra: File[] = [], inPlace?: boolean) => {
    const files = [
      folderFile([text], path.slice(path.lastIndexOf('/') + 1), `Vault/${path}`),
      ...extra,
    ]
    const units = mdFilesToUnits(
      files,
      indexVaultFiles(files),
      false,
      inPlace === undefined ? undefined : { inPlace },
    )
    return (await units[0]?.load())?.content
  }

  it('is written as the whole title in a subfolder, which the import leaves out', async () => {
    expect(await heading('Ideas/Ideas.md', '# Ideas\n\nbody')).toBe('# Ideas/Ideas\n\nbody')
    expect(await heading('a/b/Note.md', '---\nx: 1\n---\n\n# Note \r\nbody')).toBe(
      '---\nx: 1\n---\n\n# a/b/Note\r\nbody',
    )
    expect(await heading('a/b/Note.md', '---\nx: 1\ny: 2\n---\n\n\n# Note')).toBe(
      '---\nx: 1\ny: 2\n---\n\n\n# a/b/Note',
    )
  })

  it.each(['markdown', 'mdx', 'txt'])('goes from a `.%s` note too', async (extension) => {
    expect(await heading(`Ideas/Ideas.${extension}`, '# Ideas\n\nbody')).toBe(
      '# Ideas/Ideas\n\nbody',
    )
  })

  it('stays as written under a blank line, where the import does not look for it', async () => {
    expect(await heading('Ideas/Ideas.md', '\n# Ideas\n\nbody')).toBe('\n# Ideas\n\nbody')
    expect(await heading('Ideas/Ideas.md', '  # Ideas\n\nbody')).toBe('  # Ideas\n\nbody')
  })

  it('stays beside another name, further down, in our own export and in a folder kept in place', async () => {
    expect(await heading('Ideas/Ideas.md', '# Other\n\nbody')).toBe('# Other\n\nbody')
    expect(await heading('Ideas/Ideas.md', 'body\n\n# Ideas')).toBe('body\n\n# Ideas')
    const spaceFile = folderFile(['{}'], 'space.json', 'Vault/.agaric/space.json')
    expect(await heading('Ideas/Ideas.md', '# Ideas', [spaceFile])).toBe('# Ideas')
    expect(await heading('Ideas/Ideas.md', '# Ideas', [], true)).toBe('# Ideas')
  })
})

it('ships the pages a Logseq property names, one the graph has and one it only names', async () => {
  const files = [
    folderFile([''], 'config.edn', 'Graph/logseq/config.edn', ''),
    folderFile(['- task\n  owner:: [[marta vidal]], [[Rui]]'], 'Work.md', 'Graph/pages/Work.md'),
    folderFile(['- x'], 'Marta Vidal.md', 'Graph/pages/Marta Vidal.md'),
  ]
  const note = await mdFilesToUnits(files, indexVaultFiles(files), false)[0]?.load()

  expect(note?.typedKeys).toEqual([{ key: 'owner', type: 'ref' }])
  expect(note?.vaultNotes).toEqual(['Marta Vidal.md', 'Rui.md'])
})
