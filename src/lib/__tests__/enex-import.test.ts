/**
 * Tests for the frontend-only Evernote `.enex` importer.
 *
 * Covers: title/tags/date extraction, ENML→Markdown conversion (headings,
 * lists, bold, links, `<pre>`), `<en-todo>` → task markers, tags → front
 * matter `tags:`, malformed XML throwing, multiple notes, empty-title placeholder,
 * timestamp epoch parsing (incl. null), and `<resource>`/`<en-media>`
 * attachment ingestion: base64 decode + MD5 hash-match + `en-media` →
 * `![](path)` rewrite, dangling-hash graceful fallback, and orphan resources.
 *
 * Advanced ENML fidelity: `<en-todo>` at the start of an `<li>`
 * → native checkbox item, nested `<table>` flattened inline without corrupting
 * the outer table, and `<en-crypt>` → a `> [!warning]` callout placeholder that
 * never leaks the ciphertext.
 *
 * Resource path derivation: extension inferred from an unknown mime,
 * a file-name without one, file-name collisions across distinct resources, the
 * missing-`<data>` / missing-`<mime>` fallbacks, one attachment per resource
 * however many `<en-media>` reference it, and the empty/malformed-`<content>`
 * degradations.
 *
 * What a real export looks like: every element pretty-printed, so each
 * text run carries the indentation; base64 wrapped across lines; the mime
 * table's extension per type; file-names that are Windows paths, traversals or
 * carry control characters; a resource embedded twice; and an MD5 payload on a
 * block boundary. Bodies are asserted WHOLE wherever a mutant could corrupt
 * the prose around what the importer rewrites (the embed splice, the task
 * markers, the en-crypt callouts, the frontmatter).
 *
 * What reached the backend wrong: ENML an XML parse rejects (named
 * entities, malformed markup) read as HTML; a file-name with a space or `)`
 * renamed so the backend's image grammar matches it; header-less and empty
 * tables; tags written as a tags-only block instead of the page's tags;
 * notes from two files sharing a title; and the web clip's source URL.
 */

import { describe, expect, it, vi } from 'vitest'

import { parse } from '@/editor/markdown-serializer'
import { formatDate } from '@/lib/date-utils'
import {
  countEvernoteNoteLinks,
  type EnexNote,
  enexNoteToMarkdown,
  enexPageName,
  localDate,
  parseEnex,
  sanitizeNoteTitleToFilename,
  UNTITLED_PLACEHOLDER,
} from '@/lib/enex-import'
import { scanAttachmentRefs } from '@/lib/import-attachments'
import { enexNotesToUnits } from '@/lib/vault-import'

/** Index into a parsed-note array with a runtime guard (no non-null assertions). */
function at(notes: EnexNote[], index = 0): EnexNote {
  const note = notes[index]
  if (note === undefined) throw new Error(`expected a note at index ${index}, got ${notes.length}`)
  return note
}

/** Wrap an ENML body in a CDATA `<content>` payload. */
function content(enml: string): string {
  const doctype = '<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">'
  return `<![CDATA[<?xml version="1.0" encoding="UTF-8"?>${doctype}<en-note>${enml}</en-note>]]>`
}

/** Build a full ENEX document from raw `<note>` XML fragments. */
function enex(...notes: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><en-export>${notes.join('')}</en-export>`
}

describe('parseEnex', () => {
  it('extracts title, tags, and timestamps', () => {
    const xml = enex(
      `<note>
        <title>My Note</title>
        <content>${content('<p>Body</p>')}</content>
        <created>20210102T030405Z</created>
        <updated>20220304T050607Z</updated>
        <tag>work</tag>
        <tag>Multi Word</tag>
      </note>`,
    )

    const notes = parseEnex(xml, 'Notes.enex')
    expect(notes).toHaveLength(1)
    const note = at(notes)
    expect(note.title).toBe('My Note')
    expect(note.tags).toEqual(['work', 'Multi Word'])
    expect(note.createdMs).toBe(Date.UTC(2021, 0, 2, 3, 4, 5))
    expect(note.updatedMs).toBe(Date.UTC(2022, 2, 4, 5, 6, 7))
  })

  it('reads the source URL of a web clip, and null when there is none', () => {
    const xml = enex(
      `<note><title>Clip</title><content>${content('<p>a</p>')}</content>
        <note-attributes>
          <source-url>
            https://example.com/a?b=1&amp;c=2
          </source-url>
        </note-attributes>
      </note>`,
      `<note><title>Plain</title><content>${content('<p>b</p>')}</content>
        <note-attributes><author>me</author><source-url>  </source-url></note-attributes>
      </note>`,
    )

    expect(parseEnex(xml, 'Notes.enex').map((n) => n.sourceUrl)).toEqual([
      'https://example.com/a?b=1&c=2',
      null,
    ])
  })

  it('converts common ENML (headings, lists, bold, links, pre) to markdown', () => {
    const enml =
      '<h1>Heading</h1>' +
      '<p>Some <b>bold</b> and a <a href="https://example.com">link</a>.</p>' +
      '<ul><li>one</li><li>two</li></ul>' +
      '<pre><code>const x = 1;</code></pre>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.markdown).toContain('# Heading')
    expect(note.markdown).toContain('**bold**')
    expect(note.markdown).toContain('[link](https://example.com)')
    expect(note.markdown).toContain('one')
    expect(note.markdown).toContain('two')
    // Fenced code block from <pre>.
    expect(note.markdown).toContain('```')
    expect(note.markdown).toContain('const x = 1;')
  })

  it('yields one EnexNote per <note>', () => {
    const xml = enex(
      `<note><title>First</title><content>${content('<p>a</p>')}</content></note>`,
      `<note><title>Second</title><content>${content('<p>b</p>')}</content></note>`,
      `<note><title>Third</title><content>${content('<p>c</p>')}</content></note>`,
    )

    const notes = parseEnex(xml, 'Notes.enex')
    expect(notes.map((n) => n.title)).toEqual(['First', 'Second', 'Third'])
  })

  it('falls back to a placeholder title when <title> is empty or missing', () => {
    const xml = enex(
      `<note><title></title><content>${content('<p>a</p>')}</content></note>`,
      `<note><content>${content('<p>b</p>')}</content></note>`,
    )

    const notes = parseEnex(xml, 'Notes.enex')
    // The literal, not the constant: the placeholder becomes the imported page
    // NAME, so an empty one would leave the note unnamed.
    expect(at(notes, 0).title).toBe('Untitled')
    expect(at(notes, 1).title).toBe(UNTITLED_PLACEHOLDER)
  })

  it('returns null timestamps when <created>/<updated> are absent or malformed', () => {
    const xml = enex(
      `<note><title>T</title><content>${content('<p>a</p>')}</content>
        <created>not-a-date</created></note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.createdMs).toBeNull()
    expect(note.updatedMs).toBeNull()
  })

  it('rejects a timestamp with anything around it rather than parsing the middle', () => {
    // The stamp must be the WHOLE value: a run of digits embedded in other text
    // is not an Evernote timestamp, and dating a note from it would silently
    // invent a wrong created/updated property.
    const cases = ['x20210102T030405Z', '20210102T030405Zx', '2021-01-02T03:04:05Z']
    const xml = enex(
      ...cases.map(
        (raw) =>
          `<note><title>T</title><content>${content('<p>a</p>')}</content>` +
          `<created>${raw}</created></note>`,
      ),
    )

    expect(parseEnex(xml, 'Notes.enex').map((n) => n.createdMs)).toEqual([null, null, null])
  })

  it('imports a pretty-printed note the same as a compact one', () => {
    // Every real .enex is indented, so each element's text run carries the
    // pretty-printer's newlines. They must not leak into the page name, the
    // tags or the dates — and a tag that is only whitespace is not a tag.
    const xml = enex(
      `<note>
        <title>
          My Note
        </title>
        <content>${content('<p>Body</p>')}</content>
        <created>
          20210102T030405Z
        </created>
        <tag>
          work
        </tag>
        <tag>   </tag>
      </note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.title).toBe('My Note')
    expect(note.tags).toEqual(['work'])
    expect(note.createdMs).toBe(Date.UTC(2021, 0, 2, 3, 4, 5))
  })

  it('throws a clear error on malformed XML', () => {
    expect(() =>
      parseEnex('<en-export><note><title>oops</note></en-export>', 'Notes.enex'),
    ).toThrow(/ENEX/i)
  })

  it('handles an empty export with no notes', () => {
    expect(parseEnex(enex(), 'Notes.enex')).toEqual([])
  })
})

describe('parseEnex — <resource>/<en-media> attachments (#2513)', () => {
  // The five ASCII bytes "hello" (base64 `aGVsbG8=`) with the well-known
  // MD5 digest below. Evernote's `en-media hash` is the lowercase MD5 hex of
  // the resource's RAW decoded bytes, so this is what an `en-media` must carry
  // to reference the resource. Verifying the match end-to-end also proves the
  // module's MD5 implementation is correct.
  const HELLO_B64 = 'aGVsbG8='
  const HELLO_MD5 = '5d41402abc4b2a76b9719d911017c592'
  const HELLO_BYTES = [104, 101, 108, 108, 111]

  /** A `<resource>` block: base64 data + mime + optional file-name. */
  const resource = (b64: string, mime: string, fileName?: string): string => {
    const attrs =
      fileName === undefined
        ? ''
        : `<resource-attributes><file-name>${fileName}</file-name></resource-attributes>`
    return `<resource><data encoding="base64">${b64}</data><mime>${mime}</mime>${attrs}</resource>`
  }

  it('decodes a resource, MD5-matches en-media, and rewrites to a markdown embed', () => {
    const enml = `<div>See <en-media hash="${HELLO_MD5}" type="image/png"/> here</div>`
    const xml = enex(
      `<note><title>T</title><content>${content(enml)}</content>` +
        `${resource(HELLO_B64, 'image/png', 'pic.png')}</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    // The en-media reference became a standard markdown image whose path is the
    // resource file-name; the raw en-media markup and hash are gone.
    expect(note.markdown).toContain('![](pic.png)')
    expect(note.markdown).not.toContain('en-media')
    expect(note.markdown).not.toContain(HELLO_MD5)

    // The decoded attachment is surfaced for the caller to ship as a VaultFile.
    expect(note.attachments).toHaveLength(1)
    const [att] = note.attachments
    if (att === undefined) throw new Error('expected an attachment')
    expect(att.path).toBe('pic.png')
    expect(att.mime).toBe('image/png')
    expect(Array.from(att.bytes)).toEqual(HELLO_BYTES)
  })

  it('splices the embed into the body text without disturbing the rest of it', () => {
    // The embed is spliced in AFTER Turndown runs, keyed by an index written
    // between two sentinel characters. Here the note's own digits run straight
    // into that index on both sides, so assert the WHOLE body: a splice that
    // keys off anything looser eats the user's numbers.
    const enml = `<div>Step 2 of 3<en-media hash="${HELLO_MD5}" type="image/png"/>4 done</div>`
    const xml = enex(
      `<note><title>T</title><content>${content(enml)}</content>` +
        `${resource(HELLO_B64, 'image/png', 'pic.png')}</note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('Step 2 of 3![](pic.png)4 done')
  })

  it('decodes a resource whose base64 is wrapped across lines', () => {
    // Evernote wraps a resource's base64 payload at a fixed width, so the
    // `<data>` text run is full of newlines and indentation. They are not part
    // of the payload: strip them, or every attachment in a real export fails
    // to decode and silently disappears.
    const wrapped = `\n        ${HELLO_B64.slice(0, 4)}\n        ${HELLO_B64.slice(4)}\n      `
    const enml = `<div><en-media hash="${HELLO_MD5}" type="image/png"/></div>`
    const xml = enex(
      `<note><title>T</title><content>${content(enml)}</content>` +
        `${resource(wrapped, 'image/png', 'wrapped.png')}</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual(['wrapped.png'])
    expect(Array.from(note.attachments[0]?.bytes ?? [])).toEqual(HELLO_BYTES)
  })

  it('matches a resource whose length lands on an MD5 block boundary', () => {
    // MD5 pads to 56 bytes mod 64; a 56-byte resource is the case where the
    // length field no longer fits and a SECOND block must be emitted. Get the
    // padding wrong and the digest is wrong, which shows up not as an error
    // but as an attachment that silently matches nothing. The hash below comes
    // from an independent MD5 implementation, not from this module.
    const b64 = 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE='
    const md5 = 'a2f3e2024931bd470555002aa5ccc010'
    const enml = `<div><en-media hash="${md5}" type="application/pdf"/></div>`
    const xml = enex(
      `<note><title>T</title><content>${content(enml)}</content>` +
        `${resource(b64, 'application/pdf', 'block.pdf')}</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual(['block.pdf'])
    expect(note.attachments[0]?.bytes).toHaveLength(56)
  })

  it('drops an <en-media> that carries no hash at all', () => {
    // Inline media Evernote never resolved: there is nothing to match, so the
    // reference goes away and the surrounding prose closes over it.
    const enml = '<div>Before <en-media type="image/png"/> after</div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments).toHaveLength(0)
    expect(note.markdown).toBe('Before after')
  })

  it('matches a case-insensitive, whitespace-padded en-media hash and infers a name from the mime', () => {
    // No file-name on the resource ⇒ path falls back to `<md5>.<ext>`. An
    // UPPERCASE hash still matches (both sides are lowercased), and so does one
    // an indented .enex has padded — XML attribute-value normalization turns
    // the pretty-printer's newlines into spaces inside the attribute.
    const enml = `<div><en-media hash=" ${HELLO_MD5.toUpperCase()} " type="image/png"/></div>`
    const xml = enex(
      `<note><title>T</title><content>${content(enml)}</content>` +
        `${resource(HELLO_B64, 'image/png')}</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    const expectedPath = `${HELLO_MD5}.png`
    expect(note.attachments).toHaveLength(1)
    expect(note.attachments[0]?.path).toBe(expectedPath)
    expect(note.markdown).toContain(`![](${expectedPath})`)
  })

  it('gracefully drops an en-media whose hash matches no resource (no crash)', () => {
    // A dangling reference: the note has NO resource for this hash.
    const enml = `<div>Before <en-media hash="deadbeefdeadbeefdeadbeefdeadbeef" type="image/png"/> after</div>`
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const note = at(parseEnex(xml, 'Notes.enex'))
    // No attachment, no leaked markup, and the surrounding text closes over
    // the dropped reference.
    expect(note.attachments).toHaveLength(0)
    expect(note.markdown).toBe('Before after')
  })

  it('leaves a code block a code block when a dangling en-media opens it', () => {
    // The `<code>` is the code block's only child once the reference is gone;
    // with a sibling left beside it, it is inline code.
    const enml =
      '<pre><en-media hash="deadbeefdeadbeefdeadbeefdeadbeef" type="image/png"/>' +
      '<code>x = 1</code></pre>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('```\nx = 1\n```')
  })

  it('does not orphan-crash on a resource that no en-media references', () => {
    // The resource decodes fine but nothing in the body references it, so it
    // is simply never shipped (mirrors the folder import's unreferenced-asset
    // behaviour) — and the body still converts normally.
    const xml = enex(
      `<note><title>T</title><content>${content('<p>just text</p>')}</content>` +
        `${resource(HELLO_B64, 'image/png', 'unused.png')}</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments).toHaveLength(0)
    expect(note.markdown).toContain('just text')
  })

  it('skips a resource with malformed base64 without failing the note', () => {
    // `@@@` is not valid base64; the resource is skipped, so the en-media that
    // would have matched it simply drops — the note still parses.
    const enml = `<div><en-media hash="${HELLO_MD5}" type="image/png"/>tail</div>`
    const xml = enex(
      `<note><title>T</title><content>${content(enml)}</content>` +
        `${resource('@@@not-base64@@@', 'image/png', 'bad.png')}</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments).toHaveLength(0)
    expect(note.markdown).toContain('tail')
  })
})

describe('parseEnex — resource paths, mime fallbacks and en-media dedupe (#2513)', () => {
  /**
   * One-byte payloads, so each resource has distinct bytes (resources are
   * deduped by MD5) and a hash an `<en-media>` can reference. Base64 and MD5
   * are the real values for the single ASCII byte named by the key.
   */
  const BYTE = {
    a: { b64: 'YQ==', md5: '0cc175b9c0f1b6a831c399e269772661' },
    b: { b64: 'Yg==', md5: '92eb5ffee6ae2fec3ad71c777531578f' },
    c: { b64: 'Yw==', md5: '4a8a08f09d37b73795649038408b5f33' },
    d: { b64: 'ZA==', md5: '8277e0910d750195b448797616e091ad' },
    e: { b64: 'ZQ==', md5: 'e1671797c52e15f763380b45e841ec32' },
    f: { b64: 'Zg==', md5: '8fa14cdd754f91cc6554c9e71929cce7' },
    g: { b64: 'Zw==', md5: 'b2f5ff47436671b6e533d8dc3614845d' },
    h: { b64: 'aA==', md5: '2510c39011c5be704182423e3a695e91' },
    i: { b64: 'aQ==', md5: '865c0c0b4ab0e063e5caa3387c1a8741' },
    j: { b64: 'ag==', md5: '363b122c528f54df4a0446b6bab05515' },
    k: { b64: 'aw==', md5: '8ce4b16b22b58894aa86c421e8759df3' },
    l: { b64: 'bA==', md5: '2db95e8e1a9267b7a1188556b2013b33' },
    m: { b64: 'bQ==', md5: '6f8f57715090da2632453988d9a1501b' },
    n: { b64: 'bg==', md5: '7b8b965ad4bca0e41ab51de7b31363a1' },
  } as const

  /** A `<resource>` block with every child optional (missing `<data>`/`<mime>`). */
  function res(parts: { b64?: string; mime?: string; fileName?: string }): string {
    const data = parts.b64 === undefined ? '' : `<data encoding="base64">${parts.b64}</data>`
    const mime = parts.mime === undefined ? '' : `<mime>${parts.mime}</mime>`
    const name =
      parts.fileName === undefined
        ? ''
        : `<resource-attributes><file-name>${parts.fileName}</file-name></resource-attributes>`
    return `<resource>${data}${mime}${name}</resource>`
  }

  /** One `<en-media>` reference, in its own block. */
  const ref = (md5: string): string => `<div><en-media hash="${md5}" type="x/y"/></div>`

  /** A single-note ENEX: body `enml` plus the given `<resource>` blocks. */
  function noteWith(enml: string, ...resources: string[]): string {
    return enex(
      `<note><title>T</title><content>${content(enml)}</content>${resources.join('')}</note>`,
    )
  }

  it('gives each supported mime the extension its viewer expects', () => {
    // A nameless resource is written to the vault as `<md5>.<ext>`, and that
    // extension is all the OS has to open the file with. The subtype is NOT a
    // good enough guess for the common types — `audio/mpeg` is `.mp3`, not
    // `.mpeg`; `image/jpeg` is `.jpg`; `text/plain` is `.txt` — so the mapping
    // is pinned here type by type.
    const cases = [
      { byte: BYTE.a, mime: 'image/png', ext: 'png' },
      { byte: BYTE.b, mime: 'image/jpeg', ext: 'jpg' },
      { byte: BYTE.c, mime: 'image/jpg', ext: 'jpg' },
      { byte: BYTE.d, mime: 'image/gif', ext: 'gif' },
      { byte: BYTE.e, mime: 'image/webp', ext: 'webp' },
      { byte: BYTE.f, mime: 'image/svg+xml', ext: 'svg' },
      { byte: BYTE.g, mime: 'image/bmp', ext: 'bmp' },
      { byte: BYTE.h, mime: 'image/tiff', ext: 'tiff' },
      { byte: BYTE.i, mime: 'application/pdf', ext: 'pdf' },
      { byte: BYTE.j, mime: 'audio/mpeg', ext: 'mp3' },
      { byte: BYTE.k, mime: 'audio/mp4', ext: 'm4a' },
      { byte: BYTE.l, mime: 'audio/wav', ext: 'wav' },
      { byte: BYTE.m, mime: 'video/mp4', ext: 'mp4' },
      { byte: BYTE.n, mime: 'text/plain', ext: 'txt' },
    ]
    const xml = noteWith(
      cases.map((c) => ref(c.byte.md5)).join(''),
      ...cases.map((c) => res({ b64: c.byte.b64, mime: c.mime })),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual(cases.map((c) => `${c.byte.md5}.${c.ext}`))
  })

  it('derives an extension from an unknown mime, falling back to .bin', () => {
    // None of these mimes is in the known-mime table, so the extension comes
    // from the SUBTYPE: non-alphanumerics stripped, lowercased, and accepted
    // only when it is 1..5 characters — otherwise `bin`.
    //   image/HEIC  → `heic`  (uppercase subtype is lowercased)
    //   image/x-icon→ `xicon` (the `-` is stripped; 5 chars is the max accepted)
    //   application/vnd.oasis…→ `bin` (subtype too long once stripped)
    //   webm        → `webm` (no `/` at all ⇒ the whole mime is the subtype)
    //   notamime    → `bin`  (likewise, but too long)
    //   image/      → `bin`  (an empty subtype)
    const cases = [
      { byte: BYTE.a, mime: 'image/HEIC', ext: 'heic' },
      { byte: BYTE.b, mime: 'image/x-icon', ext: 'xicon' },
      { byte: BYTE.c, mime: 'application/vnd.oasis.opendocument.text', ext: 'bin' },
      { byte: BYTE.d, mime: 'notamime', ext: 'bin' },
      { byte: BYTE.g, mime: 'webm', ext: 'webm' },
      { byte: BYTE.h, mime: 'image/', ext: 'bin' },
    ]
    const xml = noteWith(
      cases.map((c) => ref(c.byte.md5)).join(''),
      ...cases.map((c) => res({ b64: c.byte.b64, mime: c.mime })),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual(cases.map((c) => `${c.byte.md5}.${c.ext}`))
    // The mime is passed through verbatim for the caller to ship.
    expect(note.attachments.map((a) => a.mime)).toEqual(cases.map((c) => c.mime))
  })

  it('appends a mime-derived extension to a file-name that has none', () => {
    // `photo` has no extension ⇒ one is appended from the mime, and so has
    // `scan.v2.`, whose last dot ends it; `already.png` already ends in an
    // extension ⇒ it is left exactly as authored.
    const xml = noteWith(
      ref(BYTE.e.md5) + ref(BYTE.f.md5) + ref(BYTE.g.md5),
      res({ b64: BYTE.e.b64, mime: 'image/png', fileName: 'photo' }),
      res({ b64: BYTE.f.b64, mime: 'image/png', fileName: 'already.png' }),
      res({ b64: BYTE.g.b64, mime: 'image/png', fileName: 'scan.v2.' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual([
      'photo.png',
      'already.png',
      'scan.v2..png',
    ])
    expect(note.markdown).toContain('![](photo.png)')
    expect(note.markdown).toContain('![](already.png)')
  })

  it('reduces a resource file-name to a clean basename', () => {
    // The file-name is authored by the export, and it becomes a path in the
    // user's vault: a Windows path, a traversal prefix, the pretty-printer's
    // indentation and any control character in it must not survive into that
    // path — only the basename does, its space renamed (see the next test).
    const xml = noteWith(
      ref(BYTE.a.md5) + ref(BYTE.b.md5) + ref(BYTE.c.md5),
      res({ b64: BYTE.a.b64, mime: 'image/png', fileName: 'C:\\Users\\me\\my report\t.png' }),
      res({ b64: BYTE.b.b64, mime: 'image/png', fileName: '../../../etc/passwd.png' }),
      res({ b64: BYTE.c.b64, mime: 'image/png', fileName: '\n      spaced.png\n    ' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual([
      'my_report.png',
      'passwd.png',
      'spaced.png',
    ])
  })

  it('renames a file-name with a space or parenthesis so the backend ingests it', () => {
    // The backend's image grammar ends a bare ref at whitespace or an
    // unbalanced `)`, so an embed of `Screenshot 2024.png` is never matched and
    // its bytes are dropped. The rename happens before the collision check: a
    // resource already called `Screenshot_2024.png` must not share the renamed
    // one's path, or both embeds would show the first file's bytes.
    const xml = noteWith(
      ref(BYTE.a.md5) + ref(BYTE.b.md5) + ref(BYTE.c.md5),
      res({ b64: BYTE.a.b64, mime: 'image/png', fileName: 'Screenshot 2024.png' }),
      res({ b64: BYTE.b.b64, mime: 'image/png', fileName: 'chart (final).png' }),
      res({ b64: BYTE.c.b64, mime: 'image/png', fileName: 'Screenshot_2024.png' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    const paths = [
      'Screenshot_2024.png',
      'chart_final_.png',
      `Screenshot_2024-${BYTE.c.md5.slice(0, 8)}.png`,
    ]
    expect(note.attachments.map((a) => a.path)).toEqual(paths)
    // What the backend's scan (mirrored by `scanAttachmentRefs`) finds to ingest.
    expect(scanAttachmentRefs(note.markdown)).toEqual(paths)
  })

  it('ships one attachment for two resources that hold the same bytes', () => {
    // Evernote embeds the same image twice as two <resource> blocks with
    // different names. They have one MD5, so they are one vault file — the
    // first name wins and the second block adds nothing.
    const xml = noteWith(
      ref(BYTE.d.md5),
      res({ b64: BYTE.d.b64, mime: 'image/png', fileName: 'first.png' }),
      res({ b64: BYTE.d.b64, mime: 'image/png', fileName: 'second.png' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual(['first.png'])
    expect(note.markdown).toBe('![](first.png)')
  })

  it('disambiguates two distinct resources that share one file-name', () => {
    // Both resources are called `a.png` but hold different bytes: the first
    // keeps the name, the second gets a short-hash suffix on the STEM (before
    // the extension) so both survive as distinct vault files. The one-character
    // stem puts the dot at index 1, so a suffix spliced at the wrong offset —
    // or computed from the wrong end of the name — moves the extension.
    const xml = noteWith(
      ref(BYTE.g.md5) + ref(BYTE.h.md5),
      res({ b64: BYTE.g.b64, mime: 'image/png', fileName: 'a.png' }),
      res({ b64: BYTE.h.b64, mime: 'image/png', fileName: 'a.png' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual([
      'a.png',
      `a-${BYTE.h.md5.slice(0, 8)}.png`,
    ])
  })

  it('skips a resource with no <data> before it can claim a file-name', () => {
    // The data-less resource comes FIRST and shares the file-name of the real
    // one. It must be skipped outright — if it were indexed, it would take
    // `x.png` and push the real attachment onto a disambiguated path.
    const xml = noteWith(
      ref(BYTE.a.md5),
      res({ mime: 'image/png', fileName: 'x.png' }),
      res({ b64: BYTE.a.b64, mime: 'image/png', fileName: 'x.png' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments).toHaveLength(1)
    expect(note.attachments[0]?.path).toBe('x.png')
  })

  it('defaults a resource with no <mime> to application/octet-stream', () => {
    const xml = noteWith(ref(BYTE.b.md5), res({ b64: BYTE.b.b64 }))

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments).toHaveLength(1)
    expect(note.attachments[0]?.mime).toBe('application/octet-stream')
    // `octetstream` is longer than the 5-char subtype cap ⇒ the `.bin` fallback.
    expect(note.attachments[0]?.path).toBe(`${BYTE.b.md5}.bin`)
  })

  it('trims a pretty-printed <mime> before shipping it', () => {
    // A pretty-printed .enex indents its elements, so `<mime>`'s text run
    // carries newlines. The caller ships this value as the attachment's
    // content type, so it must be the trimmed mime, not the raw run.
    const xml = noteWith(ref(BYTE.f.md5), res({ b64: BYTE.f.b64, mime: '\n      image/png\n    ' }))

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments[0]?.mime).toBe('image/png')
  })

  it('ships one attachment for a resource referenced twice, embedding it twice', () => {
    const xml = noteWith(
      ref(BYTE.c.md5) + ref(BYTE.c.md5),
      res({ b64: BYTE.c.b64, mime: 'image/png', fileName: 'twice.png' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    // Shipped once (the caller writes one vault file)…
    expect(note.attachments.map((a) => a.path)).toEqual(['twice.png'])
    // …but both references become embeds.
    expect(note.markdown.split('![](twice.png)')).toHaveLength(3)
  })

  it('ships both attachments when two distinct resources are referenced', () => {
    const xml = noteWith(
      ref(BYTE.d.md5) + ref(BYTE.e.md5),
      res({ b64: BYTE.d.b64, mime: 'image/png', fileName: 'one.png' }),
      res({ b64: BYTE.e.b64, mime: 'image/png', fileName: 'two.png' }),
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.attachments.map((a) => a.path)).toEqual(['one.png', 'two.png'])
  })
})

describe('parseEnex — notes whose <content> yields no body', () => {
  it('imports a note with an empty or missing <content> as an empty body', () => {
    const xml = enex(
      `<note><title>Empty</title><content></content></note>`,
      `<note><title>Missing</title></note>`,
    )

    const notes = parseEnex(xml, 'Notes.enex')
    expect(notes.map((n) => n.title)).toEqual(['Empty', 'Missing'])
    expect(notes.map((n) => n.markdown)).toEqual(['', ''])
  })

  it('converts a <content> whose root element is not <en-note>', () => {
    // ENML is supposed to be wrapped in <en-note>, but an export that wraps it
    // in anything else still has a body — take the document element rather
    // than dropping the note's content on the floor.
    const xml = enex(
      `<note><title>T</title><content><![CDATA[<div><p>rootless body</p></div>]]></content></note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('rootless body')
  })

  it('imports a note whose ENML is malformed with its text', () => {
    // The `<content>` payload is not well-formed XML (`<p>` never closes). The
    // note is read as HTML instead, so its body survives with the note itself
    // rather than importing silently empty or failing the whole file.
    const xml = enex(
      `<note><title>Broken</title>` +
        `<content><![CDATA[<en-note><p>unclosed</en-note>]]></content>` +
        `<tag>work</tag></note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.title).toBe('Broken')
    expect(note.tags).toEqual(['work'])
    expect(note.markdown).toBe('unclosed')
  })

  it('imports a malformed note with no <en-note> root with its text', () => {
    const xml = enex(
      `<note><title>T</title><content><![CDATA[<div><p>unclosed</div>]]></content></note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('unclosed')
  })
})

describe('parseEnex — ENML an XML parse rejects', () => {
  // ENML's DTD imports the XHTML entity sets, so `&nbsp;` and `&eacute;` are
  // legal, and nearly every real note carries an `&nbsp;`. An XML parse never
  // loads that DTD, so it rejects them.
  const HELLO_B64 = 'aGVsbG8='
  const HELLO_MD5 = '5d41402abc4b2a76b9719d911017c592'

  it('keeps the body of a note whose ENML uses named HTML entities', () => {
    const enml = '<div>caf&eacute;&nbsp;au lait &copy; Evernote</div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('caf\u00E9\u00A0au lait \u00A9 Evernote')
  })

  it('keeps the text after a self-closing checkbox or embed in a note read as HTML', () => {
    // Under the HTML parse a self-closing `<en-todo/>` or `<en-media/>` opens
    // an element that swallows the rest of its parent: the label of the
    // checkbox and the prose after the embed are its children.
    const enml =
      '<div>x&nbsp;y</div>' +
      '<div><en-todo checked="true"/>done</div>' +
      `<div>See <en-media hash="${HELLO_MD5}" type="image/png"/> here</div>` +
      '<div>Gone <en-media hash="deadbeefdeadbeefdeadbeefdeadbeef" type="image/png"/>but kept</div>'
    const xml = enex(
      `<note><title>T</title><content>${content(enml)}</content>` +
        `<resource><data encoding="base64">${HELLO_B64}</data><mime>image/png</mime>` +
        `<resource-attributes><file-name>pic.png</file-name></resource-attributes></resource>` +
        `</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.markdown).toBe('x\u00A0y\n\n- [x] done\n\nSee ![](pic.png) here\n\nGone but kept')
    expect(note.attachments.map((a) => a.path)).toEqual(['pic.png'])
  })

  it('keeps a self-closed element empty in a note the XML parse accepts', () => {
    // Read as HTML, the `<b/>` would open a bold run over the rest of its block.
    const enml = '<div><b/>plain</div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('plain')
  })
})

describe('parseEnex — advanced ENML fidelity (#2513)', () => {
  it('renders <en-todo> at the start of an <li> as a native checkbox item', () => {
    // A task list authored as `<li><en-todo/>text</li>` must become a native
    // GFM task item (`- [ ] `/`- [x] `), NOT a bullet wrapping a task
    // (`- - [ ] `) nor a wide-indented `-   [ ]` — Agaric's task parser needs
    // exactly `- [ ]`. The list is preceded by prose, as a real note's is, so
    // the fold has to happen on every line of the body and not only on one
    // that starts it.
    const enml =
      '<p>intro</p>' +
      '<ul>' +
      '<li><en-todo checked="false"/>pending</li>' +
      '<li><en-todo checked="true"/>done</li>' +
      '</ul>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const note = at(parseEnex(xml, 'Notes.enex'))
    // Exactly, so a bullet wrapping a task or an over-indented marker fails
    // here rather than needing its own negative assertion.
    expect(note.markdown).toBe('intro\n\n- [ ] pending\n- [x] done')
  })

  it('still renders standalone <en-todo>s (outside a list) as task lines', () => {
    // The <li> handling must not regress the div-wrapped form, and EVERY
    // checkbox converts — a note has more than one todo in it.
    const enml =
      '<div><en-todo checked="true"/>Done thing</div>' +
      '<div><en-todo checked="true"/>Done twice</div>' +
      '<div><en-todo checked="false"/>Pending thing</div>' +
      '<div><en-todo checked="false"/>Pending twice</div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.markdown).toBe(
      '- [x] Done thing\n\n- [x] Done twice\n\n- [ ] Pending thing\n\n- [ ] Pending twice',
    )
  })

  it('leaves no trailing whitespace after an empty checkbox at the end of a note', () => {
    // An unlabelled checkbox is the last thing in the body, so its marker's
    // trailing space would end the imported document — and land in the block.
    const enml = '<div>text</div><div><en-todo checked="true"/></div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('text\n\n- [x]')
  })

  it('unescapes the entities a CDATA body carries into the markdown', () => {
    // The `<content>` payload is CDATA, so the ENML inside it is re-escaped
    // before the outer XML parse and unescaped after. Losing that round trip
    // eats every `&` and `<` in the user's prose.
    const xml = enex(
      `<note><title>T</title><content><![CDATA[<en-note><p>Tom &amp; Jerry &lt;3</p></en-note>]]></content></note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('Tom & Jerry <3')
  })

  it('renders a nested <table> as inline text without corrupting the outer table', () => {
    // GFM pipe tables cannot nest; the inner table is flattened to a single
    // safe inline run inside the outer cell (cells by ` / `, rows by ` ; `) so
    // the OUTER table structure stays valid and NO data is dropped. The nested
    // table is pretty-printed as an export's is, one cell spans two lines, one
    // carries a `|`, and one row is empty — each of which would break the
    // OUTER row if it reached it unflattened.
    const enml =
      '<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody>' +
      '<tr><td>a</td><td>' +
      `<table>
        <thead><tr><th>N 1</th><th>N2</th></tr></thead>
        <tbody>
          <tr><td>  x
             y  </td><td>p|q</td></tr>
          <tr><td></td></tr>
          <tr><td>   </td><td>	</td></tr>
          <tr><td></td><td>z</td></tr>
        </tbody>
      </table>` +
      '</td></tr></tbody></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const note = at(parseEnex(xml, 'Notes.enex'))
    const lines = note.markdown.split('\n').filter((l) => l.trim().length > 0)
    // Outer table: header row, separator row, one data row — intact.
    expect(lines[0]).toBe('| H1 | H2 |')
    expect(lines[1]).toBe('| --- | --- |')
    // The two-line cell is one run of single spaces, the `|` became a `/` so it
    // opens no column in the outer row, and neither the EMPTY row nor the
    // WHITESPACE-ONLY one adds a ` ; ` slot — the latter pins both the cell
    // trim and `flattenNestedTable`'s row filter — while a row with one cell
    // of text keeps its empty one.
    expect(lines[2]).toBe('| a | N 1 / N2 ; x y / p/q ; / z |')
    // Exactly the three table lines — the nested table did not leak extra
    // rows/pipes into the document.
    expect(lines).toHaveLength(3)
  })

  it('flattens tables nested three deep from the inside out', () => {
    // The innermost table has to be linearized FIRST: flatten an outer one
    // while it still holds a table and the inner cells collapse into each
    // other with no separator at all.
    const enml =
      '<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>' +
      '<table><tbody><tr><td>m1</td><td>' +
      '<table><tbody><tr><td>i1</td><td>i2</td></tr></tbody></table>' +
      '</td></tr></tbody></table>' +
      '</td></tr></tbody></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const lines = at(parseEnex(xml, 'Notes.enex'))
      .markdown.split('\n')
      .filter((l) => l.trim().length > 0)
    expect(lines).toEqual(['| H |', '| --- |', '| m1 / i1 / i2 |'])
  })

  it('replaces every <en-crypt> block with a callout, not just the first', () => {
    // A note can hold several encrypted blocks; a second one left unconverted
    // would keep a private-use sentinel character in the imported text.
    const enml =
      '<div>a<en-crypt cipher="RC2">FIRSTCIPHER</en-crypt>b<en-crypt cipher="RC2">SECONDCIPHER</en-crypt>c</div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const callout =
      '> [!warning] Encrypted content was omitted during import (Evernote en-crypt block).'
    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      `a\n\n${callout}\n\nb\n\n${callout}\n\nc`,
    )
  })

  it('replaces an <en-crypt> block with a callout and never leaks the ciphertext', () => {
    const cipher = 'U2FsdGVkX1SECRETCIPHERTEXT'
    const enml = `<div>Before<en-crypt cipher="RC2" length="64" hint="a hint">${cipher}</en-crypt>After</div>`
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const note = at(parseEnex(xml, 'Notes.enex'))
    // A clear, non-destructive callout marker stands in for the encrypted block.
    expect(note.markdown).toContain('> [!warning]')
    expect(note.markdown.toLowerCase()).toContain('encrypted content')
    // The ciphertext is NOT leaked and the raw `<en-crypt>` markup / its
    // attributes never survive (the placeholder's descriptive prose may name
    // "en-crypt", so we check for the tag and attribute markup specifically).
    expect(note.markdown).not.toContain(cipher)
    expect(note.markdown).not.toContain('<en-crypt')
    expect(note.markdown).not.toContain('cipher=')
    expect(note.markdown).not.toContain('a hint')
    // Surrounding text is preserved around the placeholder.
    expect(note.markdown).toContain('Before')
    expect(note.markdown).toContain('After')
  })

  it('renders a legacy -en-codeblock div as a fenced block keeping each line verbatim', () => {
    const enml =
      '<div style="box-sizing: border-box; padding: 8px; font-family: Monaco, Menlo, Consolas, ' +
      "'Courier New', monospace; font-size: 12px; -en-codeblock:true;\">" +
      '<div>def f():</div><div>    return 1</div><div><br/></div><div># not a tag</div></div>' +
      '<div>after</div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      '```\ndef f():\n    return 1\n\n# not a tag\n```\n\nafter',
    )
  })

  it('renders an Evernote 10 --en-codeblock div as a fence longer than any it holds', () => {
    // Evernote 10 indents with `&nbsp;`, which forces the HTML parse.
    const enml =
      '<div style="--en-codeblock:true;">' +
      '<div>if x:</div><div>&nbsp;&nbsp;TODO later</div><div>```</div></div>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('````\nif x:\n  TODO later\n```\n````')
  })

  it('renders a table with no header row as a pipe table headed by its first row', () => {
    // Evernote writes no `<th>`, and wraps each cell's text in `<div>`s: the
    // first row is the header, a two-line cell is one line of its row, and a
    // `|` in a cell is escaped rather than opening a column.
    const enml =
      '<table><colgroup><col/><col/></colgroup><tbody>' +
      '<tr><td><div>Name</div></td><td><div>Qty</div></td></tr>' +
      '<tr><td><div>Apple</div><div>green</div></td><td><div><b>3</b> | 4</div></td></tr>' +
      '</tbody></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      '| Name | Qty |\n| --- | --- |\n| Apple green | **3** \\| 4 |',
    )
  })

  it('joins the lines a <br/> splits a cell into with one space', () => {
    // A line break ends its line with the two spaces of a Markdown hard break,
    // and a row of the pipe table is one line.
    const enml = '<table><tbody><tr><td><div>Apple<br/>green</div></td></tr></tbody></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('| Apple green |\n| --- |')
  })

  it('keeps a web clip table’s caption above it and its header row first', () => {
    const enml =
      '<table><caption>Fruit</caption>' +
      '<thead><tr><th>Name</th></tr></thead><tbody><tr><td>Apple</td></tr></tbody></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('Fruit\n| Name |\n| --- |\n| Apple |')
  })

  it('keeps a web clip’s <th> header cell on one line, its pipe escaped', () => {
    const enml =
      '<table><tr><th><div>Name</div><div>a|b</div></th></tr><tr><td>Apple</td></tr></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('| Name a\\|b |\n| --- |\n| Apple |')
  })

  it('keeps a pipe after a backslash in inline code inside its cell', () => {
    // Turndown doubles every backslash in text but leaves `<code>` raw, so a
    // code cell's `\|` reaches the cell rule with an odd backslash run. The
    // parsed code has one backslash more than the source, because the table
    // parser unescapes every `\|` before it reads the code span.
    const enml =
      '<table><tbody><tr><td><code>a\\|b</code></td><td>a|b</td><td>a\\|b</td></tr></tbody></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const header = (text: string, marks?: [{ type: 'code' }]) => ({
      type: 'tableHeader',
      content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(marks && { marks }) }] }],
    })
    expect(parse(at(parseEnex(xml, 'Notes.enex')).markdown)).toEqual({
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [header('a\\\\|b', [{ type: 'code' }]), header('a|b'), header('a\\|b')],
            },
          ],
        },
      ],
    })
  })

  it('drops an empty <table> rather than failing the whole file', () => {
    const xml = enex(
      `<note><title>A</title><content>${content('<div>x</div><table></table><div>y</div>')}</content></note>`,
      `<note><title>B</title><content>${content('<p>b</p>')}</content></note>`,
    )

    expect(parseEnex(xml, 'Notes.enex').map((n) => n.markdown)).toEqual(['x\n\ny', 'b'])
  })

  it('does not crash on malformed nested-fidelity ENML (empty en-crypt, empty nested table)', () => {
    const enml =
      '<div><en-crypt></en-crypt></div>' +
      '<table><thead><tr><th>H</th></tr></thead><tbody>' +
      '<tr><td><table></table></td></tr></tbody></table>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    // Graceful degradation: parses without throwing and still emits the callout.
    expect(() => parseEnex(xml, 'Notes.enex')).not.toThrow()
    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.markdown).toContain('> [!warning]')
  })
})

describe('enexNoteToMarkdown', () => {
  // The composed document is what the markdown importer parses, so it is
  // asserted whole: a frontmatter block that does not close, a tag item outside
  // it, or a missing blank line before the body all change what the importer
  // makes of the note.
  it('emits frontmatter with ISO created/updated, source-url and source, tags, then body', () => {
    const md = enexNoteToMarkdown({
      title: 'T',
      markdown: '# Body\n\ntext',
      tags: ['work', 'Multi Word'],
      createdMs: Date.UTC(2021, 0, 2, 3, 4, 5),
      updatedMs: Date.UTC(2022, 2, 4, 5, 6, 7),
      sourceUrl: 'https://example.com/a?b=1&c=2',
      attachments: [],
    })

    expect(md).toBe(
      '---\n' +
        'created: "2021-01-02T03:04:05.000Z"\n' +
        'updated: "2022-03-04T05:06:07.000Z"\n' +
        'source-url: "https://example.com/a?b=1&c=2"\n' +
        'tags:\n' +
        '  - "work"\n' +
        '  - "Multi Word"\n' +
        'source: evernote\n' +
        '---\n' +
        '\n' +
        '# Body\n\ntext\n',
    )
  })

  it('omits created/updated when null, and the tag line when there are no tags', () => {
    const md = enexNoteToMarkdown({
      title: 'T',
      markdown: 'body',
      tags: [],
      createdMs: null,
      updatedMs: null,
      sourceUrl: null,
      attachments: [],
    })

    expect(md).toBe('---\nsource: evernote\n---\n\nbody\n')
  })

  it('emits frontmatter alone for a note with no tags and no body', () => {
    const md = enexNoteToMarkdown({
      title: 'T',
      markdown: '',
      tags: [],
      createdMs: null,
      updatedMs: null,
      sourceUrl: null,
      attachments: [],
    })

    expect(md).toBe('---\nsource: evernote\n---\n')
  })

  it('writes each tag as one front-matter item, whatever whitespace it carries', () => {
    // Evernote tag names are free text and a pretty-printed <tag> keeps its
    // line breaks. A line break left in a tag ends its YAML item, so the note
    // lands under the wrong tag — or none.
    const md = enexNoteToMarkdown({
      title: 'T',
      markdown: 'body',
      tags: ['work', 'Multi\n        Word', '  padded  '],
      createdMs: null,
      updatedMs: null,
      sourceUrl: null,
      attachments: [],
    })

    expect(md).toBe(
      '---\ntags:\n  - "work"\n  - "Multi Word"\n  - "padded"\nsource: evernote\n---\n\nbody\n',
    )
  })
})

describe('sanitizeNoteTitleToFilename', () => {
  it('collapses whitespace', () => {
    expect(sanitizeNoteTitleToFilename('  A\n\tB  ')).toBe('A B')
  })

  it('#6032 — keeps a slash or backslash as a look-alike, so the title is one page, not a namespace', () => {
    expect(sanitizeNoteTitleToFilename('TCP/IP')).toBe('TCP∕IP')
    expect(sanitizeNoteTitleToFilename('C:\\Temp')).toBe('C:⧵Temp')
  })

  it('falls back to the placeholder for an empty title', () => {
    expect(sanitizeNoteTitleToFilename('   ')).toBe(UNTITLED_PLACEHOLDER)
  })
})

// --- #6032: Evernote tasks, note reminders, rules and strikethrough --------

/** Evernote's placeholder for the task group `id`, as Evernote 10 writes it. */
function taskGroupDiv(id: string): string {
  return (
    `<div style="--en-task-group:true; --en-id:${id};--en-content-hash:bfd4;color:#868686">` +
    '<div style="padding:8px 38px;font-weight:600">Content not supported</div>' +
    '<div style="padding:2px 6px">This block is a placeholder for Tasks, which has been ' +
    'officially released on the newest version of Evernote.</div></div>'
  )
}

/** One `<task>` element; `extra` holds the optional elements after the required ones. */
function task(title: string, status: string, weight: string, group: string, extra = ''): string {
  return `<task>
      <title>${title}</title>
      <created>20220520T221209Z</created>
      <updated>20220520T222015Z</updated>
      <taskStatus>${status}</taskStatus>
      <taskFlag>false</taskFlag>
      <sortWeight>${weight}</sortWeight>
      <noteLevelID>${title}-id</noteLevelID>
      <taskGroupNoteLevelID>${group}</taskGroupNoteLevelID>
      ${extra}
    </task>`
}

describe('parseEnex — Evernote tasks (#6032)', () => {
  it("puts a group's tasks where its placeholder stood, in sortWeight order, as task blocks", () => {
    const enml = `<p>before</p>${taskGroupDiv('g1')}<p>after</p>`
    const xml = enex(
      `<note><title>Things</title><content>${content(enml)}</content>
        ${task(
          'Due',
          'completed',
          'Q',
          'g1',
          // Evernote writes a date-only due date as 23:59:59 in the task's zone.
          '<dueDate>20220528T215959Z</dueDate><dueDateUIOption>date_only</dueDateUIOption>' +
            '<timeZone>Europe/Budapest</timeZone><repeatAfterCompletion>false</repeatAfterCompletion>',
        )}
        ${task('Simple', 'open', 'C', 'g1')}
        ${task('Flagged', 'open', 'W', 'g1').replace('<taskFlag>false', '<taskFlag>true')}
      </note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      'before\n\n' +
        '- [ ] Simple\n- [x] Due\n  due_date:: 2022-05-28\n- [ ] Flagged\n\n' +
        'after',
    )
  })

  it("dates a due date and a reminder on the day they fall on in the task's own zone", () => {
    // 03:59:59 UTC on 29 May is the evening of 28 May in Los Angeles, and
    // 03:00 UTC on 23 May the evening of 22 May.
    const xml = enex(
      `<note><title>Zoned</title><content>${content(taskGroupDiv('g'))}</content>
        ${task(
          'West',
          'open',
          'A',
          'g',
          '<dueDate>20220529T035959Z</dueDate><timeZone>America/Los_Angeles</timeZone>' +
            '<reminder><reminderDate>20220523T030000Z</reminderDate>' +
            '<timeZone>America/Los_Angeles</timeZone></reminder>',
        )}
      </note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      '- [ ] West\n  scheduled_date:: 2022-05-22\n  due_date:: 2022-05-28',
    )
  })

  it('dates a task with no zone, or one it cannot read, on the local day', () => {
    const due = Date.UTC(2022, 4, 29, 3, 59, 59)
    const remind = Date.UTC(2022, 4, 23, 3, 0, 0)
    const xml = enex(
      `<note><title>Local</title><content>${content(taskGroupDiv('g'))}</content>
        ${task('Bare', 'open', 'A', 'g', '<dueDate>20220529T035959Z</dueDate>')}
        ${task(
          'Odd',
          'open',
          'B',
          'g',
          '<dueDate>20220529T035959Z</dueDate><timeZone>Mars/Olympus</timeZone>' +
            '<reminder><reminderDate>20220523T030000Z</reminderDate></reminder>',
        )}
        ${task('Garbled', 'open', 'C', 'g', '<dueDate>soon</dueDate>')}
      </note>`,
    )

    const dueDay = formatDate(new Date(due))
    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      `- [ ] Bare\n  due_date:: ${dueDay}\n` +
        `- [ ] Odd\n  scheduled_date:: ${formatDate(new Date(remind))}\n  due_date:: ${dueDay}\n` +
        '- [ ] Garbled',
    )
  })

  it('puts tasks whose group has no placeholder after the body, and drops a placeholder with none', () => {
    const enml = `<p>body</p>${taskGroupDiv('empty')}<p>end</p>`
    const xml = enex(
      `<note><title>Loose</title><content>${content(enml)}</content>
        ${task('Second', 'open', 'B', 'lost')}
        ${task('Other', 'completed', 'A', 'elsewhere')}
        ${task('First', 'open', 'A', 'lost')}
      </note>`,
      `<note><title>No body</title>${task('Only', 'open', 'A', 'g')}</note>`,
    )

    expect(parseEnex(xml, 'Notes.enex').map((n) => n.markdown)).toEqual([
      'body\n\nend\n\n- [x] Other\n\n- [ ] First\n- [ ] Second',
      '- [ ] Only',
    ])
  })

  it("reads a note's title and dates, not a task's, when the note has none of its own", () => {
    const xml = enex(
      `<note><content>${content('<p>body</p>')}</content>${task('Task title', 'open', 'A', 'g')}</note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.title).toBe(UNTITLED_PLACEHOLDER)
    expect(note.createdMs).toBeNull()
    expect(note.updatedMs).toBeNull()
  })

  it('puts each task group of a note where its own placeholder stood', () => {
    const enml = `${taskGroupDiv('g1')}<p>between</p>${taskGroupDiv('g2')}`
    const xml = enex(
      `<note><title>Two</title><content>${content(enml)}</content>
        ${task('Second', 'open', 'B', 'g2')}
        ${task('First', 'open', 'A', 'g1')}
      </note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('- [ ] First\n\nbetween\n\n- [ ] Second')
  })

  it("dates a reminder with no zone of its own in the task's zone", () => {
    // 03:00 UTC on 23 May is the evening of 22 May in Los Angeles.
    const xml = enex(
      `<note><title>Zoned</title><content>${content(taskGroupDiv('g'))}</content>
        ${task(
          'West',
          'open',
          'A',
          'g',
          '<timeZone>America/Los_Angeles</timeZone>' +
            '<reminder><reminderDate>20220523T030000Z</reminderDate></reminder>',
        )}
      </note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      '- [ ] West\n  scheduled_date:: 2022-05-22',
    )
  })
})

describe('parseEnex — note reminders (#6032)', () => {
  /** A note whose `<note-attributes>` hold `attributes`. */
  function reminderNote(title: string, attributes: string): string {
    return `<note><title>${title}</title><content>${content('<p>body</p>')}</content>
        <note-attributes>
          ${attributes}
        </note-attributes>
      </note>`
  }

  it('opens a note with a reminder with a task block named after the note', () => {
    const at12 = Date.UTC(2024, 4, 1, 12, 0, 0)
    const xml = enex(
      reminderNote(
        'Call',
        '<reminder-order>1</reminder-order><reminder-time>20240501T120000Z</reminder-time>',
      ),
      reminderNote(
        'Called',
        '<reminder-order>2</reminder-order><reminder-time>20240501T120000Z</reminder-time>' +
          '<reminder-done-time>20240502T080000Z</reminder-done-time>',
      ),
      reminderNote('Pinned', '<reminder-order>3</reminder-order>'),
      reminderNote('Plain', '<author>me</author>'),
    )

    const day = formatDate(new Date(at12))
    expect(parseEnex(xml, 'Notes.enex').map((n) => n.markdown)).toEqual([
      `- [ ] Call\n  due_date:: ${day}\n\nbody`,
      `- [x] Called\n  due_date:: ${day}\n\nbody`,
      '- [ ] Pinned\n\nbody',
      'body',
    ])
  })

  it('opens a note with a reminder time or a done time but no order with a task block', () => {
    const xml = enex(
      reminderNote('Timed', '<reminder-time>20240501T120000Z</reminder-time>'),
      reminderNote('Done', '<reminder-done-time>20240502T080000Z</reminder-done-time>'),
    )

    const day = formatDate(new Date(Date.UTC(2024, 4, 1, 12, 0, 0)))
    expect(parseEnex(xml, 'Notes.enex').map((n) => n.markdown)).toEqual([
      `- [ ] Timed\n  due_date:: ${day}\n\nbody`,
      '- [x] Done\n\nbody',
    ])
  })

  it('composes the reminder task as the first block after the front matter and tags', () => {
    const xml = enex(
      `<note><title>Call</title><content>${content('<p>body</p>')}</content><tag>work</tag>
        <note-attributes><reminder-order>1</reminder-order></note-attributes></note>`,
    )

    expect(enexNoteToMarkdown(at(parseEnex(xml, 'Notes.enex')))).toBe(
      '---\ntags:\n  - "work"\nsource: evernote\n---\n\n- [ ] Call\n\nbody\n',
    )
  })
})

describe('parseEnex — rules and strikethrough Agaric reads (#6032)', () => {
  it('writes a horizontal rule as ---, the only break the importer reads, after the front matter', () => {
    const xml = enex(
      `<note><title>T</title><content>${content('<hr/><p>a</p><hr/><p>b</p>')}</content></note>`,
    )

    const note = at(parseEnex(xml, 'Notes.enex'))
    expect(note.markdown).toBe('---\n\na\n\n---\n\nb')
    // The front matter closes before the body's rule opens.
    expect(enexNoteToMarkdown(note)).toBe('---\nsource: evernote\n---\n\n---\n\na\n\n---\n\nb\n')
  })

  it('writes struck text between double tildes, which the editor reads as a strike', () => {
    const enml = '<p><s>one</s> <del>two</del> <strike>three</strike></p>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    const markdown = at(parseEnex(xml, 'Notes.enex')).markdown
    expect(markdown).toBe('~~one~~ ~~two~~ ~~three~~')
    const strike = (text: string) => ({ type: 'text', text, marks: [{ type: 'strike' }] })
    expect(parse(markdown)).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            strike('one'),
            { type: 'text', text: ' ' },
            strike('two'),
            { type: 'text', text: ' ' },
            strike('three'),
          ],
        },
      ],
    })
  })
})

describe('parseEnex — list markers Agaric reads (#6032)', () => {
  it('writes each list item with one space after its marker, nested under its parent item', () => {
    // The import keeps any spacing past a marker's one space as text, so a
    // marker padded to four columns would store each item with leading spaces.
    const enml =
      '<ul><li>one<ol><li>first</li><li>second</li></ol></li><li>two</li></ul>' +
      '<ol start="3"><li>third</li></ol>'
    const xml = enex(`<note><title>T</title><content>${content(enml)}</content></note>`)

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe(
      '- one\n  1. first\n  2. second\n- two\n\n3. third',
    )
  })
})

describe('Evernote notebooks (#6032)', () => {
  const note = (title: string): EnexNote => ({
    title,
    markdown: 'body',
    tags: [],
    createdMs: null,
    updatedMs: null,
    sourceUrl: null,
    attachments: [],
  })

  it('titles each note under its file name, so two files holding "Meeting" import as two pages', async () => {
    const [work] = enexNotesToUnits([note('Meeting')], 'Work.enex')
    const [home] = enexNotesToUnits([note('Meeting')], 'Home.ENEX')

    expect(work?.name).toBe('Work/Meeting.md')
    expect((await work?.load())?.path).toBe('Work/Meeting.md')
    expect(home?.name).toBe('Home/Meeting.md')
  })

  it('keeps a separator in the file name as a look-alike, so the name is one namespace level', () => {
    const [unit] = enexNotesToUnits([note('TCP/IP')], 'Q3\\Q4.enex')

    expect(unit?.name).toBe('Q3⧵Q4/TCP∕IP.md')
  })
})

describe('parseEnex — links between notes (#6032)', () => {
  const link = (text: string, guid = 'abc') =>
    `<a href="evernote:///view/123/s1/${guid}/${guid}/">${text}</a>`
  const file = (...notes: Array<[string, string]>) =>
    enex(
      ...notes.map(
        ([title, enml]) =>
          `<note><title>${title}</title><content>${content(enml)}</content></note>`,
      ),
    )

  it("links a note whose title is the link's text, as page names match, by its page under the file name", () => {
    const xml = file(
      ['Plan', `<p>See ${link('Meeting')} and ${link('meeting')}.</p>`],
      ['Meeting', '<p>m</p>'],
    )

    expect(at(parseEnex(xml, 'Work.enex')).markdown).toBe(
      'See [[Work/Meeting|Meeting]] and [[Work/Meeting|meeting]].',
    )
  })

  it('keeps a link whose text names no note of the file, and counts it', () => {
    const notes = parseEnex(
      file(['Plan', `<p>${link('Elsewhere')}</p>`], ['Meeting', '<p>m</p>']),
      'Work.enex',
    )

    expect(at(notes).markdown).toBe('[Elsewhere](evernote:///view/123/s1/abc/abc/)')
    expect(countEvernoteNoteLinks(notes)).toBe(1)
  })

  it('keeps a link to a note of another file', () => {
    const other = parseEnex(file(['Meeting', '<p>m</p>']), 'Home.enex')
    const notes = parseEnex(file(['Plan', `<p>${link('Meeting')}</p>`]), 'Work.enex')

    expect(other).toHaveLength(1)
    expect(at(notes).markdown).toBe('[Meeting](evernote:///view/123/s1/abc/abc/)')
  })

  it('counts every kept link across notes, and none it linked or a web link', () => {
    const notes = parseEnex(
      file(
        [
          'Plan',
          `<p>${link('A')} ${link('B')} ${link('Meeting')} <a href="https://x.org/">w</a></p>`,
        ],
        ['Meeting', `<p>${link('C')}</p>`],
      ),
      'Work.enex',
    )

    expect(countEvernoteNoteLinks(notes)).toBe(3)
  })

  it('links a note by the first of two titles that match as page names, as the import does', () => {
    const xml = file(['Plan', `<p>${link('plan')}</p>`], ['Plan', '<p>a</p>'], ['PLAN', '<p>b</p>'])

    expect(at(parseEnex(xml, 'Work.enex')).markdown).toBe('[[Work/Plan|plan]]')
  })

  it("keeps a web link whose text is a note's title as a web link", () => {
    const xml = file(
      ['Plan', '<p><a href="https://x.org/">Meeting</a></p>'],
      ['Meeting', '<p>m</p>'],
    )

    expect(at(parseEnex(xml, 'Work.enex')).markdown).toBe('[Meeting](https://x.org/)')
  })

  it('labels a note link with its text without the no-break space Evernote leaves after it', () => {
    const xml = file(['Plan', `<p>${link('Meeting&#160;')}next</p>`], ['Meeting', '<p>m</p>'])

    expect(at(parseEnex(xml, 'Work.enex')).markdown).toBe('[[Work/Meeting|Meeting]]\u00A0next')
  })
})

describe('parseEnex — task groups and dates (#4815)', () => {
  it('puts the tasks with no group where a placeholder with no id stood', () => {
    const placeholder = taskGroupDiv('x').replace(' --en-id:x;', '')
    const xml = enex(
      `<note><title>T</title><content>${content(`<p>before</p>${placeholder}<p>after</p>`)}</content>
        ${task('Loose', 'open', 'A', '')}
      </note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('before\n\n- [ ] Loose\n\nafter')
  })

  it("reads a placeholder's id without the spaces around it", () => {
    const id = 'c2d4-e6f8'
    const placeholder = taskGroupDiv(id).replace(`--en-id:${id};`, `--en-id: ${id} ;`)
    const xml = enex(
      `<note><title>T</title><content>${content(`<p>before</p>${placeholder}<p>after</p>`)}</content>
        ${task('Grouped', 'open', 'A', id)}
      </note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('before\n\n- [ ] Grouped\n\nafter')
  })

  it('leaves the numbers of the text around a task group as they are', () => {
    const xml = enex(
      `<note><title>T</title><content>${content(`<p>step 1</p>${taskGroupDiv('g1')}<p>step 2</p>`)}</content>
        ${task('Grouped', 'open', 'A', 'g1')}
      </note>`,
    )

    expect(at(parseEnex(xml, 'Notes.enex')).markdown).toBe('step 1\n\n- [ ] Grouped\n\nstep 2')
  })

  it('orders tasks with a comparator that is consistent, as engines other than V8 need', () => {
    // V8 reads only whether the comparator is below zero; JavaScriptCore, the
    // engine of the WebKit webviews, may read the rest of it.
    const sort = vi.spyOn(Array.prototype, 'sort')
    try {
      parseEnex(
        enex(
          `<note><title>T</title>${task('A', 'open', 'A', 'g')}${task('B', 'open', 'B', 'g')}</note>`,
        ),
        'Notes.enex',
      )
      const compare = sort.mock.calls.find(([fn]) => fn !== undefined)?.[0]
      const a = { weight: 'A' }
      const b = { weight: 'B' }
      expect([compare?.(a, b), compare?.(b, a), compare?.(a, { weight: 'A' })]).toEqual([-1, 1, 0])
    } finally {
      sort.mockRestore()
    }
  })

  it('reads no day for an unset (0) or negative instant', () => {
    expect(localDate(0)).toBeNull()
    expect(localDate(-1, 'UTC')).toBeNull()
    expect(localDate(Date.UTC(2024, 0, 2, 12), 'UTC')).toBe('2024-01-02')
  })
})

describe('enexPageName (#4815)', () => {
  it('drops only the trailing .enex of the file name', () => {
    expect(enexPageName('My.enexes.enex', 'T')).toBe('My.enexes/T')
  })
})
