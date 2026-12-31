import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  aligned,
  blockLink,
  blockquote,
  bold,
  boldItalic,
  bulletList,
  callout,
  code,
  codeBlock,
  doc,
  hardBreak,
  heading,
  highlight,
  horizontalRule,
  italic,
  listItem,
  orderedList,
  paragraph,
  strike,
  table,
  tableCell,
  tableHeader,
  tableRow,
  tagRef,
  task,
  text,
  underline,
} from '@/editor/__tests__/builders'
import { underscoreNeedsEscape, underscoreRunFlank } from '@/editor/markdown-common'
import { MAX_LINK_SCAN, MAX_MARKER_INDENT } from '@/editor/markdown-parse/vocab'
import {
  __resetSerializerToastsForTests,
  notifyUnknownNodeTypeToast,
} from '@/editor/markdown-serialize-toast'
import { parse, serialize } from '@/editor/markdown-serializer'
import type {
  BlockLevelNode,
  BlockquoteNode,
  DocNode,
  InlineNode,
  ParagraphNode,
  TableNode,
  TextNode,
} from '@/editor/types'

/** Create a text node with a link mark (and optional additional marks). */
function linked(t: string, href: string, extraMarks?: TextNode['marks']): TextNode {
  const marks: TextNode['marks'] = [
    ...(extraMarks ?? []),
    { type: 'link' as const, attrs: { href } },
  ]
  return { type: 'text', text: t, marks }
}

// -- serialize ----------------------------------------------------------------

describe('serialize', () => {
  describe('plain text', () => {
    it('empty doc', () => {
      expect(serialize(doc())).toBe('')
    })

    it('empty doc with no content field', () => {
      expect(serialize({ type: 'doc' })).toBe('')
    })

    it('empty paragraph', () => {
      expect(serialize(doc(paragraph()))).toBe('')
    })

    it('plain text', () => {
      expect(serialize(doc(paragraph(text('hello world'))))).toBe('hello world')
    })
    it('a paragraph beginning with `- ` is escaped so it stays a paragraph (#1436)', () => {
      // A literal `- foo` paragraph (e.g. typed text, not a list) must NOT
      // re-parse into a bullet list. The serializer escapes the leading `- `
      // to `\- ` (mirrors the `\. ` ordered-list / `\# ` heading escapes), and
      // the round-trip recovers the same single paragraph.
      const json = doc(paragraph(text('- foo')))
      expect(serialize(json, notifyUnknownNodeTypeToast)).toBe('\\- foo')
      expect(parse('\\- foo')).toEqual(doc(paragraph(text('- foo'))))
    })

    it('whitespace-only', () => {
      expect(serialize(doc(paragraph(text('   '))))).toBe('   ')
    })

    it('paragraph with empty content array', () => {
      const p: ParagraphNode = { type: 'paragraph', content: [] }
      expect(serialize({ type: 'doc', content: [p] })).toBe('')
    })
  })

  describe('marks', () => {
    it('bold', () => {
      expect(serialize(doc(paragraph(bold('strong'))))).toBe('**strong**')
    })

    it('italic', () => {
      expect(serialize(doc(paragraph(italic('emphasis'))))).toBe('*emphasis*')
    })

    it('code', () => {
      expect(serialize(doc(paragraph(code('fn()'))))).toBe('`fn()`')
    })

    it('strikethrough', () => {
      expect(serialize(doc(paragraph(strike('deleted'))))).toBe('~~deleted~~')
    })

    it('highlight', () => {
      expect(serialize(doc(paragraph(highlight('important'))))).toBe('==important==')
    })

    it('underline (#211)', () => {
      expect(serialize(doc(paragraph(underline('under'))))).toBe('<u>under</u>')
    })

    it('underline wraps bold (underline is outermost)', () => {
      const node = text('both', [{ type: 'underline' }, { type: 'bold' }])
      expect(serialize(doc(paragraph(node)))).toBe('<u>**both**</u>')
    })

    it('bold + italic (nested)', () => {
      expect(serialize(doc(paragraph(boldItalic('both'))))).toBe('***both***')
    })

    it('adjacent marks', () => {
      expect(serialize(doc(paragraph(bold('a'), text(' '), italic('b'))))).toBe('**a** *b*')
    })

    it('bold adjacent to plain text', () => {
      expect(serialize(doc(paragraph(text('before '), bold('mid'), text(' after'))))).toBe(
        'before **mid** after',
      )
    })

    it('code does not escape contents', () => {
      expect(serialize(doc(paragraph(code('**not bold**'))))).toBe('`**not bold**`')
    })

    it.each([
      '**`x`**',
      '**a `b` c** d',
      '*`b`* ~~`c`~~ ==`e`== <u>`f`</u>',
      '`a`**`b`***`c`*',
      '[**`npm`** ci](https://docs.npmjs.com)',
    ])('code keeps the marks around it: %s', (md) => {
      expect(serialize(parse(md))).toBe(md)
    })

    it('code against a letter keeps its words, as no delimiter can be read there', () => {
      const node = text('x', [{ type: 'bold' }, { type: 'code' }])
      expect(serialize(doc(paragraph(text('a'), node)))).toBe('a`x`')
    })

    it('mark ordering: italic-before-bold still produces ***text***', () => {
      const node = text('both', [{ type: 'italic' }, { type: 'bold' }])
      expect(serialize(doc(paragraph(node)))).toBe('***both***')
    })
  })

  describe('tokens', () => {
    it('tag_ref', () => {
      expect(serialize(doc(paragraph(tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'))))).toBe(
        '#[01ARZ3NDEKTSV4RRFFQ69G5FAV]',
      )
    })

    it('block_link', () => {
      expect(serialize(doc(paragraph(blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'))))).toBe(
        '[[01ARZ3NDEKTSV4RRFFQ69G5FAV]]',
      )
    })

    it('block_link with a label writes [[ULID|label]] (#5160 D9)', () => {
      expect(
        serialize(doc(paragraph(blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV', 'see #this|too')))),
      ).toBe('[[01ARZ3NDEKTSV4RRFFQ69G5FAV|see #this|too]]')
    })

    it('token adjacent to text', () => {
      expect(
        serialize(
          doc(paragraph(text('see '), tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'), text(' here'))),
        ),
      ).toBe('see #[01ARZ3NDEKTSV4RRFFQ69G5FAV] here')
    })

    it('token at start of line', () => {
      expect(serialize(doc(paragraph(tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'), text(' end'))))).toBe(
        '#[01ARZ3NDEKTSV4RRFFQ69G5FAV] end',
      )
    })

    it('token at end of line', () => {
      expect(
        serialize(doc(paragraph(text('start '), blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV')))),
      ).toBe('start [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]')
    })

    it('token adjacent to mark', () => {
      // A `**` after a space cannot close, so the space leaves the bold.
      expect(serialize(doc(paragraph(bold('look: '), tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'))))).toBe(
        '**look:** #[01ARZ3NDEKTSV4RRFFQ69G5FAV]',
      )
    })
  })

  describe('special nodes', () => {
    // A hardBreak is a bare newline; a blank line separates
    // paragraphs.
    it('hardBreak emits a bare newline', () => {
      expect(serialize(doc(paragraph(text('a'), hardBreak(), text('b'))))).toBe('a\nb')
    })

    it('multiple paragraphs are separated by a blank line', () => {
      expect(serialize(doc(paragraph(text('first')), paragraph(text('second'))))).toBe(
        'first\n\nsecond',
      )
    })

    it('unknown inline node stripped with warning', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const unknown = { type: 'unknown_node' } as unknown as InlineNode
      expect(
        serialize(doc(paragraph(text('a'), unknown, text('b'))), notifyUnknownNodeTypeToast),
      ).toBe('ab')
      expect(warn).toHaveBeenCalledOnce()
      warn.mockRestore()
    })

    it('unknown top-level node stripped with warning', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const unknown = { type: 'customBlock', content: [] } as unknown as ParagraphNode
      expect(serialize(doc(unknown, paragraph(text('ok'))), notifyUnknownNodeTypeToast)).toBe(
        '\nok',
      )
      expect(warn).toHaveBeenCalledOnce()
      warn.mockRestore()
    })
  })

  describe('blockquote', () => {
    it('serializes blockquote with > prefix', () => {
      expect(serialize(doc(blockquote(paragraph(text('hello')))))).toBe('> hello')
    })

    it('serializes empty blockquote', () => {
      expect(serialize(doc(blockquote()))).toBe('> ')
    })

    it('serializes multi-line blockquote with a quoted blank line between paragraphs', () => {
      expect(serialize(doc(blockquote(paragraph(text('line 1')), paragraph(text('line 2')))))).toBe(
        '> line 1\n> \n> line 2',
      )
    })

    it('serializes blockquote with marks', () => {
      expect(serialize(doc(blockquote(paragraph(bold('strong')))))).toBe('> **strong**')
    })

    it('serializes blockquote containing table', () => {
      expect(
        serialize(
          doc(
            blockquote(
              table(
                tableRow(tableHeader(paragraph(text('A')))),
                tableRow(tableCell(paragraph(text('1')))),
              ),
            ),
          ),
        ),
      ).toBe('> | A |\n> | --- |\n> | 1 |')
    })
  })

  describe('callout', () => {
    it('serializes info callout with [!INFO] prefix', () => {
      expect(serialize(doc(callout('info', paragraph(text('some text')))))).toBe(
        '> [!INFO] some text',
      )
    })

    it('serializes warning callout', () => {
      expect(serialize(doc(callout('warning', paragraph(text('be careful')))))).toBe(
        '> [!WARNING] be careful',
      )
    })

    it('serializes tip callout', () => {
      expect(serialize(doc(callout('tip', paragraph(text('helpful hint')))))).toBe(
        '> [!TIP] helpful hint',
      )
    })

    it('serializes error callout', () => {
      expect(serialize(doc(callout('error', paragraph(text('something broke')))))).toBe(
        '> [!ERROR] something broke',
      )
    })

    it('serializes note callout', () => {
      expect(serialize(doc(callout('note', paragraph(text('take note')))))).toBe(
        '> [!NOTE] take note',
      )
    })

    it('serializes empty callout', () => {
      expect(serialize(doc(callout('info')))).toBe('> [!INFO]')
    })

    it('serializes multi-line callout', () => {
      expect(
        serialize(doc(callout('warning', paragraph(text('line 1')), paragraph(text('line 2'))))),
      ).toBe('> [!WARNING] line 1\n> \n> line 2')
    })

    it('serializes callout with marks', () => {
      expect(serialize(doc(callout('tip', paragraph(bold('important')))))).toBe(
        '> [!TIP] **important**',
      )
    })

    it('calloutType is uppercased in output', () => {
      expect(serialize(doc(callout('info', paragraph(text('test')))))).toBe('> [!INFO] test')
    })
  })

  describe('table', () => {
    it('serializes a simple table with header', () => {
      expect(
        serialize(
          doc(
            table(
              tableRow(tableHeader(paragraph(text('Name'))), tableHeader(paragraph(text('Age')))),
              tableRow(tableCell(paragraph(text('Alice'))), tableCell(paragraph(text('30')))),
              tableRow(tableCell(paragraph(text('Bob'))), tableCell(paragraph(text('25')))),
            ),
          ),
        ),
      ).toBe('| Name | Age |\n| --- | --- |\n| Alice | 30 |\n| Bob | 25 |')
    })

    it('serializes table with marks', () => {
      expect(
        serialize(
          doc(
            table(
              tableRow(tableHeader(paragraph(bold('Header')))),
              tableRow(tableCell(paragraph(text('cell')))),
            ),
          ),
        ),
      ).toBe('| **Header** |\n| --- |\n| cell |')
    })

    it('serializes empty table', () => {
      expect(serialize(doc(table()))).toBe('')
    })

    it("writes each column's alignment back into the delimiter row (#6277)", () => {
      expect(
        serialize(
          doc(
            table(
              tableRow(
                aligned('left', tableHeader(paragraph(text('a')))),
                aligned('right', tableHeader(paragraph(text('b')))),
                aligned('center', tableHeader(paragraph(text('c')))),
                tableHeader(paragraph(text('d'))),
              ),
              tableRow(
                aligned('left', tableCell(paragraph(text('1')))),
                aligned('right', tableCell(paragraph(text('2')))),
                aligned('center', tableCell(paragraph(text('3')))),
                tableCell(paragraph(text('4'))),
              ),
            ),
          ),
        ),
      ).toBe('| a | b | c | d |\n| :--- | ---: | :---: | --- |\n| 1 | 2 | 3 | 4 |')
    })

    it('keeps a column alignment when a row is added above the header (#6277)', () => {
      // The editor's "add row above" inserts cells that carry no alignment.
      expect(
        serialize(
          doc(
            table(
              tableRow(tableCell(paragraph()), tableCell(paragraph())),
              tableRow(
                tableHeader(paragraph(text('a'))),
                aligned('right', tableHeader(paragraph(text('b')))),
              ),
            ),
          ),
        ),
      ).toBe('|  |  |\n| --- | ---: |\n| a | b |')
    })

    it('serializes table cell with pipe character', () => {
      expect(
        serialize(
          doc(
            table(
              tableRow(tableHeader(paragraph(text('A|B')))),
              tableRow(tableCell(paragraph(text('1|2')))),
            ),
          ),
        ),
      ).toBe('| A\\|B |\n| --- |\n| 1\\|2 |')
    })

    // Defence-in-depth check: a literal backslash followed by a pipe in
    // a cell must round-trip correctly. `escapeText` (via
    // `serializeParagraph`) escapes the backslash to `\\` first, then
    // the table serializer escapes the pipe to `\|`, producing `\\\|`
    // in the output stream — which markdown parses as "escaped
    // backslash + escaped pipe" = the original `\|`. This test pins
    // the behaviour so the table-cell pipe escape stays correct under
    // any future churn in `escapeText`. Closes a CodeQL
    // `js/incomplete-sanitization` false-positive concern.
    it('survives backslash + pipe in table cells without breaking the column separator', () => {
      expect(
        serialize(
          doc(
            table(
              tableRow(tableHeader(paragraph(text('A\\B')))),
              tableRow(tableCell(paragraph(text('C\\|D')))),
            ),
          ),
        ),
      ).toBe('| A\\\\B |\n| --- |\n| C\\\\\\|D |')
    })
  })

  describe('escaping', () => {
    it('escapes literal asterisk', () => {
      expect(serialize(doc(paragraph(text('a * b'))))).toBe('a \\* b')
    })

    it('escapes literal backtick', () => {
      expect(serialize(doc(paragraph(text('a ` b'))))).toBe('a \\` b')
    })

    // A lone `~` or `=` cannot form a delimiter, so it stays bare.
    it('leaves a lone tilde bare', () => {
      expect(serialize(doc(paragraph(text('a ~ b'))))).toBe('a ~ b')
    })

    it('leaves a lone equals bare', () => {
      expect(serialize(doc(paragraph(text('a = b'))))).toBe('a = b')
    })

    // Paste and Edit as Markdown write a `^^` pair as a `==` highlight,
    // so a literal `^^` that could pair is escaped and comes back as text.
    it.each([
      ['mid-line', paragraph(text('a ^^b^^ c')), 'a \\^\\^b\\^\\^ c'],
      ['at the line start', paragraph(text('^^b')), '\\^\\^b'],
      ['in a run of three', paragraph(text('x^^^y')), 'x\\^\\^\\^y'],
      ['beside a mark', paragraph(text('^^'), bold('x')), '\\^\\^**x**'],
      [
        'in a table cell',
        table(tableRow(tableHeader(paragraph(text('a^^ b'))))),
        '| a\\^\\^ b |\n| --- |',
      ],
    ])('escapes a ^^ run that could pair %s (#6033)', (_name, block, expected) => {
      expect(serialize(doc(block))).toBe(expected)
    })

    it.each([
      ['a lone caret', 'x^2'],
      ['a ^^ between spaces', 'a ^^ b'],
    ])('leaves %s bare (#6033)', (_name, plain) => {
      expect(serialize(doc(paragraph(text(plain))))).toBe(plain)
    })

    it('escapes literal #[', () => {
      expect(serialize(doc(paragraph(text('use #[not a tag'))))).toBe('use \\#\\[not a tag')
    })

    it('escapes literal [[', () => {
      expect(serialize(doc(paragraph(text('use [[not a link'))))).toBe('use \\[\\[not a link')
    })

    it('escapes literal backslash', () => {
      expect(serialize(doc(paragraph(text('a \\ b'))))).toBe('a \\\\ b')
    })

    it('multiple escapes in one string', () => {
      expect(serialize(doc(paragraph(text('*`#['))))).toBe('\\*\\`\\#\\[')
    })

    it('lone # without [ is not escaped', () => {
      expect(serialize(doc(paragraph(text('a # b'))))).toBe('a # b')
    })

    // The parser reads `#<tab>` as a heading marker
    // as it reads `# `, so a paragraph opening with one is escaped the same way.
    it('a paragraph beginning with `#<tab>` is escaped so it stays a paragraph', () => {
      expect(serialize(doc(paragraph(text('#\tnot a heading'))))).toBe('\\#\tnot a heading')
      expect(parse('\\#\tnot a heading')).toEqual(doc(paragraph(text('#\tnot a heading'))))
      expect(parse('#\tHeading')).toEqual(doc(heading(1, text('Heading'))))
    })

    // #5160 follow-up 4, item 9 — the grammar (`heading_level`) reads a line of
    // only a `#` run as an empty heading, so the editor does too, and a
    // paragraph holding only one is escaped so it stays a paragraph.
    it('a line of only a `#` run is an empty heading, and such a paragraph is escaped', () => {
      expect(parse('#')).toEqual(doc(heading(1)))
      expect(parse('######')).toEqual(doc(heading(6)))
      expect(parse('#######')).toEqual(doc(paragraph(text('#######'))))
      expect(serialize(doc(paragraph(text('##'))))).toBe('\\##')
      expect(parse('\\##')).toEqual(doc(paragraph(text('##'))))
    })

    it('lone [ is escaped (could start external link)', () => {
      expect(serialize(doc(paragraph(text('a [ b'))))).toBe('a \\[ b')
    })

    it('lone ] is escaped (could close link text)', () => {
      expect(serialize(doc(paragraph(text('a ] b'))))).toBe('a \\] b')
    })
  })
})

// -- parse --------------------------------------------------------------------

describe('parse', () => {
  describe('plain text', () => {
    it('empty string', () => {
      expect(parse('')).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
    })

    it('empty string roundtrips', () => {
      const parsed = parse('')
      expect(serialize(parsed)).toBe('')
    })

    it('plain text', () => {
      expect(parse('hello world')).toEqual(doc(paragraph(text('hello world'))))
    })

    it('whitespace-only', () => {
      expect(parse('   ')).toEqual(doc(paragraph(text('   '))))
    })
  })

  describe('marks', () => {
    it('bold', () => {
      expect(parse('**strong**')).toEqual(doc(paragraph(bold('strong'))))
    })

    it('italic', () => {
      expect(parse('*emphasis*')).toEqual(doc(paragraph(italic('emphasis'))))
    })

    // GFM also accepts underscore emphasis.
    describe('underscore emphasis (GFM)', () => {
      it('parses __bold__ as bold', () => {
        expect(parse('__strong__')).toEqual(doc(paragraph(bold('strong'))))
      })

      it('parses _italic_ as italic', () => {
        expect(parse('_emphasis_')).toEqual(doc(paragraph(italic('emphasis'))))
      })

      it('normalises underscore emphasis to asterisks on serialize', () => {
        expect(serialize(parse('_emphasis_'))).toBe('*emphasis*')
        expect(serialize(parse('__strong__'))).toBe('**strong**')
      })

      it('round-trips a mid-sentence underscore mark', () => {
        expect(parse('say _hi_ now')).toEqual(
          doc(paragraph(text('say '), italic('hi'), text(' now'))),
        )
      })

      it('leaves intraword underscores literal (snake_case)', () => {
        expect(parse('snake_case_name')).toEqual(doc(paragraph(text('snake_case_name'))))
      })

      it('leaves intraword double-underscore literal (a__b__c)', () => {
        expect(parse('a__b__c')).toEqual(doc(paragraph(text('a__b__c'))))
      })

      it('bolds a space-flanked __init__ (GFM behaviour)', () => {
        expect(parse('the __init__ method')).toEqual(
          doc(paragraph(text('the '), bold('init'), text(' method'))),
        )
      })

      it('does not cross-close mismatched delimiters (*foo_ stays literal)', () => {
        expect(parse('*foo_')).toEqual(doc(paragraph(text('*foo_'))))
      })
    })

    it('code', () => {
      expect(parse('`fn()`')).toEqual(doc(paragraph(code('fn()'))))
    })

    it('strikethrough', () => {
      expect(parse('~~deleted~~')).toEqual(doc(paragraph(strike('deleted'))))
    })

    it('highlight', () => {
      expect(parse('==important==')).toEqual(doc(paragraph(highlight('important'))))
    })

    it('underline (#211)', () => {
      expect(parse('<u>under</u>')).toEqual(doc(paragraph(underline('under'))))
    })

    it('underline wrapping bold round-trips', () => {
      const md = '<u>**both**</u>'
      expect(serialize(parse(md))).toBe(md)
    })

    // Between a letter and a tag `**` is no delimiter, so inside a word the tag goes around it.
    it.each(['one<u>**two</u>six**', '**one<u>two**</u>six', 'one<u>~~two~~</u>six'])(
      'marks that open or close with an underline inside a word round-trip: %s',
      (md) => {
        expect(parse(md)?.content?.[0]?.content).not.toHaveLength(1)
        expect(serialize(parse(md))).toBe(md)
      },
    )

    it.each(['one **<u>two</u>six**', '**one<u>two</u>** six', '(**<u>two</u>six**'])(
      'and nest where they are at the edge of a word: %s',
      (md) => {
        expect(serialize(parse(md))).toBe(md)
      },
    )

    it('unclosed <u> reverts to literal text', () => {
      expect(parse('<u>unclosed')).toEqual(doc(paragraph(text('<u>unclosed'))))
    })

    it('stray </u> with no open tag is literal text', () => {
      expect(parse('plain</u>')).toEqual(doc(paragraph(text('plain</u>'))))
    })

    it('literal <u>…</u> in unmarked text survives doc→md→doc (#211)', () => {
      // Regression: without escaping the `<u>` token, plain text containing
      // literal angle-bracket markup re-parsed into a spurious underline mark.
      const original = doc(paragraph(text('see <u>tag</u> here')))
      const md = serialize(original)
      // The leading `<` of both tokens is backslash-escaped on the way out.
      expect(md).toBe('see \\<u>tag\\</u> here')
      // …and the markdown round-trips back to the same single unmarked text node.
      expect(parse(md)).toEqual(original)
    })

    it('bold + italic nested', () => {
      expect(parse('***both***')).toEqual(doc(paragraph(boldItalic('both'))))
    })

    it('bold with surrounding text', () => {
      expect(parse('before **mid** after')).toEqual(
        doc(paragraph(text('before '), bold('mid'), text(' after'))),
      )
    })

    it('italic with surrounding text', () => {
      expect(parse('before *mid* after')).toEqual(
        doc(paragraph(text('before '), italic('mid'), text(' after'))),
      )
    })

    it('code with surrounding text', () => {
      expect(parse('before `mid` after')).toEqual(
        doc(paragraph(text('before '), code('mid'), text(' after'))),
      )
    })

    it('adjacent bold and italic', () => {
      expect(parse('**a** *b*')).toEqual(doc(paragraph(bold('a'), text(' '), italic('b'))))
    })

    it('code does not parse marks inside', () => {
      expect(parse('`**not bold**`')).toEqual(doc(paragraph(code('**not bold**'))))
    })

    it('code does not parse tokens inside', () => {
      expect(parse('`#[01ARZ3NDEKTSV4RRFFQ69G5FAV]`')).toEqual(
        doc(paragraph(code('#[01ARZ3NDEKTSV4RRFFQ69G5FAV]'))),
      )
    })

    it('italic inside bold', () => {
      expect(parse('**a *b* c**')).toEqual(doc(paragraph(bold('a '), boldItalic('b'), bold(' c'))))
    })

    it('bold then italic (different marks adjacent)', () => {
      expect(parse('**a***b*')).toEqual(doc(paragraph(bold('a'), italic('b'))))
    })
  })

  describe('unclosed marks', () => {
    it('unclosed bold becomes plain text', () => {
      expect(parse('**unclosed')).toEqual(doc(paragraph(text('**unclosed'))))
    })

    it('unclosed italic becomes plain text', () => {
      expect(parse('*unclosed')).toEqual(doc(paragraph(text('*unclosed'))))
    })

    it('unclosed code becomes plain text', () => {
      expect(parse('`unclosed')).toEqual(doc(paragraph(text('`unclosed'))))
    })

    it('unclosed bold with content before', () => {
      expect(parse('before **unclosed')).toEqual(doc(paragraph(text('before **unclosed'))))
    })

    it('unclosed italic after closed bold', () => {
      expect(parse('**ok** *unclosed')).toEqual(doc(paragraph(bold('ok'), text(' *unclosed'))))
    })

    it('unclosed bold containing unclosed italic', () => {
      expect(parse('**bold *italic')).toEqual(doc(paragraph(text('**bold *italic'))))
    })

    it('unclosed italic containing unclosed bold', () => {
      expect(parse('*italic **bold')).toEqual(doc(paragraph(text('*italic **bold'))))
    })

    it('unclosed code with bold syntax inside', () => {
      expect(parse('`**stuff')).toEqual(doc(paragraph(text('`**stuff'))))
    })

    it('unclosed strikethrough becomes plain text', () => {
      expect(parse('~~unclosed')).toEqual(doc(paragraph(text('~~unclosed'))))
    })

    it('unclosed highlight becomes plain text', () => {
      expect(parse('==unclosed')).toEqual(doc(paragraph(text('==unclosed'))))
    })

    it('a lone **** in a heading is literal: a run between line edges cannot open (#5160 N9)', () => {
      expect(parse('# ****')).toEqual(doc(heading(1, text('****'))))
    })

    // The `**` is literal; the ref after it stays a ref, which re-serializing
    // plain text would escape into text for good.
    it('unclosed bold containing tag_ref keeps the tag_ref', () => {
      expect(parse('**see #[01ARZ3NDEKTSV4RRFFQ69G5FAV]')).toEqual(
        doc(paragraph(text('**see '), tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })

    it('unclosed bold containing block_link keeps the block_link', () => {
      expect(parse('**see [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]')).toEqual(
        doc(paragraph(text('**see '), blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })
  })

  describe('tokens', () => {
    it('tag_ref', () => {
      expect(parse('#[01ARZ3NDEKTSV4RRFFQ69G5FAV]')).toEqual(
        doc(paragraph(tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })

    it('block_link', () => {
      expect(parse('[[01ARZ3NDEKTSV4RRFFQ69G5FAV]]')).toEqual(
        doc(paragraph(blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })

    it('block_link with a label (#5160 D9): the label runs to the closing ]]', () => {
      expect(parse('see [[01ARZ3NDEKTSV4RRFFQ69G5FAV|the plan]] now')).toEqual(
        doc(
          paragraph(
            text('see '),
            blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV', 'the plan'),
            text(' now'),
          ),
        ),
      )
      expect(parse('[[01ARZ3NDEKTSV4RRFFQ69G5FAV|a|b #c]]')).toEqual(
        doc(paragraph(blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV', 'a|b #c'))),
      )
    })

    it('an empty label is no label, and a ] inside one makes the token text', () => {
      expect(parse('[[01ARZ3NDEKTSV4RRFFQ69G5FAV|]]')).toEqual(
        doc(paragraph(blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
      expect(parse('[[01ARZ3NDEKTSV4RRFFQ69G5FAV|a]b]]')).toEqual(
        doc(paragraph(text('[[01ARZ3NDEKTSV4RRFFQ69G5FAV|a]b]]'))),
      )
      expect(parse('[[01ARZ3NDEKTSV4RRFFQ69G5FAV|open')).toEqual(
        doc(paragraph(text('[[01ARZ3NDEKTSV4RRFFQ69G5FAV|open'))),
      )
    })

    it('tag_ref with surrounding text', () => {
      expect(parse('see #[01ARZ3NDEKTSV4RRFFQ69G5FAV] here')).toEqual(
        doc(paragraph(text('see '), tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'), text(' here'))),
      )
    })

    it('block_link with surrounding text', () => {
      expect(parse('see [[01ARZ3NDEKTSV4RRFFQ69G5FAV]] here')).toEqual(
        doc(paragraph(text('see '), blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'), text(' here'))),
      )
    })

    it('invalid ULID passes through as text', () => {
      expect(parse('#[not-a-ulid]')).toEqual(doc(paragraph(text('#[not-a-ulid]'))))
    })

    it('#[ with lowercase ulid passes through as text', () => {
      expect(parse('#[01arz3ndektsv4rrffq69g5fav]')).toEqual(
        doc(paragraph(text('#[01arz3ndektsv4rrffq69g5fav]'))),
      )
    })

    it('[[ with short content passes through as text', () => {
      expect(parse('[[short]]')).toEqual(doc(paragraph(text('[[short]]'))))
    })

    it('[[ with 26 non-ULID chars passes through as text', () => {
      expect(parse('[[abcdefghijklmnopqrstuvwxyz]]')).toEqual(
        doc(paragraph(text('[[abcdefghijklmnopqrstuvwxyz]]'))),
      )
    })

    it('token at start of line', () => {
      expect(parse('#[01ARZ3NDEKTSV4RRFFQ69G5FAV] end')).toEqual(
        doc(paragraph(tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'), text(' end'))),
      )
    })

    it('token at end of line', () => {
      expect(parse('start [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]')).toEqual(
        doc(paragraph(text('start '), blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })

    it('token inside bold', () => {
      expect(parse('**#[01ARZ3NDEKTSV4RRFFQ69G5FAV]**')).toEqual(
        doc(paragraph(tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })

    it('consecutive tokens without separator', () => {
      expect(parse('#[01ARZ3NDEKTSV4RRFFQ69G5FAV]#[01ARZ3NDEKTSV4RRFFQ69G5FAV]')).toEqual(
        doc(paragraph(tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'), tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })

    it('token immediately after mark close', () => {
      expect(parse('**x**#[01ARZ3NDEKTSV4RRFFQ69G5FAV]')).toEqual(
        doc(paragraph(bold('x'), tagRef('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })
  })

  describe('escapes', () => {
    it('escaped asterisk', () => {
      expect(parse('a \\* b')).toEqual(doc(paragraph(text('a * b'))))
    })

    it('escaped backtick', () => {
      expect(parse('a \\` b')).toEqual(doc(paragraph(text('a ` b'))))
    })

    it('escaped backslash', () => {
      expect(parse('a \\\\ b')).toEqual(doc(paragraph(text('a \\ b'))))
    })

    it('escaped tilde', () => {
      expect(parse('a \\~ b')).toEqual(doc(paragraph(text('a ~ b'))))
    })

    it('escaped equals', () => {
      expect(parse('a \\= b')).toEqual(doc(paragraph(text('a = b'))))
    })

    it('escaped #[', () => {
      expect(parse('use \\#[not a tag')).toEqual(doc(paragraph(text('use #[not a tag'))))
    })

    it('escaped [[', () => {
      expect(parse('use \\[[not a link')).toEqual(doc(paragraph(text('use [[not a link'))))
    })

    it('backslash at end of line is literal', () => {
      expect(parse('end\\')).toEqual(doc(paragraph(text('end\\'))))
    })

    it('backslash before non-special char is literal', () => {
      expect(parse('\\a')).toEqual(doc(paragraph(text('\\a'))))
    })
  })

  // A single newline is a line inside the paragraph; a blank
  // line is the paragraph separator (see markdown-line-breaks.test.ts).
  describe('newlines (multi-paragraph)', () => {
    it('two lines produce one paragraph with a hard break', () => {
      expect(parse('first\nsecond')).toEqual(
        doc(paragraph(text('first'), hardBreak(), text('second'))),
      )
    })

    it('empty line separates two paragraphs', () => {
      expect(parse('a\n\nb')).toEqual(doc(paragraph(text('a')), paragraph(text('b'))))
    })

    it('trailing newline is dropped', () => {
      expect(parse('a\n')).toEqual(doc(paragraph(text('a'))))
    })
  })

  describe('blockquote', () => {
    it('parses > blockquote lines', () => {
      expect(parse('> hello')).toEqual(doc(blockquote(paragraph(text('hello')))))
    })

    it('handles multi-line blockquote', () => {
      expect(parse('> line 1\n> line 2')).toEqual(
        doc(blockquote(paragraph(text('line 1'), hardBreak(), text('line 2')))),
      )
    })

    it('parses blockquote with marks', () => {
      expect(parse('> **strong**')).toEqual(doc(blockquote(paragraph(bold('strong')))))
    })

    it('blockquote followed by paragraph', () => {
      expect(parse('> quoted\nnormal')).toEqual(
        doc(blockquote(paragraph(text('quoted'))), paragraph(text('normal'))),
      )
    })
  })

  describe('callout', () => {
    it('parses > [!INFO] some text as callout blockquote', () => {
      const result = parse('> [!INFO] some text')
      expect(result).toEqual(doc(callout('info', paragraph(text('some text')))))
    })

    it('parses > [!WARNING] with content', () => {
      expect(parse('> [!WARNING] be careful')).toEqual(
        doc(callout('warning', paragraph(text('be careful')))),
      )
    })

    it('parses > [!TIP] with content', () => {
      expect(parse('> [!TIP] helpful hint')).toEqual(
        doc(callout('tip', paragraph(text('helpful hint')))),
      )
    })

    it('parses > [!ERROR] with content', () => {
      expect(parse('> [!ERROR] something broke')).toEqual(
        doc(callout('error', paragraph(text('something broke')))),
      )
    })

    it('parses > [!NOTE] with content', () => {
      expect(parse('> [!NOTE] take note')).toEqual(
        doc(callout('note', paragraph(text('take note')))),
      )
    })

    it('parses callout type case-insensitively', () => {
      expect(parse('> [!info] lower')).toEqual(doc(callout('info', paragraph(text('lower')))))
    })

    it('parses multi-line callout', () => {
      // A single quoted line break is a line of the same paragraph.
      expect(parse('> [!WARNING] line 1\n> line 2')).toEqual(
        doc(callout('warning', paragraph(text('line 1'), hardBreak(), text('line 2')))),
      )
    })

    it('parses callout with marks', () => {
      expect(parse('> [!TIP] **important**')).toEqual(
        doc(callout('tip', paragraph(bold('important')))),
      )
    })

    it('regular blockquote without callout prefix still works', () => {
      expect(parse('> just a quote')).toEqual(doc(blockquote(paragraph(text('just a quote')))))
    })

    it('round-trip: serialize(parse(callout)) produces same output', () => {
      const input = '> [!INFO] some text'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: multi-line callout', () => {
      const input = '> [!WARNING] line 1\n> line 2'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: callout with marks', () => {
      const input = '> [!TIP] **important**'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: empty callout body', () => {
      const input = '> [!INFO]'
      const result = parse(input)
      // An empty body after [!INFO] parses into a callout with no content
      expect(result.content?.[0]?.type).toBe('blockquote')
      expect((result.content?.[0] as BlockquoteNode | undefined)?.attrs?.calloutType).toBe('info')
      expect(serialize(result)).toBe('> [!INFO]')
    })

    it('round-trip: regular blockquote is unchanged', () => {
      const input = '> plain quote'
      expect(serialize(parse(input))).toBe(input)
    })
  })

  describe('table', () => {
    it('parses pipe-delimited table', () => {
      const input = '| Name | Age |\n| --- | --- |\n| Alice | 30 |'
      const result = parse(input)
      expect(result.content).toHaveLength(1)
      expect(result.content?.[0]?.type).toBe('table')
      const tbl = result.content?.[0] as TableNode
      expect(tbl.content).toHaveLength(2)
    })

    it('parses table with marks', () => {
      const input = '| **Bold** |\n| --- |\n| normal |'
      const result = parse(input)
      const tbl = result.content?.[0] as TableNode
      const headerCell = tbl.content?.[0]?.content?.[0]
      expect(headerCell?.type).toBe('tableHeader')
    })

    it('table followed by paragraph', () => {
      const input = '| A | B |\n| --- | --- |\n| 1 | 2 |\nNormal text'
      const result = parse(input)
      expect(result.content).toHaveLength(2)
      expect(result.content?.[0]?.type).toBe('table')
      expect(result.content?.[1]?.type).toBe('paragraph')
    })

    it('handles table rows with fewer columns than header', () => {
      const result = parse('| A | B | C |\n| --- | --- | --- |\n| 1 | 2 |')
      expect(result.content).toHaveLength(1)
      const tbl = result.content?.[0] as TableNode
      expect(tbl.content).toHaveLength(2) // header + 1 data row
      // Data row should have 2 cells (fewer than header's 3)
      expect(tbl.content?.[1]?.content?.length).toBe(2)
    })

    it('parses header-only table (no data rows)', () => {
      const result = parse('| A | B |\n| --- | --- |')
      expect(result.content).toHaveLength(1)
      const tbl = result.content?.[0] as TableNode
      expect(tbl.content).toHaveLength(1) // just the header row
      expect(tbl.content?.[0]?.content?.[0]?.type).toBe('tableHeader')
    })
  })
})

// -- round-trip ---------------------------------------------------------------

describe('round-trip: serialize(parse(s)) === s', () => {
  const cases: [string, string][] = [
    ['empty string', ''],
    ['plain text', 'hello world'],
    ['bold', '**strong**'],
    ['italic', '*emphasis*'],
    ['code', '`fn()`'],
    ['strikethrough', '~~deleted~~'],
    ['highlight', '==important=='],
    ['bold+italic', '***both***'],
    ['tag_ref', '#[01ARZ3NDEKTSV4RRFFQ69G5FAV]'],
    ['block_link', '[[01ARZ3NDEKTSV4RRFFQ69G5FAV]]'],
    ['escaped asterisk', 'a \\* b'],
    ['escaped backtick', 'a \\` b'],
    // Stored bare, since a lone `~` or `=` cannot form a delimiter.
    ['bare tilde', 'a ~ b'],
    ['bare equals', 'a = b'],
    // A `^^` that could pair is escaped, a lone `^` stays bare.
    ['escaped caret pair', 'a \\^\\^b\\^\\^ c'],
    ['bare caret', 'x^2'],
    ['escaped intraword tilde pair', 'a\\~\\~b'],
    ['escaped backslash', 'a \\\\ b'],
    ['escaped #[', 'use \\#\\[not a tag'],
    ['escaped [[', 'use \\[\\[not a link'],
    ['mixed marks and text', 'hello **bold** and *italic* and `code` end'],
    ['token with text', 'see #[01ARZ3NDEKTSV4RRFFQ69G5FAV] here'],
    ['two lines', 'first\nsecond'],
    ['whitespace-only', '   '],
    ['marks adjacent to tokens', '**look:**#[01ARZ3NDEKTSV4RRFFQ69G5FAV]'],
    ['code with special chars inside', '`**not \\* bold**`'],
    ['multiple tokens', '#[01ARZ3NDEKTSV4RRFFQ69G5FAV] and [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]'],
    ['consecutive tokens', '#[01ARZ3NDEKTSV4RRFFQ69G5FAV]#[01ARZ3NDEKTSV4RRFFQ69G5FAV]'],
    ['bold+italic with surrounding text', 'before ***both*** after'],
    ['escaped backslash before bold', '\\\\**bold**'],
    ['token after mark close', '**x**#[01ARZ3NDEKTSV4RRFFQ69G5FAV]'],
    ['bold then italic adjacent', '**a***b*'],
    ['blockquote', '> hello'],
    ['multi-line blockquote', '> line 1\n> line 2'],
    ['blockquote with marks', '> **strong**'],
    ['simple table', '| A | B |\n| --- | --- |\n| 1 | 2 |'],
    ['table with marks', '| **bold** | *italic* |\n| --- | --- |\n| a | b |'],
    ['flat bullet list', '- one\n- two'],
    ['flat ordered list', '1. one\n2. two'],
    // Nested lists created by Tab/sinkListItem: the indented child list
    // must survive serialize→parse→serialize without dropping items.
    ['nested bullet list (2 levels)', '- parent\n  - child'],
    ['nested bullet list (3 levels)', '- a\n  - b\n    - c'],
    ['nested ordered list', '1. parent\n  1. child'],
    ['bullet with two nested children', '- parent\n  - child 1\n  - child 2'],
    ['mixed nested under bullet', '- parent\n  1. ordered child'],
    ['nested then sibling', '- a\n  - a1\n- b'],
  ]

  for (const [name, input] of cases) {
    it(name, () => {
      expect(serialize(parse(input))).toBe(input)
    })
  }

  it('round-trips header-only table', () => {
    // Header-only table serializes as header + separator
    const md = '| A | B |\n| --- | --- |'
    expect(serialize(parse(md))).toBe(md)
  })
})

// -- #2213: block content inside a list item ----------------------------------
// The TipTap ListItem schema is `paragraph block*`, so an item can hold a
// codeBlock / heading / blockquote / table / horizontalRule (toggle a code
// block with the caret in an item, or paste HTML). `serializeListItem`
// previously routed every non-list child through `serializeParagraph`, silently
// dropping code fences and `#` heading prefixes on blur. These assert the full
// serialize→parse→structure round-trip (the acceptance bar) plus string
// idempotence.
describe('list item with block content (#2213)', () => {
  it('serializes an item-nested code block (with language) indented under the marker', () => {
    const input = doc(bulletList(listItem(paragraph(text('item')), codeBlock('const x = 1', 'js'))))
    expect(serialize(input)).toBe('- item\n  ```js\n  const x = 1\n  ```')
  })

  it('round-trips an item-nested code block with language', () => {
    const input = doc(bulletList(listItem(paragraph(text('item')), codeBlock('const x = 1', 'js'))))
    const md = serialize(input)
    expect(parse(md)).toEqual(input)
    expect(serialize(parse(md))).toBe(md)
  })

  it('round-trips an item-nested multi-line code block', () => {
    const input = doc(bulletList(listItem(paragraph(text('code:')), codeBlock('a\nb\nc'))))
    const md = serialize(input)
    expect(parse(md)).toEqual(input)
    expect(serialize(parse(md))).toBe(md)
  })

  it('round-trips an item-nested heading', () => {
    const input = doc(bulletList(listItem(paragraph(text('item')), heading(2, text('Sub')))))
    const md = serialize(input)
    expect(md).toBe('- item\n  ## Sub')
    expect(parse(md)).toEqual(input)
    expect(serialize(parse(md))).toBe(md)
  })

  it('round-trips an item-nested blockquote', () => {
    const input = doc(
      bulletList(listItem(paragraph(text('item')), blockquote(paragraph(text('quote'))))),
    )
    const md = serialize(input)
    expect(md).toBe('- item\n  > quote')
    expect(parse(md)).toEqual(input)
    expect(serialize(parse(md))).toBe(md)
  })

  it('round-trips block content inside an ordered list item', () => {
    const input = doc(orderedList(listItem(paragraph(text('step')), codeBlock('run()', 'sh'))))
    const md = serialize(input)
    expect(parse(md)).toEqual(input)
    expect(serialize(parse(md))).toBe(md)
  })

  it('still round-trips a nested list alongside a code block in the same item', () => {
    const input = doc(
      bulletList(
        listItem(
          paragraph(text('item')),
          codeBlock('x', 'js'),
          bulletList(listItem(paragraph(text('child')))),
        ),
      ),
    )
    const md = serialize(input)
    expect(parse(md)).toEqual(input)
    expect(serialize(parse(md))).toBe(md)
  })
})

// -- #1960: "Turn into" menu — per-style markdown round-trip ------------------
// A single auditable matrix mapping every block style the "Turn into" menu can
// produce (TURN_INTO_OPTIONS in lib/slash-commands.ts) plus the Divider insert
// to a lossless markdown parse↔serialize round-trip. This guards the hard
// constraint in #1960: everything the unified formatting surface can apply MUST
// round-trip losslessly through markdown-parse ↔ markdown-serialize. Some rows
// overlap dedicated suites above by design — this block is the one place that
// proves the *menu's* full surface is covered.
describe('"Turn into" menu — per-style markdown round-trip (#1960)', () => {
  const perStyle: [string, string][] = [
    ['Text (paragraph)', 'plain paragraph text'],
    ['H1', '# Heading one'],
    ['H2', '## Heading two'],
    ['H3', '### Heading three'],
    ['Bullet list', '- bullet item'],
    ['Ordered list', '1. ordered item'],
    ['Quote', '> quoted text'],
    ['Code block', '```\ncode line\n```'],
    ['Code block with language', '```typescript\nconst x = 1\n```'],
    ['Callout', '> [!INFO] callout body'],
    ['Divider', '---'],
  ]
  for (const [name, md] of perStyle) {
    it(`${name} round-trips losslessly`, () => {
      expect(serialize(parse(md))).toBe(md)
    })
  }

  // The same styles, this time carrying inline marks in their body, must also
  // survive untouched (divider is bodyless, so it is excluded here).
  const withMarks: [string, string][] = [
    ['H2 with marks', '## **bold** and *italic*'],
    ['Bullet with marks', '- **bold** item'],
    ['Ordered with marks', '1. *italic* item'],
    ['Quote with marks', '> **strong** quote'],
    ['Callout with marks', '> [!TIP] **important**'],
  ]
  for (const [name, md] of withMarks) {
    it(`${name} round-trips losslessly`, () => {
      expect(serialize(parse(md))).toBe(md)
    })
  }
})

// -- nested lists (sinkListItem) ----------------------------------------------
// Regression for #1513: a list item can legally contain a nested list (its
// content is `paragraph block*`, Tab is bound to sinkListItem). The old flat
// serializer treated the nested list as an unknown inline node and dropped its
// text on blur. The serializer now recurses + indents, and the parser dedents
// the indented block back into the same nested structure.
describe('nested lists (#1513): preserve sinkListItem nesting', () => {
  it('serializes a nested bullet list with indentation', () => {
    const input = doc(
      bulletList(
        listItem(paragraph(text('parent')), bulletList(listItem(paragraph(text('child'))))),
      ),
    )
    expect(serialize(input)).toBe('- parent\n  - child')
  })

  it('serializes three nesting levels', () => {
    const input = doc(
      bulletList(
        listItem(
          paragraph(text('a')),
          bulletList(listItem(paragraph(text('b')), bulletList(listItem(paragraph(text('c')))))),
        ),
      ),
    )
    expect(serialize(input)).toBe('- a\n  - b\n    - c')
  })

  it('does not fire onUnknownNode for a nested list', () => {
    const input = doc(
      bulletList(listItem(paragraph(text('p')), bulletList(listItem(paragraph(text('c')))))),
    )
    const onUnknown = vi.fn()
    serialize(input, onUnknown)
    expect(onUnknown).not.toHaveBeenCalled()
  })

  it('round-trips a 2-level nested bullet list structure (no dropped items)', () => {
    const input = doc(
      bulletList(
        listItem(
          paragraph(text('parent')),
          bulletList(listItem(paragraph(text('child 1'))), listItem(paragraph(text('child 2')))),
        ),
        listItem(paragraph(text('sibling'))),
      ),
    )
    const md = serialize(input)
    expect(md).toBe('- parent\n  - child 1\n  - child 2\n- sibling')
    // The nested children survive the parse back into the same structure.
    expect(parse(md)).toEqual(input)
  })

  it('round-trips a nested ordered list structure', () => {
    const input = doc(
      orderedList(
        listItem(paragraph(text('parent')), orderedList(listItem(paragraph(text('child'))))),
      ),
    )
    const md = serialize(input)
    expect(md).toBe('1. parent\n  1. child')
    expect(parse(md)).toEqual(input)
  })

  it('round-trips a mixed bullet→ordered nesting', () => {
    const input = doc(
      bulletList(
        listItem(
          paragraph(text('parent')),
          orderedList(listItem(paragraph(text('ordered child')))),
        ),
      ),
    )
    const md = serialize(input)
    expect(md).toBe('- parent\n  1. ordered child')
    expect(parse(md)).toEqual(input)
  })

  it('round-trips three levels structurally', () => {
    const input = doc(
      bulletList(
        listItem(
          paragraph(text('a')),
          bulletList(listItem(paragraph(text('b')), bulletList(listItem(paragraph(text('c')))))),
        ),
      ),
    )
    expect(parse(serialize(input))).toEqual(input)
  })
})

// -- #4019: only a WHOLE nest level is nested content -------------------------
// The serializer indents each nesting level by exactly two spaces
// (`LIST_NEST_INDENT`), so that width — not "anything indented at all" — is
// what marks a line as a list item's nested content. The parser used to absorb
// EVERY following line with a non-zero indent, which stole a sibling paragraph
// whose own text merely starts with a space (`- \\` + `\n` + ` a`): the
// paragraph was re-parented into the item, its leading space dedented away, and
// re-emitted at the 2-space nest indent — so serialize→parse→serialize drifted
// from one space to two. The one-space form is the correct one: a top-level
// paragraph ` a` is already a fixpoint on its own (`serialize(parse(' a'))`
// === `' a'`), so the drift is the parser mis-reading it, not the serializer
// mis-indenting it.
describe('list nesting indent (#4019): a sub-level indent is not nested content', () => {
  // The exact CI-reported shape: an item whose text is a single (escaped)
  // backslash, followed by a sibling paragraph starting with one space.
  const escapedBackslashItemThenSpacedParagraph = doc(
    bulletList(listItem(paragraph(text('\\')))),
    paragraph(text(' a')),
  )

  it('serializes the escaped-backslash item + one-space paragraph verbatim', () => {
    expect(serialize(escapedBackslashItemThenSpacedParagraph)).toBe('- \\\\\n a')
  })

  it('re-serializes the one-space form byte-identically (strict fixpoint)', () => {
    const md = serialize(escapedBackslashItemThenSpacedParagraph)
    expect(md).toBe('- \\\\\n a')
    // Was drifting to '- \\\n  a' (two spaces) on the second serialize.
    expect(serialize(parse(md))).toBe('- \\\\\n a')
  })

  it('parses the one-space line as a SIBLING paragraph, leading space intact', () => {
    expect(parse('- \\\\\n a')).toEqual(escapedBackslashItemThenSpacedParagraph)
  })

  it('applies to a plain item and to the ordered marker too', () => {
    for (const md of ['- x\n a', '* x\n a', '1. x\n a']) {
      // `* ` is normalized to `- ` on the way out; compare against the
      // re-serialization of the parse so only the INDENT is under test.
      const first = serialize(parse(md))
      expect(first.split('\n')[1]).toBe(' a')
      expect(serialize(parse(first))).toBe(first)
    }
  })

  it('dedents by one level and drops what is left, so a 3-space line loses it', () => {
    // One level (2) is structure and the third space is indentation too: a
    // nested paragraph carries its OWN leading whitespace escaped (below), so
    // whitespace that arrives raw here can only be the document's.
    expect(parse('- x\n   a')).toEqual(
      doc(bulletList(listItem(paragraph(text('x')), paragraph(text('a'))))),
    )
    expect(serialize(parse('- x\n   a'))).toBe('- x\n  a')
  })

  it('round-trips a nested paragraph that really does start with a space', () => {
    // The other arm of the pair: the space is TEXT, and the escape is what says
    // so. Reddens if the item-child whitespace defuse goes.
    const withSpace = doc(bulletList(listItem(paragraph(text('x')), paragraph(text(' a')))))
    expect(serialize(withSpace)).toBe('- x\n  \\ a')
    expect(parse('- x\n  \\ a')).toEqual(withSpace)
    expect(serialize(parse('- x\n  \\ a'))).toBe('- x\n  \\ a')
  })

  // -- the neighbouring cases that must NOT change ----------------------------

  it('keeps a genuine two-space nested paragraph nested at two spaces', () => {
    expect(parse('- x\n  a')).toEqual(
      doc(bulletList(listItem(paragraph(text('x')), paragraph(text('a'))))),
    )
    expect(serialize(parse('- x\n  a'))).toBe('- x\n  a')
  })

  it('keeps a nested sub-list nested, one level per nesting level', () => {
    expect(serialize(parse('- parent\n  - child'))).toBe('- parent\n  - child')
    expect(serialize(parse('1. parent\n  1. child'))).toBe('1. parent\n  1. child')
    // Deeper nesting strips one level per level, not the block minimum.
    expect(parse('- a\n  - b\n    - c')).toEqual(
      doc(
        bulletList(
          listItem(
            paragraph(text('a')),
            bulletList(listItem(paragraph(text('b')), bulletList(listItem(paragraph(text('c')))))),
          ),
        ),
      ),
    )
    expect(serialize(parse('- a\n  - b\n    - c'))).toBe('- a\n  - b\n    - c')
  })

  it('keeps a hard-break continuation (column 0) inside the item paragraph', () => {
    // The item text ends in an ODD backslash run: the next line is a hard-break
    // continuation, emitted unindented — unaffected by the nesting rule.
    expect(serialize(parse('- \\\\\\\n a'))).toBe('- \\\\\\\n a')
    expect(parse('- \\\\\\\n a')).toEqual(
      doc(bulletList(listItem(paragraph(text('\\'), hardBreak(), text(' a'))))),
    )
  })

  it('treats over-indentation of PLAIN content as indentation, at any depth', () => {
    // Only ONE level is structure for the DEDENT — deeper levels are stripped
    // one recursion at a time, not by the block minimum, which is what let a
    // doc's own 4-space paragraph drift on every pass. What the dedent
    // leaves on a paragraph line is indentation all the same, and is dropped:
    // the escaped form above is how such a paragraph says "space".
    expect(parse('- x\n    a')).toEqual(
      doc(bulletList(listItem(paragraph(text('x')), paragraph(text('a'))))),
    )
    expect(serialize(parse('- x\n    a'))).toBe('- x\n  a')
    // …and one level deeper again.
    expect(parse('- x\n      a')).toEqual(
      doc(bulletList(listItem(paragraph(text('x')), paragraph(text('a'))))),
    )
    expect(serialize(parse('- x\n      a'))).toBe('- x\n  a')
  })
})

// -- #4050: a continuation line's indentation is indentation ------------------
// The four-space continuation line that foreign markdown writes under a list
// item used to import with the two-space residue of the item dedent baked into
// the STORED TEXT (`- item` + `    continued` → `p('  continued')`), so the
// block rendered with two stray leading spaces forever after.
//
// A nested paragraph line therefore keeps NO leading whitespace of its own: the
// serializer escapes the whitespace that is text (`\ `, the same defuse that
// already covered a tab and a paragraph following a list) and the parser drops
// whatever else survives the dedent. The pair only works both ways together —
// without the escape the item's own content loses its leading spaces on the way
// back in, which is the drift #4019 closed.
describe('list continuation indent (#4050): the residue is indentation, not text', () => {
  it('imports a 4-space continuation line with no leading spaces', () => {
    expect(parse('- item\n    continued')).toEqual(
      doc(bulletList(listItem(paragraph(text('item')), paragraph(text('continued'))))),
    )
  })

  // Both arms of the boundary. One space is BELOW the content column, so the
  // line is not the item's content at all: it stays a sibling paragraph and its
  // space is its own text. From two columns up it is nested content,
  // and every extra column is indentation whatever its width.
  it('keeps a 1-space line a sibling paragraph, space intact', () => {
    expect(parse('- item\n continued')).toEqual(
      doc(bulletList(listItem(paragraph(text('item')))), paragraph(text(' continued'))),
    )
  })

  it.each([['  '], ['   '], ['    '], ['      '], ['\t'], ['  \t']])(
    'strips a %j indent from the nested paragraph',
    (indent) => {
      expect(parse(`- item\n${indent}continued`)).toEqual(
        doc(bulletList(listItem(paragraph(text('item')), paragraph(text('continued'))))),
      )
    },
  )

  it('normalizes the foreign form once and is a fixpoint after', () => {
    const once = serialize(parse('- item\n    continued'))
    expect(once).toBe('- item\n  continued')
    expect(serialize(parse(once))).toBe(once)
  })

  // Every line of the nested paragraph, not just its first: a hard break makes
  // one paragraph span several lines and the parser measures each of them.
  it('applies to a hard-break continuation line of a nested paragraph', () => {
    const withSpace = doc(
      bulletList(listItem(paragraph(text('x')), paragraph(text('a'), hardBreak(), text(' b')))),
    )
    expect(serialize(withSpace)).toBe('- x\n  a\n  \\ b')
    expect(parse('- x\n  a\n  \\ b')).toEqual(withSpace)
    // The legacy marker spelling of the same break still reads back.
    expect(parse('- x\n  a\\\n  \\ b')).toEqual(withSpace)
    expect(parse('- x\n  a\\\n     b')).toEqual(
      doc(bulletList(listItem(paragraph(text('x')), paragraph(text('a'), hardBreak(), text('b'))))),
    )
  })

  // The rule is the PARAGRAPH production's, so a nested fence's content — which
  // is content, not indentation, and cannot carry an escape — is untouched.
  it('leaves the indentation inside an item-nested code block alone', () => {
    const input = doc(
      bulletList(listItem(paragraph(text('item')), codeBlock('if x:\n    return 1', 'py'))),
    )
    const md = serialize(input)
    expect(md).toBe('- item\n  ```py\n  if x:\n      return 1\n  ```')
    expect(parse(md)).toEqual(input)
  })
})

// -- #4019 part 2: CommonMark's 3-space marker tolerance ----------------------
// Dedenting a nested block by exactly one content column (above) leaves the
// residue of a FOREIGN indent in place: markdown nested at the classic four
// spaces arrives at the recursive parse as `  - child`. CommonMark allows up to
// three spaces before a block marker (a fourth starts an indented code block),
// so that residue is still a list marker — without the tolerance a 4-space
// import degrades into literal paragraph text, which is a worse corruption than
// the drift #4019 fixed. `MAX_MARKER_INDENT` (markdown-parse/vocab.ts) is the
// parser side; `serializeParagraph`'s `^( *)- ` / `^( *)(\d+)\. ` escapes are
// the serializer side that keeps the round trip closed. Those escapes are
// deliberately UNBOUNDED, i.e. strictly wider than the parser's `{0,3}`
// tolerance: a paragraph nested in a list item is emitted indented and
// re-parsed dedented by the item's content column, so an indent too deep to be
// a marker on the way out lands inside the tolerance on the way back in. Do
// NOT "restore" a `{0,3}` bound on the escape side — that narrower form IS the
// second bug this section pins, and the `'  \\- x'` cases below assert the
// wider one.
describe('list marker indent tolerance (#4019): CommonMark 0-3 spaces', () => {
  it('reads a 4-space-nested bullet import as a real sub-list', () => {
    expect(parse('- parent\n    - child')).toEqual(
      doc(
        bulletList(
          listItem(paragraph(text('parent')), bulletList(listItem(paragraph(text('child'))))),
        ),
      ),
    )
    // …normalized to the canonical one-level indent, and stable thereafter.
    expect(serialize(parse('- parent\n    - child'))).toBe('- parent\n  - child')
    expect(serialize(parse('- parent\n  - child'))).toBe('- parent\n  - child')
  })

  it('reads a 4-space-nested ordered import as a real sub-list', () => {
    expect(parse('1. parent\n    1. child')).toEqual(
      doc(
        orderedList(
          listItem(paragraph(text('parent')), orderedList(listItem(paragraph(text('child'))))),
        ),
      ),
    )
    expect(serialize(parse('1. parent\n    1. child'))).toBe('1. parent\n  1. child')
  })

  it('reads a 4-space-nested task import as a real nested task', () => {
    expect(parse('- parent\n    - [ ] child')).toEqual(
      doc(bulletList(listItem(paragraph(text('parent')), task('TODO', text('child'))))),
    )
  })

  it('keeps siblings of an over-indented sub-list as siblings, not grandchildren', () => {
    // The content column is measured from the ITEM's own marker: `  - c2` is
    // not "deeper than" `  - c1`, it is its sibling.
    expect(parse('- parent\n    - c1\n    - c2')).toEqual(
      doc(
        bulletList(
          listItem(
            paragraph(text('parent')),
            bulletList(listItem(paragraph(text('c1'))), listItem(paragraph(text('c2')))),
          ),
        ),
      ),
    )
  })

  it('reads an 8-space (two whole levels) import as two nesting levels', () => {
    expect(parse('- a\n    - b\n        - c')).toEqual(
      doc(
        bulletList(
          listItem(
            paragraph(text('a')),
            bulletList(listItem(paragraph(text('b')), bulletList(listItem(paragraph(text('c')))))),
          ),
        ),
      ),
    )
  })

  // -- the boundary itself: 0-3 spaces are a marker, 4 is not -----------------
  // Driven off `MAX_MARKER_INDENT` rather than a literal 3/4, so these cases
  // assert that ALL FOUR marker productions agree with the constant — the
  // property that used to be at risk when each production spelled `{0,3}` for
  // itself. They no longer pin the VALUE: the four productions are now built
  // from `MARKER_INDENT_SRC`, so moving the constant moves the whole family and
  // these relative cases follow it. The literal-value assertion directly below
  // is what pins 3 to CommonMark's rule; keep both.
  it('the tolerated indent is CommonMark’s three spaces', () => {
    // A fourth space is indented-code territory, which is why 3 and not 4 (or
    // 2) is the right number. Deliberately a LITERAL: it is the one place the
    // value is asserted rather than derived.
    expect(MAX_MARKER_INDENT).toBe(3)
  })

  const TOLERATED_INDENTS = Array.from({ length: MAX_MARKER_INDENT + 1 }, (_, n) => n)

  it.each(TOLERATED_INDENTS)('a bullet marker indented by %i spaces starts a list', (n) => {
    expect(parse(`${' '.repeat(n)}- x`)).toEqual(doc(bulletList(listItem(paragraph(text('x'))))))
  })

  it.each(TOLERATED_INDENTS)('an ordered marker indented by %i spaces starts a list', (n) => {
    expect(parse(`${' '.repeat(n)}1. x`)).toEqual(doc(orderedList(listItem(paragraph(text('x'))))))
  })

  it.each(TOLERATED_INDENTS)('a task marker indented by %i spaces starts a task', (n) => {
    expect(parse(`${' '.repeat(n)}- [ ] x`)).toEqual(doc(task('TODO', text('x'))))
  })

  it.each(['- x', '1. x', '- [ ] x'])(
    'one space past MAX_MARKER_INDENT is no longer a marker: %s stays a paragraph',
    (line) => {
      const pad = ' '.repeat(MAX_MARKER_INDENT + 1)
      expect(parse(`${pad}${line}`)).toEqual(doc(paragraph(text(`${pad}${line}`))))
    },
  )

  // -- the serializer side of the tolerance -----------------------------------

  it('escapes an indented leading marker so a paragraph cannot re-parse as a list', () => {
    // Without the widened escape these would round-trip INTO lists now that the
    // parser tolerates the indent — the exact drift #4019 is about.
    const bullet = doc(paragraph(text('  - x')))
    expect(serialize(bullet)).toBe('  \\- x')
    expect(parse(serialize(bullet))).toEqual(bullet)
    expect(serialize(parse(serialize(bullet)))).toBe(serialize(bullet))

    const ordered = doc(paragraph(text('   1. x')))
    expect(serialize(ordered)).toBe('   1\\. x')
    expect(parse(serialize(ordered))).toEqual(ordered)
    expect(serialize(parse(serialize(ordered)))).toBe(serialize(ordered))

    const taskish = doc(paragraph(text(' - [ ] x')))
    expect(serialize(taskish)).toBe(' \\- \\[ \\] x')
    expect(parse(serialize(taskish))).toEqual(taskish)
  })

  it('escapes a leading marker at ANY indent, because a dedent can create one', () => {
    // Five spaces is beyond the parser's tolerance as written — but a paragraph
    // nested in a list item is emitted indented and re-parsed DEDENTED by the
    // item's content column, which lands it back inside the tolerance. So the
    // escape must be wider than the tolerance. Found by fuzzing: the doc below
    // drifted from `     - \[x\] a` to `  - \[x\] a` when the escape stopped at
    // three spaces.
    const alone = doc(paragraph(text('     - [x] a')))
    expect(serialize(alone)).toBe('     \\- \\[x\\] a')
    expect(parse(serialize(alone))).toEqual(alone)

    const afterList = doc(
      bulletList(listItem(paragraph(text('a')))),
      paragraph(text('     - [x] a')),
    )
    const md = serialize(afterList)
    // The leading `\` is the #4071/#4076 indent defuse — five spaces is a whole
    // nest level and more, so without it the SIBLING paragraph re-parses as the
    // item's nested content (dedented to three spaces, which is exactly why the
    // marker escape has to be wider than the tolerance). With the defuse the
    // marker escape and the sibling-ness are both preserved.
    expect(md).toBe('- a\n\\     \\- \\[x\\] a')
    expect(parse(md)).toEqual(afterList)
    expect(serialize(parse(md))).toBe(md)
  })

  it('still reads an UNESCAPED 4-space marker line as plain text (import side)', () => {
    // The escape above is our own output; a foreign line indented four spaces
    // is not a marker (CommonMark: indented-code territory), so it imports as
    // paragraph text — and then serializes escaped, which is stable.
    expect(parse('    - x')).toEqual(doc(paragraph(text('    - x'))))
    expect(serialize(parse('    - x'))).toBe('    \\- x')
    expect(serialize(parse('    \\- x'))).toBe('    \\- x')
  })

  // -- DELIBERATE behaviour change vs the pre-#4019 parser --------------------
  // A single nesting step of SIX spaces or more (from a marker at column 0) no
  // longer imports as a sub-list. It used to: the old parser dedented a nested
  // block by the block's own MINIMUM indent, which drove any indent whatsoever
  // back to column 0 and made every over-indented line a marker again. That is
  // the same rule whose whitespace-eating half caused #4019, so it went; with
  // the content-column dedent, six spaces leaves a four-space residue, and four
  // spaces is past `MAX_MARKER_INDENT`. The residue itself is then dropped as
  // the indentation it is, rather than kept as text.
  //
  // CommonMark agrees with the new reading, which is why the change is kept
  // rather than papered over by widening the tolerance: `- parent` puts its
  // content column at 2, so a child at column 6 sits 4+ columns past it — that
  // is indented-code territory (CommonMark §5.2 "list items", §4.4 "indented
  // code blocks"), not a sub-list. The pre-#4019 parser was wrong here.
  //
  // The cost is real and is why this is pinned rather than left implicit: this
  // silently converts already-pasted content, and EIGHT spaces is exactly what
  // a foreign tool emits when it expands a tab. The conversion is one-way but
  // stable — the text imports as a paragraph, exports with the marker escaped,
  // and is a fixpoint from then on, so it degrades once and never drifts.
  // Do not "fix" this back by widening `MAX_MARKER_INDENT`: that would reopen
  // the serializer/parser disagreement #4019 closed. See
  // docs/architecture/list-ergonomics.md § Markdown round-trip, requirement 3.
  it.each([6, 8])(
    'a %i-space single nesting step imports as paragraph text, not a sub-list',
    (n) => {
      const md = `- parent\n${' '.repeat(n)}- child`
      // The residue after one content column (2) is `n - 2` spaces, which is
      // past the tolerance — so the line is nested content, not a marker, and
      // the residue is the foreign document's indentation: dropped, not stored
      // as text.
      expect(parse(md)).toEqual(
        doc(bulletList(listItem(paragraph(text('parent')), paragraph(text('- child'))))),
      )
      // Exported with the marker escaped at the nest indent, and stable after.
      const out = '- parent\n  \\- child'
      expect(serialize(parse(md))).toBe(out)
      expect(serialize(parse(out))).toBe(out)
    },
  )

  it('applies the same 6-space cutoff to the ordered and task markers', () => {
    expect(parse('1. parent\n      1. child')).toEqual(
      doc(orderedList(listItem(paragraph(text('parent')), paragraph(text('1. child'))))),
    )
    expect(serialize(parse('1. parent\n      1. child'))).toBe('1. parent\n  1\\. child')

    expect(parse('- parent\n      - [ ] child')).toEqual(
      doc(bulletList(listItem(paragraph(text('parent')), paragraph(text('- [ ] child'))))),
    )
    expect(serialize(parse('- parent\n      - [ ] child'))).toBe('- parent\n  \\- \\[ \\] child')
  })

  it('keeps FIVE spaces — the last indent inside the tolerance — a real sub-list', () => {
    // The cutoff is exactly `LIST_NEST_INDENT.length + MAX_MARKER_INDENT` = 5,
    // so five still nests and six does not. Pinning both sides of the boundary
    // means a change to either constant shows up here.
    expect(parse('- parent\n     - child')).toEqual(
      doc(
        bulletList(
          listItem(paragraph(text('parent')), bulletList(listItem(paragraph(text('child'))))),
        ),
      ),
    )
    expect(serialize(parse('- parent\n     - child'))).toBe('- parent\n  - child')
  })
})

// -- mark coalescing (bold-inside-italic) -------------------------------------
// These test the fix for the data-loss bug where the serializer wrapped each
// TextNode independently, creating ambiguous delimiter sequences.
// These tests cover the bold-inside-italic mark merging fix.

describe('mark coalescing: nested marks across adjacent text nodes', () => {
  it('italic(a)+boldItalic(b)+italic(c) → *a**b**c*', () => {
    const input = doc(paragraph(italic('a'), boldItalic('b'), italic('c')))
    const md = serialize(input)
    expect(md).toBe('*a**b**c*')
    // Round-trip: parse should recover the original structure
    expect(parse(md)).toEqual(input)
  })

  it('bold(a)+boldItalic(b)+bold(c) → **a*b*c**', () => {
    const input = doc(paragraph(bold('a'), boldItalic('b'), bold('c')))
    const md = serialize(input)
    expect(md).toBe('**a*b*c**')
    expect(parse(md)).toEqual(input)
  })

  it('italic(a)+boldItalic(b) → *a**b***', () => {
    const input = doc(paragraph(italic('a'), boldItalic('b')))
    const md = serialize(input)
    expect(md).toBe('*a**b***')
    expect(parse(md)).toEqual(input)
  })

  it('boldItalic(a)+italic(b) → ***a**b*', () => {
    const input = doc(paragraph(boldItalic('a'), italic('b')))
    const md = serialize(input)
    expect(md).toBe('***a**b*')
    expect(parse(md)).toEqual(input)
  })

  it('boldItalic(a)+bold(b) → ***a*b**', () => {
    const input = doc(paragraph(boldItalic('a'), bold('b')))
    const md = serialize(input)
    expect(md).toBe('***a*b**')
    expect(parse(md)).toEqual(input)
  })

  it('bold(a)+boldItalic(b) → **a*b***', () => {
    const input = doc(paragraph(bold('a'), boldItalic('b')))
    const md = serialize(input)
    expect(md).toBe('**a*b***')
    expect(parse(md)).toEqual(input)
  })

  it('round-trip stability: serialize→parse→serialize is idempotent', () => {
    const input = doc(paragraph(italic('a'), boldItalic('b'), italic('c')))
    const md1 = serialize(input)
    const md2 = serialize(parse(md1))
    expect(md2).toBe(md1)
    // Third pass for extra confidence
    const md3 = serialize(parse(md2))
    expect(md3).toBe(md1)
  })

  it('a lone **** in a heading round-trips as literal stars (#5160 N9: the run cannot open)', () => {
    const md1 = serialize(parse('# ****'))
    expect(md1).toBe('# \\*\\*\\*\\*')
    const md2 = serialize(parse(md1))
    expect(md2).toBe(md1)
  })

  it('three-segment bold-inside-italic with longer text', () => {
    const input = doc(paragraph(italic('hello '), boldItalic('world'), italic(' end')))
    const md = serialize(input)
    expect(md).toBe('*hello **world** end*')
    expect(parse(md)).toEqual(input)
  })

  it('italic→bold transition (no shared marks)', () => {
    const input = doc(paragraph(italic('a'), bold('b')))
    const md = serialize(input)
    expect(md).toBe('*a***b**')
    expect(parse(md)).toEqual(input)
  })

  it('bold→italic transition (no shared marks)', () => {
    const input = doc(paragraph(bold('a'), italic('b')))
    const md = serialize(input)
    expect(md).toBe('**a***b*')
    expect(parse(md)).toEqual(input)
  })
})

// -- external links -----------------------------------------------------------

describe('external links', () => {
  describe('serialize', () => {
    it('simple link', () => {
      expect(serialize(doc(paragraph(linked('click here', 'https://example.com'))))).toBe(
        '[click here](https://example.com)',
      )
    })

    it('link with surrounding text', () => {
      expect(
        serialize(
          doc(
            paragraph(text('see '), linked('this page', 'https://example.com'), text(' for more')),
          ),
        ),
      ).toBe('see [this page](https://example.com) for more')
    })

    it('link at start of paragraph', () => {
      expect(serialize(doc(paragraph(linked('start', 'https://a.com'), text(' rest'))))).toBe(
        '[start](https://a.com) rest',
      )
    })

    it('link at end of paragraph', () => {
      expect(serialize(doc(paragraph(text('before '), linked('end', 'https://b.com'))))).toBe(
        'before [end](https://b.com)',
      )
    })

    it('bold text inside link', () => {
      const node: TextNode = {
        type: 'text',
        text: 'bold link',
        marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://x.com' } }],
      }
      expect(serialize(doc(paragraph(node)))).toBe('[**bold link**](https://x.com)')
    })

    it('italic text inside link', () => {
      const node: TextNode = {
        type: 'text',
        text: 'italic link',
        marks: [{ type: 'italic' }, { type: 'link', attrs: { href: 'https://x.com' } }],
      }
      expect(serialize(doc(paragraph(node)))).toBe('[*italic link*](https://x.com)')
    })

    it('code text inside link', () => {
      const node: TextNode = {
        type: 'text',
        text: 'code',
        marks: [{ type: 'code' }, { type: 'link', attrs: { href: 'https://x.com' } }],
      }
      expect(serialize(doc(paragraph(node)))).toBe('[`code`](https://x.com)')
    })

    it('multiple links in one paragraph', () => {
      expect(
        serialize(
          doc(
            paragraph(
              linked('first', 'https://a.com'),
              text(' and '),
              linked('second', 'https://b.com'),
            ),
          ),
        ),
      ).toBe('[first](https://a.com) and [second](https://b.com)')
    })

    it('consecutive links (no separator)', () => {
      expect(
        serialize(doc(paragraph(linked('a', 'https://a.com'), linked('b', 'https://b.com')))),
      ).toBe('[a](https://a.com)[b](https://b.com)')
    })

    it('link with balanced parentheses in URL (no escaping needed)', () => {
      expect(
        serialize(
          doc(paragraph(linked('wiki', 'https://en.wikipedia.org/wiki/Link_(disambiguation)'))),
        ),
      ).toBe('[wiki](https://en.wikipedia.org/wiki/Link_(disambiguation))')
    })

    it('link with unbalanced ) in URL escapes it (#710-6: backslash, not %29)', () => {
      expect(serialize(doc(paragraph(linked('broken', 'https://x.com/foo)bar'))))).toBe(
        '[broken](https://x.com/foo\\)bar)',
      )
    })

    it('emits a bare URL (not [url](url)) when link text === href (#1441)', () => {
      expect(serialize(doc(paragraph(linked('https://example.com', 'https://example.com'))))).toBe(
        'https://example.com',
      )
    })

    it('keeps [url](url) when text === href but the URL is NOT bare-autolinkable', () => {
      // A space in the href means a bare emit would not re-link as one unit, so
      // the explicit `[url](url)` form is kept. The display text's embedded URL
      // is defused (`\:`) so it does not nest-autolink when the display text is
      // re-parsed.
      expect(serialize(doc(paragraph(linked('https://x.com a', 'https://x.com a'))))).toBe(
        '[https\\://x.com a](https://x.com a)',
      )
    })

    it('demotes a bare autolink to [url](url) when the following text would glue into the href (#2385)', () => {
      // `)`, `#` and `[` are legal URL-body characters, so a bare
      // `https://example.com` immediately followed by `)#[[ULID]]` reparses
      // as one long link — the emission must fall back to the explicit form.
      expect(
        serialize(
          doc(
            paragraph(
              linked('https://example.com', 'https://example.com'),
              text(')#'),
              blockLink('00000000000000000000000000'),
            ),
          ),
        ),
      ).toBe('[https\\://example.com](https://example.com))#[[00000000000000000000000000]]')
    })

    it('demotes a bare autolink directly abutting a block_link token (#2385)', () => {
      // `[[…]]` glues onto a bare URL (only the trailing `]]` would be
      // trimmed back off, leaving `[[ULID` inside the href).
      expect(
        serialize(
          doc(
            paragraph(
              linked('https://example.com', 'https://example.com'),
              blockLink('00000000000000000000000000'),
            ),
          ),
        ),
      ).toBe('[https\\://example.com](https://example.com)[[00000000000000000000000000]]')
    })

    it('keeps the bare form for safe followers: space, end-of-text, trimmed punctuation (#2385)', () => {
      expect(
        serialize(doc(paragraph(linked('https://example.com', 'https://example.com'), text(' x')))),
      ).toBe('https://example.com x')
      // A trailing `.` is trimmed back off the href by the scanner, so the
      // bare form still reparses to exactly the same link — no bloat.
      expect(
        serialize(doc(paragraph(linked('https://example.com', 'https://example.com'), text('.')))),
      ).toBe('https://example.com.')
    })

    it('fast-check #2385 counterexample round-trips idempotently', () => {
      // Seed -210416962 counterexample from the property test: the first
      // serialize used to emit `…(https://example.com)#[[ULID]]`, whose
      // reparse glued `)#[[ULID` into the autolink href, so the second
      // serialize escaped the orphaned `]]`.
      const input = '\\\\\\[link](https://example.com)\\#[[00000000000000000000000000]]'
      const once = serialize(parse(input))
      const twice = serialize(parse(once))
      expect(twice).toBe(once)
      expect(parse(twice)).toEqual(parse(once))
    })

    it('does NOT autolink a bare URL that lives in PLAIN (unlinked) text (#1441)', () => {
      // No link mark → must round-trip as literal text, defused so the next
      // parse does not autolink it (scheme colon escaped as `\:`).
      expect(serialize(doc(paragraph(text('https://example.com'))))).toBe('https\\://example.com')
      expect(parse('https\\://example.com')).toEqual(doc(paragraph(text('https://example.com'))))
    })

    it('link adjacent to block_link token', () => {
      expect(
        serialize(
          doc(
            paragraph(
              linked('ext', 'https://x.com'),
              text(' '),
              blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'),
            ),
          ),
        ),
      ).toBe('[ext](https://x.com) [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]')
    })

    it('multi-node link (same href grouped)', () => {
      const plain = linked('hello ', 'https://x.com')
      const boldNode: TextNode = {
        type: 'text',
        text: 'world',
        marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://x.com' } }],
      }
      expect(serialize(doc(paragraph(plain, boldNode)))).toBe('[hello **world**](https://x.com)')
    })
  })

  describe('parse', () => {
    it('simple link', () => {
      expect(parse('[click here](https://example.com)')).toEqual(
        doc(paragraph(linked('click here', 'https://example.com'))),
      )
    })

    it('link with surrounding text', () => {
      expect(parse('see [this page](https://example.com) for more')).toEqual(
        doc(paragraph(text('see '), linked('this page', 'https://example.com'), text(' for more'))),
      )
    })

    it('link at start of paragraph', () => {
      expect(parse('[start](https://a.com) rest')).toEqual(
        doc(paragraph(linked('start', 'https://a.com'), text(' rest'))),
      )
    })

    it('link at end of paragraph', () => {
      expect(parse('before [end](https://b.com)')).toEqual(
        doc(paragraph(text('before '), linked('end', 'https://b.com'))),
      )
    })

    it('bold text inside link', () => {
      expect(parse('[**bold link**](https://x.com)')).toEqual(
        doc(
          paragraph({
            type: 'text',
            text: 'bold link',
            marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://x.com' } }],
          }),
        ),
      )
    })

    it('italic text inside link', () => {
      expect(parse('[*italic link*](https://x.com)')).toEqual(
        doc(
          paragraph({
            type: 'text',
            text: 'italic link',
            marks: [{ type: 'italic' }, { type: 'link', attrs: { href: 'https://x.com' } }],
          }),
        ),
      )
    })

    it('code text inside link', () => {
      expect(parse('[`code`](https://x.com)')).toEqual(
        doc(
          paragraph({
            type: 'text',
            text: 'code',
            marks: [{ type: 'code' }, { type: 'link', attrs: { href: 'https://x.com' } }],
          }),
        ),
      )
    })

    it('multiple links in one paragraph', () => {
      expect(parse('[first](https://a.com) and [second](https://b.com)')).toEqual(
        doc(
          paragraph(
            linked('first', 'https://a.com'),
            text(' and '),
            linked('second', 'https://b.com'),
          ),
        ),
      )
    })

    it('consecutive links (no separator)', () => {
      expect(parse('[a](https://a.com)[b](https://b.com)')).toEqual(
        doc(paragraph(linked('a', 'https://a.com'), linked('b', 'https://b.com'))),
      )
    })

    it('escaped [ is not a link start', () => {
      expect(parse('a \\[not a link](url) b')).toEqual(
        doc(paragraph(text('a [not a link](url) b'))),
      )
    })

    it('incomplete link (no closing paren) autolinks the bare URL (#1441)', () => {
      // `[no close paren](` is not valid link syntax, so the trailing
      // `https://x.com` is a bare URL in text and is autolinked.
      expect(parse('[no close paren](https://x.com')).toEqual(
        doc(paragraph(text('[no close paren]('), linked('https://x.com', 'https://x.com'))),
      )
    })

    it('[ without ]( is plain text', () => {
      expect(parse('[just brackets]')).toEqual(doc(paragraph(text('[just brackets]'))))
    })

    it('[text] without (url) is plain text', () => {
      expect(parse('[text] not a link')).toEqual(doc(paragraph(text('[text] not a link'))))
    })

    it('empty display text uses URL as text', () => {
      expect(parse('[](https://x.com)')).toEqual(
        doc(paragraph(linked('https://x.com', 'https://x.com'))),
      )
    })

    it('link does not interfere with [[ block_link', () => {
      expect(parse('[[01ARZ3NDEKTSV4RRFFQ69G5FAV]]')).toEqual(
        doc(paragraph(blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'))),
      )
    })

    it('link adjacent to block_link token', () => {
      expect(parse('[ext](https://x.com) [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]')).toEqual(
        doc(
          paragraph(
            linked('ext', 'https://x.com'),
            text(' '),
            blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'),
          ),
        ),
      )
    })

    it('link inside bold context', () => {
      expect(parse('**[link](https://x.com)**')).toEqual(
        doc(
          paragraph({
            type: 'text',
            text: 'link',
            marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://x.com' } }],
          }),
        ),
      )
    })

    it('URL with parentheses (depth tracking)', () => {
      expect(parse('[wiki](https://en.wikipedia.org/wiki/Link_(disambiguation))')).toEqual(
        doc(paragraph(linked('wiki', 'https://en.wikipedia.org/wiki/Link_(disambiguation)'))),
      )
    })
  })

  describe('round-trip', () => {
    const cases: [string, string][] = [
      ['simple link', '[click here](https://example.com)'],
      ['link with text', 'see [this page](https://a.com) for more'],
      ['link at start', '[start](https://a.com) rest'],
      ['link at end', 'before [end](https://b.com)'],
      ['bold inside link', '[**bold**](https://x.com)'],
      ['italic inside link', '[*italic*](https://x.com)'],
      ['code inside link', '[`code`](https://x.com)'],
      ['multiple links', '[a](https://a.com) and [b](https://b.com)'],
      ['consecutive links', '[a](https://a.com)[b](https://b.com)'],
      ['link with tokens', '[ext](https://x.com) [[01ARZ3NDEKTSV4RRFFQ69G5FAV]]'],
      ['link with balanced parens', '[wiki](https://en.wikipedia.org/wiki/Link_(disambiguation))'],
      ['link with unbalanced paren', '[x](https://x.com/foo%29bar)'],
      ['escaped bracket', 'a \\[ b'],
      ['escaped close bracket', 'a \\] b'],
    ]

    for (const [name, input] of cases) {
      it(name, () => {
        expect(serialize(parse(input))).toBe(input)
      })
    }
  })

  describe('brackets and parens inside link label', () => {
    // Serialize: text with special chars in the label gets escaped properly
    // Round-trip: serialize → parse → serialize must be idempotent

    it('serialize: single [ in label is escaped', () => {
      expect(serialize(doc(paragraph(linked('a [ b', 'https://x.com'))))).toBe(
        '[a \\[ b](https://x.com)',
      )
    })

    it('serialize: single ] in label is escaped', () => {
      expect(serialize(doc(paragraph(linked('a ] b', 'https://x.com'))))).toBe(
        '[a \\] b](https://x.com)',
      )
    })

    it('serialize: balanced [] pair in label', () => {
      expect(serialize(doc(paragraph(linked('a [b] c', 'https://x.com'))))).toBe(
        '[a \\[b\\] c](https://x.com)',
      )
    })

    it('serialize: parens in label (not escaped)', () => {
      expect(serialize(doc(paragraph(linked('hello (world)', 'https://x.com'))))).toBe(
        '[hello (world)](https://x.com)',
      )
    })

    it('serialize: ]( sequence in label is escaped', () => {
      expect(serialize(doc(paragraph(linked('a ]( b', 'https://x.com'))))).toBe(
        '[a \\]( b](https://x.com)',
      )
    })

    it('serialize: mixed []() in label', () => {
      expect(serialize(doc(paragraph(linked('x [y] and (z)', 'https://x.com'))))).toBe(
        '[x \\[y\\] and (z)](https://x.com)',
      )
    })

    it('serialize: multiple unbalanced ] in label', () => {
      expect(serialize(doc(paragraph(linked(']]]', 'https://x.com'))))).toBe(
        '[\\]\\]\\]](https://x.com)',
      )
    })

    it('serialize: multiple unbalanced [ in label', () => {
      expect(serialize(doc(paragraph(linked('[[[', 'https://x.com'))))).toBe(
        '[\\[\\[\\[](https://x.com)',
      )
    })

    it('serialize: unbalanced parens in label', () => {
      expect(serialize(doc(paragraph(linked(')))(((', 'https://x.com'))))).toBe(
        '[)))(((](https://x.com)',
      )
    })

    // Parse: escaped brackets in label are unescaped correctly
    it('parse: escaped [ in label', () => {
      expect(parse('[a \\[ b](https://x.com)')).toEqual(
        doc(paragraph(linked('a [ b', 'https://x.com'))),
      )
    })

    it('parse: escaped ] in label', () => {
      expect(parse('[a \\] b](https://x.com)')).toEqual(
        doc(paragraph(linked('a ] b', 'https://x.com'))),
      )
    })

    it('parse: escaped ]( in label does not split link', () => {
      expect(parse('[a \\]( b](https://x.com)')).toEqual(
        doc(paragraph(linked('a ]( b', 'https://x.com'))),
      )
    })

    it('parse: multiple escaped brackets in label', () => {
      expect(parse('[\\[\\]\\[\\]](https://x.com)')).toEqual(
        doc(paragraph(linked('[][]', 'https://x.com'))),
      )
    })

    it('parse: parens in label are literal (no escaping needed)', () => {
      expect(parse('[hello (world)](https://x.com)')).toEqual(
        doc(paragraph(linked('hello (world)', 'https://x.com'))),
      )
    })

    // Round-trip: serialize(parse(s)) === s for all these edge cases
    const roundTripCases: [string, string][] = [
      ['[ in label', '[a \\[ b](https://x.com)'],
      ['] in label', '[a \\] b](https://x.com)'],
      ['balanced [] in label', '[a \\[b\\] c](https://x.com)'],
      ['parens in label', '[hello (world)](https://x.com)'],
      [']( in label', '[a \\]( b](https://x.com)'],
      ['mixed []() in label', '[x \\[y\\] and (z)](https://x.com)'],
      ['multiple ] in label', '[\\]\\]\\]](https://x.com)'],
      ['multiple [ in label', '[\\[\\[\\[](https://x.com)'],
      ['unbalanced parens in label', '[)))(((](https://x.com)'],
      ['empty brackets in label', '[\\[\\]](https://x.com)'],
      ['] [ ]( ) mixed in label', '[\\] \\[ \\]( )](https://x.com)'],
    ]

    for (const [name, input] of roundTripCases) {
      it(`round-trip: ${name}`, () => {
        expect(serialize(parse(input))).toBe(input)
      })
    }
  })
})

// -- headings -----------------------------------------------------------------

describe('headings', () => {
  it('parses # heading', () => {
    expect(parse('# Hello')).toEqual(doc(heading(1, text('Hello'))))
  })

  it('parses ## through ###### heading levels', () => {
    for (let level = 2; level <= 6; level++) {
      const prefix = '#'.repeat(level)
      expect(parse(`${prefix} Level ${level}`)).toEqual(doc(heading(level, text(`Level ${level}`))))
    }
  })

  it('parses heading with inline marks', () => {
    expect(parse('## **bold** heading')).toEqual(doc(heading(2, bold('bold'), text(' heading'))))
  })

  it('serializes heading level 1', () => {
    expect(serialize(doc(heading(1, text('Title'))))).toBe('# Title')
  })

  it('serializes heading level 3', () => {
    expect(serialize(doc(heading(3, text('Section'))))).toBe('### Section')
  })

  it('round-trips heading with marks', () => {
    const md = '## **bold** *italic*'
    expect(serialize(parse(md))).toBe(md)
  })

  it('heading followed by paragraph', () => {
    const md = '# Title\nSome text'
    const result = parse(md)
    expect(result.content).toHaveLength(2)
    expect(result.content?.[0]?.type).toBe('heading')
    expect(result.content?.[1]?.type).toBe('paragraph')
  })

  it('empty heading', () => {
    expect(serialize(doc(heading(1)))).toBe('# ')
  })
})

// -- code blocks --------------------------------------------------------------

describe('code blocks', () => {
  it('parses fenced code block', () => {
    const md = '```\nconsole.log("hi")\n```'
    expect(parse(md)).toEqual(doc(codeBlock('console.log("hi")')))
  })

  it('parses multi-line code block', () => {
    const md = '```\nline1\nline2\nline3\n```'
    expect(parse(md)).toEqual(doc(codeBlock('line1\nline2\nline3')))
  })

  it('serializes code block', () => {
    expect(serialize(doc(codeBlock('const x = 1')))).toBe('```\nconst x = 1\n```')
  })

  it('round-trips code block', () => {
    const md = '```\nfunction hello() {\n  return "world"\n}\n```'
    expect(serialize(parse(md))).toBe(md)
  })

  it('empty code block', () => {
    const md = '```\n```'
    expect(parse(md)).toEqual(doc(codeBlock('')))
  })

  it('code block with heading and paragraph', () => {
    const md = '# Title\n```\ncode\n```\nAfter'
    const result = parse(md)
    expect(result.content).toHaveLength(3)
    expect(result.content?.[0]?.type).toBe('heading')
    expect(result.content?.[1]?.type).toBe('codeBlock')
    expect(result.content?.[2]?.type).toBe('paragraph')
  })

  it('a code fence keeps its whole info string, spaces and punctuation included (#6277 C3)', () => {
    const md = '```not a language!\nconsole.log("hi")\n```'
    const result = parse(md)
    expect(result.content).toHaveLength(1)
    const block = result.content?.[0]
    expect(block?.type).toBe('codeBlock')
    expect((block as { attrs?: { language?: string } }).attrs?.language).toBe('not a language!')
  })

  it('valid code block language is preserved', () => {
    const md = '```typescript\nconst x = 1\n```'
    const result = parse(md)
    const block = result.content?.[0]
    expect(block?.type).toBe('codeBlock')
    expect((block as { attrs?: { language?: string } }).attrs?.language).toBe('typescript')
  })

  // -- #1438 mermaid fence ----------------------------------------------------

  it('parses a ```mermaid fence to a codeBlock(language=mermaid) with the raw source', () => {
    const md = '```mermaid\ngraph TD\n  A-->B\n```'
    expect(parse(md)).toEqual(doc(codeBlock('graph TD\n  A-->B', 'mermaid')))
  })

  it('serializes a mermaid code block back to a ```mermaid fence', () => {
    expect(serialize(doc(codeBlock('graph TD\n  A-->B', 'mermaid')))).toBe(
      '```mermaid\ngraph TD\n  A-->B\n```',
    )
  })

  it('round-trips a ```mermaid fence losslessly (#1438)', () => {
    const md = '```mermaid\nsequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Hello\n```'
    expect(serialize(parse(md))).toBe(md)
    // parse → serialize → parse is a fixed point too.
    expect(parse(serialize(parse(md)))).toEqual(parse(md))
  })

  it('leaves a non-mermaid (```js) code block unaffected by the mermaid path', () => {
    const md = '```js\nconst a = 1\n```'
    const result = parse(md)
    expect(result).toEqual(doc(codeBlock('const a = 1', 'js')))
    expect(serialize(result)).toBe(md)
  })

  it('code block language with special valid chars (c++, c#, .net)', () => {
    for (const lang of ['c++', 'c#', 'objective-c', 'f#', '.net']) {
      const md = `\`\`\`${lang}\ncode\n\`\`\``
      const result = parse(md)
      const block = result.content?.[0]
      expect((block as { attrs?: { language?: string } }).attrs?.language).toBe(lang)
    }
  })

  // -- variable-length CommonMark fences ------------------------------

  it('serializes with a longer fence when content contains a triple-backtick line', () => {
    // Code about Markdown — content has a nested ```javascript fence
    const inner = '```javascript\nfoo()\n```'
    const md = serialize(doc(codeBlock(inner)))
    // Outer fence must be 4+ backticks so it cannot collide with the inner ```
    expect(md.startsWith('````')).toBe(true)
    expect(md.endsWith('````')).toBe(true)
    // Round-trip preserves the exact content
    expect(parse(md)).toEqual(doc(codeBlock(inner)))
  })

  it('round-trips a code block whose content is a Markdown snippet about Markdown', () => {
    const inner = '```javascript\nfoo()\n```'
    const block = doc(codeBlock(inner))
    expect(parse(serialize(block))).toEqual(block)
  })

  it('round-trips a code block containing a shell heredoc with a triple-backtick line', () => {
    const inner = 'cat <<EOF\nfoo\n```\nbar\nEOF'
    const block = doc(codeBlock(inner))
    expect(parse(serialize(block))).toEqual(block)
  })

  it('round-trips a code block containing an LLM transcript with fenced examples', () => {
    const inner = "Here's the code:\n```python\nprint(1)\n```\nThat works."
    const block = doc(codeBlock(inner))
    expect(parse(serialize(block))).toEqual(block)
  })

  it('grows the fence to 5+ backticks when content contains a 4-backtick line', () => {
    const inner = '````\nfour-tick fence inside\n````'
    const md = serialize(doc(codeBlock(inner)))
    expect(md.startsWith('`````')).toBe(true)
    expect(md.endsWith('`````')).toBe(true)
    expect(parse(md)).toEqual(doc(codeBlock(inner)))
  })

  it('uses fence length 4 when content is just three backticks alone on a line', () => {
    const inner = '```'
    const md = serialize(doc(codeBlock(inner)))
    expect(md).toBe('````\n```\n````')
    expect(parse(md)).toEqual(doc(codeBlock(inner)))
  })

  it('keeps fence at 3 for empty code blocks (longest run is 0)', () => {
    expect(serialize(doc(codeBlock('')))).toBe('```\n\n```')
  })

  it('preserves language tag when fence is longer than 3', () => {
    const inner = '```\nfoo\n```'
    const md = serialize(doc(codeBlock(inner, 'markdown')))
    expect(md.startsWith('````markdown\n')).toBe(true)
    const reparsed = parse(md)
    const block = reparsed.content?.[0]
    expect(block?.type).toBe('codeBlock')
    expect((block as { attrs?: { language?: string } }).attrs?.language).toBe('markdown')
    expect((block as { content?: readonly { text: string }[] }).content?.[0]?.text).toBe(inner)
  })

  it('parser closes a 4-tick fence on a 4+-tick line, not a 3-tick line', () => {
    const md = '````\n```\nstill inside\n````'
    const result = parse(md)
    expect(result.content).toHaveLength(1)
    const block = result.content?.[0]
    expect(block?.type).toBe('codeBlock')
    expect((block as { content?: readonly { text: string }[] }).content?.[0]?.text).toBe(
      '```\nstill inside',
    )
  })

  it('rejects opening "fence" with non-backtick characters before the backticks', () => {
    // "x```" is not a fence — should be parsed as a paragraph, not a code block
    const md = 'x```\ncontent\n```'
    const result = parse(md)
    // First block must not be a codeBlock
    expect(result.content?.[0]?.type).not.toBe('codeBlock')
  })

  it('rejects opening fence whose info string contains backticks', () => {
    // CommonMark §4.5: backtick fence info string may not contain backticks
    const md = '``` ```\ncontent'
    const result = parse(md)
    expect(result.content?.[0]?.type).not.toBe('codeBlock')
  })

  it('writes back an info string that starts with a tilde and holds a backtick', () => {
    const md = '~~~ ~`x\ncode\n~~~\nafter'
    expect(serialize(parse(md))).toBe(md)
  })
})

// -- hardening: link scan depth -----------------------------------------------

describe('hardening: link scan depth', () => {
  it.each([
    ['link', '', (label: string) => linked(label, 'u')],
    ['image', '!', (label: string) => ({ type: 'image', attrs: { alt: label, src: 'u' } })],
  ])('looks for the ] of a %s MAX_LINK_SCAN characters ahead, no further', (_what, sigil, node) => {
    const label = 'a'.repeat(MAX_LINK_SCAN - 1)
    expect(parse(`${sigil}[${label}](u)`)).toEqual(doc(paragraph(node(label) as InlineNode)))

    const tooLong = `${sigil}[${label}a](u)`
    expect(parse(tooLong)).toEqual(doc(paragraph(text(tooLong))))
  })
})

// -- block_ref ----------------------------------------------------------------

describe('block_ref round-trip', () => {
  it('serializes block_ref node to ((ULID))', () => {
    const docNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'see ' },
            { type: 'block_ref', attrs: { id: '01HZ00000000000000000BLOCK' } },
            { type: 'text', text: ' for details' },
          ],
        },
      ],
    }
    expect(serialize(docNode as unknown as DocNode)).toBe(
      'see ((01HZ00000000000000000BLOCK)) for details',
    )
  })

  it('parses ((ULID)) to block_ref node', () => {
    const result = parse('check ((01HZ00000000000000000BLOCK)) here')
    const para = result.content?.[0]
    expect(para?.type).toBe('paragraph')
    expect(para?.content).toHaveLength(3)
    expect(para?.content?.[0]).toEqual({ type: 'text', text: 'check ' })
    expect(para?.content?.[1]).toEqual({
      type: 'block_ref',
      attrs: { id: '01HZ00000000000000000BLOCK' },
    })
    expect(para?.content?.[2]).toEqual({ type: 'text', text: ' here' })
  })

  it('round-trips block_ref through serialize → parse', () => {
    const md = 'reference ((01HZ00000000000000000BLOCK)) inline'
    const parsed = parse(md)
    expect(serialize(parsed)).toBe(md)
  })

  it('does not parse ((lowercase)) as block_ref', () => {
    const result = parse('not ((01hz00000000000000000block)) a ref')
    const para = result.content?.[0] as ParagraphNode | undefined
    // Should be plain text, not a block_ref node
    expect(para?.content?.some((c) => c.type === 'block_ref')).toBeFalsy()
  })

  it('does not parse (( with non-ULID content', () => {
    const result = parse('just ((some text)) here')
    const para = result.content?.[0] as ParagraphNode | undefined
    expect(para?.content?.some((c) => c.type === 'block_ref')).toBeFalsy()
  })
})

// -- ordered list -------------------------------------------------------------

describe('ordered list', () => {
  describe('parse', () => {
    it('parses 1. first\\n2. second produces ordered list', () => {
      expect(parse('1. first\n2. second')).toEqual(
        doc(orderedList(listItem(paragraph(text('first'))), listItem(paragraph(text('second'))))),
      )
    })

    it('parses single item ordered list', () => {
      expect(parse('1. only item')).toEqual(
        doc(orderedList(listItem(paragraph(text('only item'))))),
      )
    })

    it('parses ordered list with marks', () => {
      expect(parse('1. **bold item**\n2. *italic item*')).toEqual(
        doc(
          orderedList(
            listItem(paragraph(bold('bold item'))),
            listItem(paragraph(italic('italic item'))),
          ),
        ),
      )
    })

    it('ordered list followed by paragraph', () => {
      expect(parse('1. item\nNormal text')).toEqual(
        doc(orderedList(listItem(paragraph(text('item')))), paragraph(text('Normal text'))),
      )
    })

    it('paragraph followed by ordered list', () => {
      expect(parse('Before\n1. first\n2. second')).toEqual(
        doc(
          paragraph(text('Before')),
          orderedList(listItem(paragraph(text('first'))), listItem(paragraph(text('second')))),
        ),
      )
    })

    it('parses three-item ordered list', () => {
      expect(parse('1. a\n2. b\n3. c')).toEqual(
        doc(
          orderedList(
            listItem(paragraph(text('a'))),
            listItem(paragraph(text('b'))),
            listItem(paragraph(text('c'))),
          ),
        ),
      )
    })
  })

  describe('serialize', () => {
    it('serializes ordered list produces numbered items', () => {
      expect(
        serialize(
          doc(orderedList(listItem(paragraph(text('first'))), listItem(paragraph(text('second'))))),
        ),
      ).toBe('1. first\n2. second')
    })

    it('serializes single-item ordered list', () => {
      expect(serialize(doc(orderedList(listItem(paragraph(text('only'))))))).toBe('1. only')
    })

    it('serializes ordered list with marks', () => {
      expect(
        serialize(
          doc(
            orderedList(listItem(paragraph(bold('bold'))), listItem(paragraph(italic('italic')))),
          ),
        ),
      ).toBe('1. **bold**\n2. *italic*')
    })

    it('serializes empty ordered list', () => {
      expect(serialize(doc(orderedList()))).toBe('')
    })
  })

  describe('round-trip', () => {
    it('round-trip: two-item ordered list', () => {
      const input = '1. first\n2. second'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: ordered list with marks', () => {
      const input = '1. **bold**\n2. *italic*'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: single item ordered list', () => {
      const input = '1. only'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: three items', () => {
      const input = '1. a\n2. b\n3. c'
      expect(serialize(parse(input))).toBe(input)
    })
  })
})

// -- bullet list --------------------------------------------------------------

describe('bullet list', () => {
  describe('parse', () => {
    it('parses - a\\n- b produces bullet list', () => {
      expect(parse('- a\n- b')).toEqual(
        doc(bulletList(listItem(paragraph(text('a'))), listItem(paragraph(text('b'))))),
      )
    })

    it('parses single-item `* a` bullet list (asterisk marker)', () => {
      expect(parse('* a')).toEqual(doc(bulletList(listItem(paragraph(text('a'))))))
    })

    it('parses single-item `- a` bullet list (hyphen marker)', () => {
      expect(parse('- a')).toEqual(doc(bulletList(listItem(paragraph(text('a'))))))
    })

    it('parses bullet list with marks', () => {
      expect(parse('- **bold item**\n- *italic item*')).toEqual(
        doc(
          bulletList(
            listItem(paragraph(bold('bold item'))),
            listItem(paragraph(italic('italic item'))),
          ),
        ),
      )
    })

    it('treats mixed `-`/`*` markers as one contiguous bullet list', () => {
      expect(parse('- a\n* b')).toEqual(
        doc(bulletList(listItem(paragraph(text('a'))), listItem(paragraph(text('b'))))),
      )
    })

    it('bullet list mixed with surrounding paragraphs', () => {
      expect(parse('Before\n- a\n- b\nAfter')).toEqual(
        doc(
          paragraph(text('Before')),
          bulletList(listItem(paragraph(text('a'))), listItem(paragraph(text('b')))),
          paragraph(text('After')),
        ),
      )
    })

    it('precedence: `---` still parses as a horizontal rule, not a bullet', () => {
      expect(parse('---')).toEqual(doc(horizontalRule()))
    })

    it('task syntax `- [ ] x` becomes a TODO task block (NOT a bullet, #1435)', () => {
      expect(parse('- [ ] x')).toEqual(doc(task('TODO', text('x'))))
    })

    it('task syntax `- [x] done` becomes a DONE task block (NOT a bullet)', () => {
      expect(parse('- [x] done')).toEqual(doc(task('DONE', text('done'))))
    })

    it('asterisk task syntax `* [ ] x` also becomes a task block (NOT a bullet)', () => {
      // GFM task lists accept either marker; the `*` form is handled by
      // `parseTask` too (regression guard for BULLET_TASK_RE + TASK_ITEM_RE).
      expect(parse('* [ ] x')).toEqual(doc(task('TODO', text('x'))))
    })

    it('a task line splits an otherwise-contiguous bullet run', () => {
      // The `- [ ] task` line is a task block, so it ends the list and
      // is parsed by `parseTask`, splitting the surrounding bullets.
      expect(parse('- a\n- [ ] task\n- b')).toEqual(
        doc(
          bulletList(listItem(paragraph(text('a')))),
          task('TODO', text('task')),
          bulletList(listItem(paragraph(text('b')))),
        ),
      )
    })
  })

  describe('serialize', () => {
    it('serializes bullet list with `- ` markers', () => {
      expect(
        serialize(doc(bulletList(listItem(paragraph(text('a'))), listItem(paragraph(text('b')))))),
      ).toBe('- a\n- b')
    })

    it('serializes single-item bullet list', () => {
      expect(serialize(doc(bulletList(listItem(paragraph(text('only'))))))).toBe('- only')
    })

    it('serializes bullet list with marks', () => {
      expect(
        serialize(
          doc(bulletList(listItem(paragraph(bold('bold'))), listItem(paragraph(italic('italic'))))),
        ),
      ).toBe('- **bold**\n- *italic*')
    })

    it('serializes empty bullet list', () => {
      expect(serialize(doc(bulletList()))).toBe('')
    })
  })

  describe('round-trip', () => {
    it('round-trip: two-item bullet list', () => {
      const input = '- a\n- b'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: `* a` normalises to `- a`', () => {
      // `*` and `-` both parse to a bulletList; the serializer canonicalises
      // the marker to `-`, so a second pass is a fixed point.
      const md1 = serialize(parse('* a'))
      expect(md1).toBe('- a')
      expect(serialize(parse(md1))).toBe(md1)
    })

    it('round-trip: bullet list with marks', () => {
      const input = '- **bold**\n- *italic*'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: bullet list mixed with paragraphs', () => {
      const input = 'Before\n- a\n- b\nAfter'
      expect(serialize(parse(input))).toBe(input)
    })
  })
})

// -- horizontal rule ----------------------------------------------------------

describe('horizontal rule', () => {
  describe('parse', () => {
    it('parses --- produces horizontal rule', () => {
      expect(parse('---')).toEqual(doc(horizontalRule()))
    })

    it('parses ---- (four hyphens) as horizontal rule', () => {
      expect(parse('----')).toEqual(doc(horizontalRule()))
    })

    it('parses ----- (five hyphens) as horizontal rule', () => {
      expect(parse('-----')).toEqual(doc(horizontalRule()))
    })

    it('horizontal rule between paragraphs', () => {
      expect(parse('Before\n---\nAfter')).toEqual(
        doc(paragraph(text('Before')), horizontalRule(), paragraph(text('After'))),
      )
    })

    it('does not parse -- (two hyphens) as horizontal rule', () => {
      expect(parse('--')).toEqual(doc(paragraph(text('--'))))
    })

    it('does not parse --- with text after as horizontal rule', () => {
      expect(parse('--- text')).toEqual(doc(paragraph(text('--- text'))))
    })
  })

  describe('serialize', () => {
    it('serializes horizontal rule produces ---', () => {
      expect(serialize(doc(horizontalRule()))).toBe('---')
    })

    it('serializes horizontal rule with surrounding blocks', () => {
      expect(
        serialize(doc(paragraph(text('Before')), horizontalRule(), paragraph(text('After')))),
      ).toBe('Before\n---\nAfter')
    })
  })

  describe('round-trip', () => {
    it('round-trip: standalone horizontal rule', () => {
      const input = '---'
      expect(serialize(parse(input))).toBe(input)
    })

    it('round-trip: horizontal rule between paragraphs', () => {
      const input = 'Before\n---\nAfter'
      expect(serialize(parse(input))).toBe(input)
    })
  })
})

// -- parse recursion depth guard -----------------------------------

describe('parse recursion depth guard', () => {
  /** Extract the flattened plain-text concatenation of a parsed doc. */
  function flatText(node: DocNode | ParagraphNode | BlockquoteNode): string {
    let out = ''
    const content = node.content
    if (!content) return out
    for (const child of content) {
      if ('text' in child && typeof child.text === 'string') {
        out += child.text
      } else if ('content' in child && child.content) {
        out += flatText(child as BlockquoteNode | ParagraphNode)
      }
    }
    return out
  }

  /** Measure the actual nested blockquote depth in a parsed doc. */
  function blockquoteDepth(node: BlockquoteNode | DocNode | ParagraphNode): number {
    if (!node.content) return 0
    let max = 0
    for (const child of node.content) {
      if (child.type === 'blockquote') {
        const d = 1 + blockquoteDepth(child as BlockquoteNode)
        if (d > max) max = d
      }
    }
    return max
  }

  it('parses 10-level nested blockquote correctly (at the MAX_PARSE_DEPTH limit)', () => {
    // 10 '> ' prefixes — within the MAX_PARSE_DEPTH = 10 cap
    const input = `${'> '.repeat(10)}deep`
    const result = parse(input)
    // The deepest leaf text should still be reachable
    expect(flatText(result)).toBe('deep')
    // Structural: 10 nested blockquotes
    expect(blockquoteDepth(result)).toBe(10)
  })

  it('12-level nested blockquote does not throw and falls back to plain text at the cap', () => {
    // 12 '> ' prefixes — exceeds MAX_PARSE_DEPTH; the deepest recursion must
    // degrade to plain text rather than blowing the stack.
    const input = `${'> '.repeat(12)}very deep`
    expect(() => parse(input)).not.toThrow()
    const result = parse(input)
    // The leaf text "very deep" must still be preserved somewhere in the doc
    expect(flatText(result)).toContain('very deep')
  })

  it('pathological deeply nested blockquotes (30 levels) do not throw', () => {
    const input = `${'> '.repeat(30)}extreme`
    expect(() => parse(input)).not.toThrow()
    // Content is preserved as plain text at the cap; no stack overflow
    const result = parse(input)
    expect(flatText(result)).toContain('extreme')
  })

  it('pathological nested links in link-display-text do not throw', () => {
    // Craft a display-text string that itself opens another external link.
    // Depth-threading through consumeExternalLink bounds the recursion.
    let input = 'leaf'
    for (let i = 0; i < 20; i++) {
      input = `[${input}](https://example.com/${i})`
    }
    expect(() => parse(input)).not.toThrow()
    const result = parse(input)
    // All non-empty parse results include at least one block
    expect(result.content).toBeDefined()
    expect((result.content ?? []).length).toBeGreaterThan(0)
  })

  it('depth parameter ≤ MAX_PARSE_DEPTH still parses normally (explicit call)', () => {
    const result = parse('hello', 5)
    expect(result).toEqual(doc(paragraph(text('hello'))))
  })

  it('depth parameter > MAX_PARSE_DEPTH returns plain-text fallback (explicit call)', () => {
    // Pass depth=11 directly → exceeds MAX_PARSE_DEPTH (10) → plain-text
    // fallback returns the input verbatim as a single text node.
    const result = parse('> quoted', 11)
    expect(result).toEqual(doc(paragraph(text('> quoted'))))
  })
})

// -- inline variant dispatch --------------------------------------------------

// Exercises each per-variant branch of the inline dispatcher introduced when
// serializeInlineNodes was decomposed into serializeInlineAtom /
// serializeInlineText / serializeInlineChild. Each test pairs a happy-path
// assertion with an edge case involving surrounding marks to verify the atom
// helpers correctly close active mark state before emitting.
describe('inline variant dispatch', () => {
  const ULID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const REF_ULID = '01HZ00000000000000000BLOCK'

  describe('text variant', () => {
    it('plain text variant emits escaped text verbatim', () => {
      expect(serialize(doc(paragraph(text('hello world'))))).toBe('hello world')
    })

    it('text variant handles every escape character', () => {
      // A lone `~` or `=` cannot form a delimiter, so it stays bare.
      expect(serialize(doc(paragraph(text('a*b`c~d=e\\f[g]h'))))).toBe('a\\*b\\`c~d=e\\\\f\\[g\\]h')
    })
  })

  describe('tag_ref variant', () => {
    it('emits #[ULID] token (happy path)', () => {
      expect(serialize(doc(paragraph(tagRef(ULID))))).toBe(`#[${ULID}]`)
    })

    it('closes active bold mark before emitting tag_ref (edge: atom amid marks)', () => {
      expect(serialize(doc(paragraph(bold('strong'), tagRef(ULID), text('tail'))))).toBe(
        `**strong**#[${ULID}]tail`,
      )
    })
  })

  describe('block_link variant', () => {
    it('emits [[ULID]] token (happy path)', () => {
      expect(serialize(doc(paragraph(blockLink(ULID))))).toBe(`[[${ULID}]]`)
    })

    it('closes italic mark before emitting block_link (edge: atom amid marks)', () => {
      expect(serialize(doc(paragraph(italic('emph'), blockLink(ULID))))).toBe(`*emph*[[${ULID}]]`)
    })
  })

  describe('block_ref variant', () => {
    it('emits ((ULID)) token (happy path)', () => {
      const node: InlineNode = { type: 'block_ref', attrs: { id: REF_ULID } }
      expect(serialize(doc(paragraph(node)))).toBe(`((${REF_ULID}))`)
    })

    it('closes strike + highlight before emitting block_ref (edge: compound marks)', () => {
      const ref: InlineNode = { type: 'block_ref', attrs: { id: REF_ULID } }
      const marked: TextNode = {
        type: 'text',
        text: 'both',
        marks: [{ type: 'strike' }, { type: 'highlight' }],
      }
      // Emit open-strike, open-highlight, text, then close both (inner first:
      // highlight then strike), then the block_ref atom token.
      expect(serialize(doc(paragraph(marked, ref)))).toBe(`~~==both==~~((${REF_ULID}))`)
    })
  })

  describe('hardBreak variant', () => {
    it('emits a bare newline (#5160 D2, happy path)', () => {
      expect(serialize(doc(paragraph(text('a'), hardBreak(), text('b'))))).toBe('a\nb')
    })

    it('closes active bold before emitting hardBreak (edge: atom amid marks)', () => {
      expect(serialize(doc(paragraph(bold('a'), hardBreak(), text('b'))))).toBe('**a**\nb')
    })
  })

  describe('unknown variant', () => {
    it('is stripped with a single warning (edge: plus surrounding marks close)', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const unknown = { type: 'unknown_node' } as unknown as InlineNode
      expect(
        serialize(doc(paragraph(bold('x'), unknown, text('y'))), notifyUnknownNodeTypeToast),
      ).toBe('**x**y')
      expect(warn).toHaveBeenCalledTimes(1)
      warn.mockRestore()
    })
  })

  describe('all variants interleaved', () => {
    it('dispatches each variant and preserves ordering', () => {
      const ref: InlineNode = { type: 'block_ref', attrs: { id: REF_ULID } }
      const out = serialize(
        doc(
          paragraph(
            text('a '),
            tagRef(ULID),
            text(' b '),
            blockLink(ULID),
            text(' c '),
            ref,
            text(' d'),
            hardBreak(),
            text('e'),
          ),
        ),
      )
      expect(out).toBe(`a #[${ULID}] b [[${ULID}]] c ((${REF_ULID})) d\ne`)
    })
  })
})

// -- external link scan edge cases --------------------------------------------

// Exercises the scanBalancedClose helper extracted from probeExternalLink.
// These assertions target the two failure modes (unclosed bracket, unclosed
// paren) and the nesting / escape behaviors.
describe('external link scan edge cases', () => {
  it.each(['[a `[` b](https://x.y)', '[a `]` b](https://x.y)', '[``a`[`` `\\` b](https://x.y)'])(
    'a bracket in the code of its text is no bracket of the link: %s',
    (md) => {
      const nodes = parse(md).content?.[0]?.content as TextNode[]
      expect(nodes.every(({ marks }) => marks?.some(({ type }) => type === 'link'))).toBe(true)
      expect(serialize(parse(md))).toBe(md)
    },
  )

  it('a footnote label holds no backtick, or code after it would make the reference a link', () => {
    const nodes = parse('see [^a`b] here').content?.[0]?.content ?? []
    expect(nodes.map(({ type }) => type)).toEqual(['text'])
  })

  it('a lone backtick in its text is a letter', () => {
    expect(serialize(parse('[a ` b](https://x.y)'))).toBe('[a \\` b](https://x.y)')
  })

  it('returns a plain-text paragraph when ] has no following ( (missing url)', () => {
    const result = parse('[label] trailing')
    // No link match — every char is literal text after escape handling.
    expect(result).toEqual(doc(paragraph(text('[label] trailing'))))
  })

  it('autolinks the bare URL when the link url is unclosed (missing )) (#1441)', () => {
    // The `[label](` prefix is not a valid link, so the bare `https://…` run is
    // autolinked and the trailing ` unterminated` stays literal text.
    const result = parse('[label](https://example.com unterminated')
    expect(result).toEqual(
      doc(
        paragraph(
          text('[label]('),
          linked('https://example.com', 'https://example.com'),
          text(' unterminated'),
        ),
      ),
    )
  })

  it('returns plain text when label has no closing ]', () => {
    const result = parse('[label without close (url)')
    // Unclosed `[` — scanBalancedClose returns -1 and probe rejects.
    expect(result).toEqual(doc(paragraph(text('[label without close (url)'))))
  })

  it('scans balanced parens in url without terminating early', () => {
    const result = parse('[wiki](https://en.wikipedia.org/wiki/Link_(disambiguation))')
    expect(result).toEqual(
      doc(paragraph(linked('wiki', 'https://en.wikipedia.org/wiki/Link_(disambiguation)'))),
    )
  })

  it('honors backslash escape inside url scan', () => {
    // `\)` inside url — the escape skips the `)` so paren depth does not
    // close prematurely. The url ends at the real closing `)`.
    const result = parse('[x](a\\)b)')
    const para = result.content?.[0] as ParagraphNode | undefined
    const first = para?.content?.[0] as TextNode | undefined
    expect(first?.marks?.some((m) => m.type === 'link')).toBe(true)
    // `\)` is the serializer's escape for an unbalanced `)`, so
    // unescapeUrl decodes it back to the literal paren in the href.
    const linkMark = first?.marks?.find((m) => m.type === 'link')
    expect(linkMark).toEqual({ type: 'link', attrs: { href: 'a)b' } })
  })

  it('rejects [[ULID]] as an external link (double-bracket prefix is block_link)', () => {
    const result = parse(`[[${'01ARZ3NDEKTSV4RRFFQ69G5FAV'}]]`)
    const para = result.content?.[0] as ParagraphNode | undefined
    // Treated as block_link token, not an external link attempt.
    expect(para?.content).toHaveLength(1)
    expect(para?.content?.[0]).toEqual(blockLink('01ARZ3NDEKTSV4RRFFQ69G5FAV'))
  })

  it('matches label containing escaped ] (scanner skips the escaped char)', () => {
    const result = parse('[a \\] b](https://example.com)')
    expect(result).toEqual(doc(paragraph(linked('a ] b', 'https://example.com'))))
  })
})

// -- serializer is dependency-free; callback contract -------------

describe('onUnknownNode callback', () => {
  it('invokes the callback once per inline unknown-node occurrence', () => {
    const onUnknownNode = vi.fn()
    const unknown = { type: 'video_embed' } as unknown as InlineNode

    serialize(doc(paragraph(text('a'), unknown, text('b'))), onUnknownNode)
    serialize(doc(paragraph(text('c'), unknown, text('d'))), onUnknownNode)

    expect(onUnknownNode).toHaveBeenCalledTimes(2)
    expect(onUnknownNode).toHaveBeenNthCalledWith(1, 'video_embed')
    expect(onUnknownNode).toHaveBeenNthCalledWith(2, 'video_embed')
  })

  it('invokes the callback for unknown top-level (block-level) node types', () => {
    const onUnknownNode = vi.fn()
    const unknown = { type: 'customBlock', content: [] } as unknown as ParagraphNode

    serialize(doc(unknown, paragraph(text('ok'))), onUnknownNode)

    expect(onUnknownNode).toHaveBeenCalledWith('customBlock')
  })

  it('omitting the callback drops the unknown node silently (no throw)', () => {
    const unknown = { type: 'silent' } as unknown as InlineNode
    expect(() => serialize(doc(paragraph(text('a'), unknown, text('b'))))).not.toThrow()
  })
})

// -- unknown-node user-facing toast (rate-limited) --------------------
//
// Integration tests for the `notifyUnknownNodeTypeToast` helper that wraps
// the serializer's `onUnknownNode` callback with toast + logger + dedup. The
// Helper lives in `markdown-serialize-toast.ts`.

describe('unknown-node toast', () => {
  beforeEach(() => {
    __resetSerializerToastsForTests()
    vi.mocked(toast.warning).mockClear()
  })

  it('fires toast.warning exactly once per type per session for inline nodes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unknown = { type: 'video_embed' } as unknown as InlineNode

    // First occurrence — toast fires
    serialize(doc(paragraph(text('a'), unknown, text('b'))), notifyUnknownNodeTypeToast)
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(
      "Some content (type: video_embed) couldn't be saved as Markdown and was dropped.",
    )

    // Second occurrence of the same type — rate-limited (no new toast)
    serialize(doc(paragraph(text('c'), unknown, text('d'))), notifyUnknownNodeTypeToast)
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(1)

    // Third doc with 50 unknown inline nodes of the same type — still 1 toast
    const manyUnknowns: InlineNode[] = []
    for (let i = 0; i < 50; i++) manyUnknowns.push(unknown)
    serialize(doc(paragraph(...manyUnknowns)), notifyUnknownNodeTypeToast)
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(1)

    warn.mockRestore()
  })

  it('fires a separate toast for each distinct unknown type', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fooNode = { type: 'foo' } as unknown as InlineNode
    const barNode = { type: 'bar' } as unknown as InlineNode

    serialize(doc(paragraph(text('a'), fooNode, text('b'))), notifyUnknownNodeTypeToast)
    serialize(doc(paragraph(text('c'), barNode, text('d'))), notifyUnknownNodeTypeToast)

    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(toast.warning)).toHaveBeenNthCalledWith(
      1,
      "Some content (type: foo) couldn't be saved as Markdown and was dropped.",
    )
    expect(vi.mocked(toast.warning)).toHaveBeenNthCalledWith(
      2,
      "Some content (type: bar) couldn't be saved as Markdown and was dropped.",
    )

    warn.mockRestore()
  })

  it('also fires for unknown top-level (block-level) node types', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unknown = { type: 'customBlock', content: [] } as unknown as ParagraphNode

    serialize(doc(unknown, paragraph(text('ok'))), notifyUnknownNodeTypeToast)
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(
      "Some content (type: customBlock) couldn't be saved as Markdown and was dropped.",
    )

    // Subsequent same-type top-level occurrences are rate-limited
    serialize(doc(unknown), notifyUnknownNodeTypeToast)
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(1)

    warn.mockRestore()
  })

  it('still emits logger.warn on every occurrence (toast is rate-limited, log is not)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unknown = { type: 'unknown_node' } as unknown as InlineNode

    serialize(doc(paragraph(text('a'), unknown, text('b'))), notifyUnknownNodeTypeToast)
    serialize(doc(paragraph(text('c'), unknown, text('d'))), notifyUnknownNodeTypeToast)
    serialize(doc(paragraph(text('e'), unknown, text('f'))), notifyUnknownNodeTypeToast)

    // Toast: only once per type per session
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(1)
    // Log: once per occurrence (3 calls)
    expect(warn).toHaveBeenCalledTimes(3)

    warn.mockRestore()
  })
})

// -- foreign-space [[ULID]] round-trip stability -------------------

/**
 * Regression: a `block_link` whose target lives in a different
 * space than the user is currently viewing must serialize to the
 * literal `[[ULID]]` text, NOT a "Loading…" placeholder or the chip's
 * resolved title. The serializer never consults `useResolveStore` —
 * it emits the ULID by node attr directly — so the round-trip is
 * stable across ANY resolution state (foreign-space, deleted, never-
 * resolved). The test pins this contract so a future "smart"
 * serializer that tries to inline the title can't regress quietly.
 */
describe('foreign-space block_link round-trip is stable', () => {
  const FOREIGN_ULID = '01H8XYABCDEFGHJKMNPQRSTVWX'

  it('serialize emits literal [[ULID]] regardless of any external title state', () => {
    const md = serialize(doc(paragraph(text('See '), blockLink(FOREIGN_ULID), text(' for more'))))
    expect(md).toBe(`See [[${FOREIGN_ULID}]] for more`)
    // No "Loading…" / unresolved-title placeholder leaks into the wire format.
    expect(md).not.toMatch(/Loading/i)
  })

  it('two-pass round-trip is idempotent (no title flicker)', () => {
    const original = doc(paragraph(text('a '), blockLink(FOREIGN_ULID), text(' b')))

    // Pass 1
    const md1 = serialize(original)
    const parsed1 = parse(md1)

    // Pass 2 — must produce identical text
    const md2 = serialize(parsed1)
    expect(md2).toBe(md1)
    // Also structurally equivalent
    expect(parsed1).toEqual(original)
  })
})

// -- #710: markdown round-trip corruption family -------------------------------
//
// Six empirically-verified corruption bugs, each pinned by BOTH directions:
//   doc → md → doc   (structural: what blur+refocus does to editor content)
//   md  → doc → md   (byte-stable: stored markdown must not drift)

describe('#710 round-trip corruption family', () => {
  /** md → doc → md must be byte-identical. */
  function expectByteStable(md: string): void {
    expect(serialize(parse(md))).toBe(md)
  }

  describe('1. literal underscores are escaped (were unescapable)', () => {
    it('doc→md: text with snake-style underscores serializes escaped', () => {
      expect(serialize(doc(paragraph(text('snake _foo_ case'))))).toBe('snake \\_foo\\_ case')
    })

    it('doc→md→doc: literal `_foo_` stays plain text (was re-parsed as italic)', () => {
      const original = doc(paragraph(text('snake _foo_ case')))
      expect(parse(serialize(original))).toEqual(original)
    })

    it('doc→md→doc: intraword snake_case round-trips', () => {
      const original = doc(paragraph(text('snake_case_name')))
      expect(parse(serialize(original))).toEqual(original)
    })

    it('md→doc→md: escaped underscores are byte-stable', () => {
      expectByteStable('snake \\_foo\\_ case')
      expectByteStable('a \\_\\_init\\_\\_ b')
    })

    it('user-typed `_em_` still parses as italic (parser unchanged)', () => {
      expect(parse('_em_')).toEqual(doc(paragraph(italic('em'))))
    })

    // -- #4049: the escape verdict must be INVARIANT, not merely correct -----
    //
    // The serializer escapes per text NODE; the parser decides per LINE. The
    // round trip moves text between the two — a two-space-indented sibling
    // paragraph is absorbed into the preceding list item and re-emitted
    // dedented, a table cell trims its edge whitespace, a hardBreak in a cell
    // degrades to a space and the neighbouring text nodes coalesce — so a rule
    // that tells whitespace from a string edge, or an edge from punctuation,
    // gives two different verdicts for the same rendered line and the fixpoint
    // breaks. `underscoreNeedsEscape` therefore keys on WORD-ness alone, the one
    // property all of those transformations preserve. Both arms are pinned: it
    // must still escape every run that could delimit, and must still leave
    // `snake_case` alone.
    describe('#4049 underscore escape verdict', () => {
      /** ESCAPED arm: an escape rule that stops escaping would corrupt emphasis. */
      it('still escapes every run that could delimit emphasis', () => {
        expect(serialize(doc(paragraph(text('_foo_'))))).toBe('\\_foo\\_')
        expect(serialize(doc(paragraph(text('__foo__'))))).toBe('\\_\\_foo\\_\\_')
        expect(serialize(doc(paragraph(text('a _foo_ b'))))).toBe('a \\_foo\\_ b')
        expect(serialize(doc(paragraph(text('_(a)_'))))).toBe('\\_(a)\\_')
        expect(serialize(doc(paragraph(text('_'), bold('b'), text('_'))))).toBe('\\_**b**\\_')
        // and the escaped forms really do come back as literal text
        expect(parse(serialize(doc(paragraph(text('_foo_')))))).toEqual(
          doc(paragraph(text('_foo_'))),
        )
        expect(parse(serialize(doc(paragraph(text('_'), bold('b'), text('_')))))).toEqual(
          doc(paragraph(text('_'), bold('b'), text('_'))),
        )
      })

      it('still leaves an intraword `_` literal (snake_case stays readable)', () => {
        expect(serialize(doc(paragraph(text('snake_case_name'))))).toBe('snake_case_name')
        expect(serialize(doc(paragraph(text('a__b__c'))))).toBe('a__b__c')
        expect(parse('snake_case_name')).toEqual(doc(paragraph(text('snake_case_name'))))
      })

      /** The invariance itself, which is what actually closes #4049. */
      it('the verdict is invariant under stripping leading spaces', () => {
        for (const body of ['_ ', '_ a', '_a_', 'a_b', '_', '__ x', 'a _ b']) {
          expect(serialize(doc(paragraph(text(`  ${body}`))))).toBe(
            `  ${serialize(doc(paragraph(text(body))))}`,
          )
        }
      })

      it('the verdict is invariant under trimming a trailing space', () => {
        for (const body of ['_', 'a_', '_a', 'a _', 'a_b']) {
          expect(serialize(doc(paragraph(text(`${body} `))))).toBe(
            `${serialize(doc(paragraph(text(body))))} `,
          )
        }
      })

      it('the #4049 repro is a strict fixpoint', () => {
        const d = doc(bulletList(listItem(paragraph(text('a')))), paragraph(text('  _ ')))
        // The leading `\` is the #4071/#4076 indent defuse: a SIBLING paragraph
        // after a list whose own text starts with a whole nest level of
        // whitespace would otherwise re-parse as that item's nested content.
        // Before the defuse this doc was byte-stable but structurally lossy —
        // the paragraph came back re-parented into the item with its two spaces
        // eaten, and only re-emitting it at the nest indent hid that in the
        // bytes. Now the doc itself round-trips.
        expect(serialize(d)).toBe('- a\n\\  \\_ ')
        expect(parse(serialize(d))).toEqual(d)
        expectByteStable('- a\n\\  \\_ ')
        // A foreign (undefused) two-space line is still read as the item's
        // nested content, and is still byte-stable from there.
        expectByteStable('- a\n  \\_ ')
        // the tab twin from the issue
        expectByteStable('- a\n  \\_\t')
      })

      /**
       * A SPOT CHECK on the safety argument, not a proof of it: the serializer's
       * rule must escape a SUPERSET of the runs the parser's rule would treat as
       * a delimiter, because an escape rule that stopped escaping would "fix"
       * the fixpoint by leaking emphasis delimiters into stored text.
       *
       * The proof is algebraic and lives in `underscoreNeedsEscape`'s doc
       * comment (escape iff `!(word(before) && word(after))`, while `canOpen`
       * needs `!word(before)` and `canClose` needs `!word(after)`). The table
       * below samples 11 neighbour chars on each side × 3 run lengths — enough
       * to catch a slip in either implementation, NOT a completeness guarantee
       * over the input domain. Re-derive the algebra when touching either rule.
       */
      it('escapes a superset of what the parser can treat as a delimiter', () => {
        const NEIGHBOURS = ['', 'a', 'Z', '1', ' ', '\t', '*', '.', '(', '\\', '$']
        let intrawordSeen = 0
        for (const before of NEIGHBOURS) {
          for (const after of NEIGHBOURS) {
            for (const run of ['_', '__', '___']) {
              const s = `${before}${run}${after}`
              const pos = before.length
              const { canOpen, canClose } = underscoreRunFlank(s, pos)
              const escapes = underscoreNeedsEscape(s, pos)
              if (canOpen || canClose) expect({ s, escapes }).toEqual({ s, escapes: true })
              if (!escapes) {
                intrawordSeen++
                expect({ s, canOpen, canClose }).toEqual({ s, canOpen: false, canClose: false })
              }
            }
          }
        }
        // …and the rule is not vacuous: the intraword exemption really fires
        // (3 word-ish chars × 3 × 3 run lengths).
        expect(intrawordSeen).toBe(27)
      })

      /**
       * The stored-content migration this rule implies. A note saved under the
       * OLD rule kept a whitespace-flanked `_` bare; the new rule escapes it, so
       * the FIRST serialize after this ships produces a different string and
       * `computeContentDelta` emits a rewrite for every such existing note.
       *
       * Both halves matter: the first assertion proves the migration is real
       * (this is not a no-op for stored content), the second proves it CONVERGES
       * — the escaped form reparses to `_` and re-escapes identically, so the
       * note is rewritten once, not on every open.
       */
      it('a pre-existing `a _ b` note migrates ONCE, then is byte-stable', () => {
        const stored = 'a _ b' // what the old serializer wrote
        const migrated = serialize(parse(stored))
        expect(migrated).toBe('a \\_ b')
        expect(migrated).not.toBe(stored) // the one-time rewrite really happens
        expect(serialize(parse(migrated))).toBe(migrated) // …and never happens again
      })

      it('a table cell that trims/degrades around a `_` is a strict fixpoint', () => {
        // cell whitespace trimming: `_ ` becomes `_` on reparse
        expectByteStable('| \\_ |\n| --- |')
        // hardBreak → space + text-node coalescing inside a cell
        const cell = doc(
          table(
            tableRow(
              tableHeader(paragraph(text('a'))),
              tableHeader(paragraph(text('_'), hardBreak(), text('a'), hardBreak())),
            ),
          ),
        )
        const md = serialize(cell)
        expect(serialize(parse(md))).toBe(md)
      })
    })

    // -- #4731: the verdict must not depend on where the PARSER split the text -
    //
    // The escape verdict is per text NODE, but the parser splits a run wherever
    // a degenerate delimiter pair (`====`, `~~~~`) collapses, so the same
    // rendered run reached the serializer split in one doc and whole in the
    // next and got two different verdicts. The serializer merges same-marked
    // neighbours before escaping — the split is invisible in the output, so
    // merging it away cannot change anything but the verdict.
    describe('#4731 adjacent same-mark text nodes share one escape verdict', () => {
      it('the #4731 repro is a strict fixpoint', () => {
        // `====` used to collapse here and leave `a` and `_a` as two adjacent
        // unmarked text nodes. Since #5160 N9 a run between a letter and a
        // backslash cannot open, so it stays literal text; still a fixpoint.
        const stored = 'a====\\_a#[00000000000000000000000000]'
        const once = serialize(parse(stored))
        expect(once).toBe('a\\=\\=\\=\\=\\_a#[00000000000000000000000000]')
        expect(serialize(parse(once))).toBe(once)
      })

      it('a split INSIDE a mark run is a fixpoint too', () => {
        // Same collapse, one mark deeper: the parser leaves bold(`a`) and
        // bold(`_b`), which the walk emits back to back with no delimiter
        // between them, so the `_` is intraword there too.
        for (const stored of ['**a====\\_b**', '*a====\\_b*', '==a====\\_b==']) {
          const once = serialize(parse(stored))
          expect(serialize(parse(once))).toBe(once)
        }
        // The `====` is literal since #5160 N9, as in the repro above.
        expect(serialize(parse('**a====\\_b**'))).toBe('**a\\=\\=\\=\\=\\_b**')
      })

      it('an unmarked split hides no escape: `a` + `_a` is intraword', () => {
        expect(serialize(doc(paragraph(text('a'), text('_a'))))).toBe('a_a')
      })

      it('a same-marked split hides no escape either', () => {
        expect(serialize(doc(paragraph(bold('a'), bold('_b'))))).toBe('**a_b**')
        expect(serialize(doc(paragraph(linked('a', 'u'), linked('_b', 'u'))))).toBe('[a_b](u)')
      })

      it('a mark boundary still escapes: the `_` opens the bold node', () => {
        // After a space, so the `**` can open onto the `_`.
        expect(serialize(doc(paragraph(text('a '), bold('_a'))))).toBe('a **\\_a**')
        expect(parse(serialize(doc(paragraph(text('a '), bold('_a')))))).toEqual(
          doc(paragraph(text('a '), bold('_a'))),
        )
      })

      it('two hrefs are not one run, two code spans are', () => {
        // One link would swallow the other's href. Backticks side by side would
        // read as one code span with backticks in it.
        expect(serialize(doc(paragraph(linked('a', 'u1'), linked('_b', 'u2'))))).toBe(
          '[a](u1)[\\_b](u2)',
        )
        expect(serialize(doc(paragraph(code('a'), code('b'))))).toBe('`ab`')
      })
    })
  })

  describe('2. inline code containing backticks (delimiter-run fences)', () => {
    it('doc→md: backtick in code content grows the delimiter run', () => {
      expect(serialize(doc(paragraph(code('a`b'))))).toBe('``a`b``')
    })

    it('doc→md: leading/trailing backtick content gets space padding', () => {
      expect(serialize(doc(paragraph(code('`lead'))))).toBe('`` `lead ``')
      expect(serialize(doc(paragraph(code('trail`'))))).toBe('`` trail` ``')
    })

    it('doc→md→doc: code with embedded backticks survives (was corrupted)', () => {
      for (const content of ['a`b', '`lead', 'trail`', 'a``b`c', '```']) {
        const original = doc(paragraph(text('x '), code(content), text(' y')))
        expect(parse(serialize(original))).toEqual(original)
      }
    })

    it('md→doc→md: multi-backtick code spans are byte-stable', () => {
      expectByteStable('``a`b``')
      expectByteStable('x ``a`b`` y')
      expectByteStable('`` `lead ``')
    })
  })

  describe('3. escaped pipes inside table cells (split was escape-unaware)', () => {
    it('doc→md→doc: a cell containing a literal | keeps one cell (was split in two)', () => {
      const original = doc(
        table(
          tableRow(tableHeader(paragraph(text('a|b'))), tableHeader(paragraph(text('c')))),
          tableRow(tableCell(paragraph(text('1|2'))), tableCell(paragraph(text('3')))),
        ),
      )
      expect(parse(serialize(original))).toEqual(original)
    })

    it('doc→md→doc: backslash + pipe cell text survives', () => {
      const original = doc(
        table(
          tableRow(tableHeader(paragraph(text('A\\B')))),
          tableRow(tableCell(paragraph(text('C\\|D')))),
        ),
      )
      expect(parse(serialize(original))).toEqual(original)
    })

    it('md→doc→md: escaped cell pipes are byte-stable', () => {
      expectByteStable('| a\\|b | c |\n| --- | --- |')
      expectByteStable('| a\\|b | c |\n| --- | --- |\n| 1\\|2 | 3 |')
    })

    it('parse: `a\\|b` is ONE cell with a literal pipe, not two cells', () => {
      const result = parse('| a\\|b |\n| --- |')
      const tbl = result.content?.[0] as TableNode
      const headerRow = tbl.content?.[0]
      expect(headerRow?.content).toHaveLength(1)
      expect(headerRow?.content?.[0]?.content?.[0]?.content).toEqual([
        { type: 'text', text: 'a|b' },
      ])
    })
  })

  describe('4. paragraphs with a leading | (were re-parsed as tables)', () => {
    it('doc→md: leading pipe is escaped', () => {
      expect(serialize(doc(paragraph(text('|not a table'))))).toBe('\\|not a table')
    })

    it('doc→md→doc: a paragraph starting with | stays a paragraph', () => {
      const original = doc(paragraph(text('|foo | bar |')))
      expect(parse(serialize(original))).toEqual(original)
    })

    it('md→doc→md: escaped leading pipe is byte-stable', () => {
      expectByteStable('\\|not a table')
    })
  })

  describe('5. hard breaks (a bare \\n inside a paragraph, #5160 D2)', () => {
    it('doc→md→doc: text + hardBreak + text stays ONE paragraph (was split into 2 blocks)', () => {
      const original = doc(paragraph(text('first'), hardBreak(), text('second')))
      const md = serialize(original)
      expect(md).toBe('first\nsecond')
      expect(parse(md)).toEqual(original)
      // The parsed doc has exactly one block — shouldSplitOnBlur-style checks
      // (parse().content.length > 1) no longer split it.
      expect(parse(md).content).toHaveLength(1)
    })

    it('doc→md→doc: trailing hardBreak round-trips', () => {
      const original = doc(paragraph(text('a'), hardBreak()))
      const md = serialize(original)
      expect(md).toBe('a\\\n')
      expect(parse(md)).toEqual(original)
    })

    it('doc→md→doc: hardBreak before a literal trailing backslash (even/odd run disambiguation)', () => {
      // text 'a\' escapes to `a\\` (even run); the hardBreak marker adds one
      // more `\` making the run odd — parser must strip exactly the marker.
      const original = doc(paragraph(text('a\\'), hardBreak(), text('b')))
      expect(parse(serialize(original))).toEqual(original)
    })

    it('md→doc→md: the legacy backslash hard break normalizes to a bare newline once', () => {
      expect(serialize(parse('first\\\nsecond'))).toBe('first\nsecond')
      expect(serialize(parse('a\\\nb\\\nc'))).toBe('a\nb\nc')
      expectByteStable('first\nsecond')
      expectByteStable('a\nb\nc')
    })

    it('an escaped backslash at EOL is literal, and the newline after it is still a hard break', () => {
      expect(parse('a\\\\\nb')).toEqual(doc(paragraph(text('a\\'), hardBreak(), text('b'))))
    })

    it('backslash at end of input stays literal (CommonMark)', () => {
      expect(parse('end\\')).toEqual(doc(paragraph(text('end\\'))))
    })
  })

  describe('6. user-typed %29 in URLs (was decoded to `)` on every parse)', () => {
    it('md→doc: literal %29 in a URL is preserved in the href', () => {
      const result = parse('[x](https://e.com/a%29b)')
      const para = result.content?.[0] as ParagraphNode
      const first = para.content?.[0] as TextNode
      const linkMark = first.marks?.find((m) => m.type === 'link')
      expect(linkMark).toEqual({ type: 'link', attrs: { href: 'https://e.com/a%29b' } })
    })

    it('md→doc→md: user-typed %29 is byte-stable', () => {
      expectByteStable('[x](https://e.com/a%29b)')
    })

    it('doc→md→doc: unbalanced ) in href round-trips via backslash escape', () => {
      const original = doc(paragraph(linked('x', 'https://x.com/foo)bar')))
      expect(parse(serialize(original))).toEqual(original)
    })

    it('doc→md→doc: unbalanced ( in href round-trips (previously broke the link)', () => {
      const original = doc(paragraph(linked('x', 'https://x.com/a(b')))
      expect(serialize(original)).toBe('[x](https://x.com/a\\(b)')
      expect(parse(serialize(original))).toEqual(original)
    })

    it('doc→md→doc: literal backslash in href round-trips', () => {
      const original = doc(paragraph(linked('x', 'https://x.com/a\\b')))
      expect(parse(serialize(original))).toEqual(original)
    })

    it('legacy stored %29 escapes degrade gracefully (percent form kept, URL still valid)', () => {
      // Old serializer output for an unbalanced `)`. The new parser no longer
      // decodes it — the href keeps the (equivalent) percent-encoded form.
      const md = '[broken](https://x.com/foo%29bar)'
      expect(serialize(parse(md))).toBe(md)
    })
  })
})

// -- GFM task lists ---------------------------------------------------

describe('GFM task lists (#1435)', () => {
  describe('serialize: task block → GFM checkbox', () => {
    it('TODO → "- [ ] text"', () => {
      expect(serialize(doc(task('TODO', text('a'))))).toBe('- [ ] a')
    })

    it('DONE → "- [x] text"', () => {
      expect(serialize(doc(task('DONE', text('b'))))).toBe('- [x] b')
    })

    it('DOING → "- [/] text"', () => {
      expect(serialize(doc(task('DOING', text('c'))))).toBe('- [/] c')
    })

    it('CANCELLED → "- [-] text"', () => {
      expect(serialize(doc(task('CANCELLED', text('d'))))).toBe('- [-] d')
    })

    it('an empty task block still emits its marker', () => {
      expect(serialize(doc(task('TODO')))).toBe('- [ ]')
    })

    it('serializes inline marks inside the task text', () => {
      expect(serialize(doc(task('TODO', bold('x'))))).toBe('- [ ] **x**')
    })
  })

  describe('parse: GFM checkbox → task block', () => {
    it('"- [ ] a" → TODO block', () => {
      expect(parse('- [ ] a')).toEqual(doc(task('TODO', text('a'))))
    })

    it('"- [x] b" → DONE block (lowercase)', () => {
      expect(parse('- [x] b')).toEqual(doc(task('DONE', text('b'))))
    })

    it('"- [X] b" → DONE block (uppercase)', () => {
      expect(parse('- [X] b')).toEqual(doc(task('DONE', text('b'))))
    })

    it('"- [/] c" → DOING block', () => {
      expect(parse('- [/] c')).toEqual(doc(task('DOING', text('c'))))
    })

    it('"- [-] d" → CANCELLED block', () => {
      expect(parse('- [-] d')).toEqual(doc(task('CANCELLED', text('d'))))
    })

    it('"* [ ] a" (asterisk marker) → TODO block', () => {
      expect(parse('* [ ] a')).toEqual(doc(task('TODO', text('a'))))
    })

    it('a plain bullet (no checkbox) is NOT a task', () => {
      expect(parse('- item')).toEqual(doc(bulletList(listItem(paragraph(text('item'))))))
    })

    it('imports a multi-item GFM task list as separate task blocks', () => {
      expect(parse('- [ ] one\n- [x] two\n- [/] three\n- [-] four')).toEqual(
        doc(
          task('TODO', text('one')),
          task('DONE', text('two')),
          task('DOING', text('three')),
          task('CANCELLED', text('four')),
        ),
      )
    })

    it('a task list interleaved with plain bullets keeps each kind distinct', () => {
      expect(parse('- [ ] task\n- plain')).toEqual(
        doc(task('TODO', text('task')), bulletList(listItem(paragraph(text('plain'))))),
      )
    })

    it('an empty task marker with no trailing space parses back to a task (#1435)', () => {
      // The serializer emits an EMPTY task as `- [ ]` (no trailing space), so
      // the parser must recognise the trailing-space-less form too — otherwise
      // an empty task degrades to a `[ ]` bullet on round-trip.
      expect(parse('- [ ]')).toEqual(doc(task('TODO')))
      expect(parse('- [x]')).toEqual(doc(task('DONE')))
      expect(parse('- [/]')).toEqual(doc(task('DOING')))
      expect(parse('- [-]')).toEqual(doc(task('CANCELLED')))
    })

    it('a checkbox with no separating space before non-empty text is NOT a task', () => {
      // `- [x]nospace` lacks the GFM separator, so it stays a plain bullet.
      expect(parse('- [x]nospace')).toEqual(
        doc(bulletList(listItem(paragraph(text('[x]nospace'))))),
      )
    })
  })

  describe('round-trip: stable for every state', () => {
    for (const state of ['TODO', 'DOING', 'DONE', 'CANCELLED'] as const) {
      it(`doc→md→doc is stable for ${state}`, () => {
        const original = doc(task(state, text('do it')))
        expect(parse(serialize(original))).toEqual(original)
      })

      it(`md→doc→md is stable for ${state}`, () => {
        const md = serialize(doc(task(state, text('do it'))))
        expect(serialize(parse(md))).toBe(md)
      })

      it(`empty task round-trips for ${state} (#1435)`, () => {
        const original = doc(task(state))
        expect(parse(serialize(original))).toEqual(original)
      })
    }
  })
})

describe('block-node dispatch is single-sourced and exhaustive (#2219)', () => {
  // One representative node per BlockLevelNode kind, paired with a token its
  // serialization must contain. All block-level output flows through the shared
  // serializeBlockNode dispatch, which drives the top-level doc, blockquote
  // children, AND list-item children — so a block kind dropped at any of those
  // sites (the pre-#2219 silent-'' bug) is caught here at all three.
  const cases: { name: BlockLevelNode['type']; node: BlockLevelNode; token: string }[] = [
    { name: 'paragraph', node: paragraph(text('para')), token: 'para' },
    { name: 'heading', node: heading(2, text('Head')), token: '## Head' },
    { name: 'codeBlock', node: codeBlock('code()'), token: 'code()' },
    { name: 'blockquote', node: blockquote(paragraph(text('quote'))), token: 'quote' },
    { name: 'table', node: table(tableRow(tableCell(paragraph(text('cell'))))), token: 'cell' },
    { name: 'orderedList', node: orderedList(listItem(paragraph(text('one')))), token: '1. one' },
    { name: 'bulletList', node: bulletList(listItem(paragraph(text('bee')))), token: '- bee' },
    { name: 'horizontalRule', node: horizontalRule(), token: '---' },
    { name: 'math_block', node: { type: 'math_block', attrs: { latex: 'x^2' } }, token: 'x^2' },
  ]

  it('covers every BlockLevelNode kind', () => {
    // Runtime companion to the compile-time exhaustiveness of BLOCK_SERIALIZERS:
    // if a new block type is added to the union this count fails until a case is
    // added here (and the mapped-type table stops compiling until it has a
    // handler).
    expect(new Set(cases.map((c) => c.name)).size).toBe(9)
  })

  for (const { name, node, token } of cases) {
    it(`serializes ${name} at the top level`, () => {
      expect(serialize(doc(node))).toContain(token)
    })

    it(`serializes ${name} nested in a blockquote (no silent drop)`, () => {
      expect(serialize(doc(blockquote(node)))).toContain(token)
    })

    it(`serializes ${name} as a list-item block child (no silent drop)`, () => {
      expect(serialize(doc(bulletList(listItem(paragraph(text('lead')), node))))).toContain(token)
    })
  }
})
