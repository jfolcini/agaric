import { afterEach, describe, expect, it, vi } from 'vitest'

import { logger } from '@/lib/logger'
import {
  isLogseqGraph,
  logseqAliases,
  logseqGraph,
  logseqPropertyLines,
  logseqReferences,
  logseqRefKeys,
  logseqTagPages,
  logseqTitleProperty,
} from '@/lib/logseq-import'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isLogseqGraph', () => {
  it('reads a pick as a graph by its config, or by `pages/` and `journals/` at its root', () => {
    expect(isLogseqGraph(['logseq/config.edn', 'notes.md'])).toBe(true)
    expect(isLogseqGraph(['pages/a.md', 'journals/2026_10_21.md'])).toBe(true)
    expect(isLogseqGraph(['pages/a.md', 'b.md'])).toBe(false)
    expect(isLogseqGraph(['journals/2026_10_21.md'])).toBe(false)
    expect(isLogseqGraph(['sub/pages/a.md', 'sub/journals/b.md', 'sub/logseq/config.edn'])).toBe(
      false,
    )
  })
})

describe('logseqGraph titles', () => {
  const titles = (paths: string[], edn: string | null = null) => logseqGraph(edn, paths).titles

  it('titles a page by its file name alone: `___` a namespace, any `%XX` decoded', () => {
    expect(
      titles([
        'pages/a___b___c.md',
        'pages/What%3F.md',
        'pages/x%2Fy.md',
        'pages/Caf%C3%A9.md',
        'pages/100% done.md',
        'pages/sub/deep.md',
        'pages/v1.2.md',
      ]),
    ).toEqual(['a/b/c', 'What?', 'x/y', 'Café', '100% done', 'deep', 'v1.2'])
  })

  it('titles a journal by the day its file name names, else as a page', () => {
    expect(titles(['journals/2026_10_21.md', 'journals/2026_1_2.md', 'journals/notes.md'])).toEqual(
      ['2026-10-21', '2026_1_2', 'notes'],
    )
  })

  it('leaves a file outside `pages/` and `journals/` untitled', () => {
    expect(titles(['README.md', 'whiteboards/x.md'])).toEqual([null, null])
  })

  it('reads the journal file-name format from the config, never a commented one', () => {
    const custom = '{:journal/file-name-format "yyyy-MM-dd"\n :file/name-format :triple-lowbar}'
    expect(titles(['journals/2026-10-21.md', 'journals/2026_10_21.md'], custom)).toEqual([
      '2026-10-21',
      '2026_10_21',
    ])
    const commented = ';; :journal/file-name-format "yyyy-MM-dd"\n:file/name-format :triple-lowbar'
    expect(titles(['journals/2026-10-21.md', 'journals/2026_10_21.md'], commented)).toEqual([
      '2026-10-21',
      '2026-10-21',
    ])
  })

  it('reads a journal file name by its day tokens and literals, else as a page', () => {
    const quoted = `{:journal/file-name-format "'day' yyyy+M+d"\n :file/name-format :triple-lowbar}`
    expect(titles(['journals/day 2026+10+2.md', 'journals/day 2026+2+30.md'], quoted)).toEqual([
      '2026-10-02',
      'day 2026+2+30',
    ])
    const unsupported =
      '{:journal/file-name-format "yyyy_MMM_dd"\n :file/name-format :triple-lowbar}'
    expect(titles(['journals/2026_Oct_21.md'], unsupported)).toEqual(['2026_Oct_21'])
  })

  it('reads a `.` as the namespace in a graph of the legacy file-name format', () => {
    expect(titles(['pages/a.b.md', 'pages/a___b.md'], '{:meta/version 1}')).toEqual([
      'a/b',
      'a___b',
    ])
    expect(titles(['pages/a.b.md'], '{:file/name-format :triple-lowbar}')).toEqual(['a.b'])
  })
})

describe('logseqGraph journal links', () => {
  const paths = ['journals/2026_10_21.md', 'pages/a.md']

  it("links a journal's default title to its day, in any case, and leaves other names", () => {
    const { rewrite } = logseqGraph(null, paths)
    expect(rewrite('- [[Oct 21st, 2026]], [[ oct 21ST, 2026 ]] and [[Trip, 2026]]')).toBe(
      '- [[2026-10-21]], [[2026-10-21]] and [[Trip, 2026]]',
    )
  })

  it('links a day without a journal to that day, in the format of the graph', () => {
    expect(
      logseqGraph(null, ['pages/a.md']).rewrite(
        '- [[Jan 15th, 2027]], [[feb 29th, 2028]] and [[Feb 29th, 2027]]',
      ),
    ).toBe('- [[2027-01-15]], [[2028-02-29]] and [[Feb 29th, 2027]]')
    const edn = '{:journal/page-title-format "EEEE, dd.MM.yyyy"}'
    expect(logseqGraph(edn, paths).rewrite('[[Friday, 31.12.2027]] [[Monday, 31.12.2027]]')).toBe(
      '[[2027-12-31]] [[Monday, 31.12.2027]]',
    )
  })

  it('formats each journal with the configured title format', () => {
    const edn = '{:journal/page-title-format "yyyy-MM-dd EEE"}'
    expect(logseqGraph(edn, paths).rewrite('[[2026-10-21 Wed]] [[Oct 21st, 2026]]')).toBe(
      '[[2026-10-21]] [[Oct 21st, 2026]]',
    )
  })

  it("reads an older graph's `:date-formatter` when it has no title format", () => {
    const edn = '{:date-formatter "EEEE, dd.MM.yyyy"}'
    expect(logseqGraph(edn, paths).rewrite('[[Wednesday, 21.10.2026]]')).toBe('[[2026-10-21]]')
  })

  it('leaves journal links as written, with one warning, for a format it cannot write', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const edn = '{:journal/page-title-format "MMM do, YYYY"}'
    const { rewrite } = logseqGraph(edn, [...paths, 'journals/2026_10_22.md'])

    expect(rewrite('[[Oct 21st, 2026]]')).toBe('[[Oct 21st, 2026]]')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('leaves the links inside a code fence, a bullet one included', () => {
    const { rewrite } = logseqGraph(null, paths)
    const text = [
      '```',
      '[[Oct 21st, 2026]]',
      '```',
      '- ```md',
      '  [[Oct 21st, 2026]]',
      '  ```',
      '- [[Oct 21st, 2026]]',
    ].join('\n')

    expect(rewrite(text)).toBe(text.replace(/- \[\[Oct 21st, 2026\]\]$/, '- [[2026-10-21]]'))
  })
})

// A page the graph makes a tag is that tag's page.
describe('logseqTagPages', () => {
  it('maps each page under `pages/` whose title is a tag to its tag page, by the title lowercased', () => {
    const paths = ['pages/Project.md', 'pages/a___b.md', 'pages/plain.md', 'journals/x.md']
    const tags = new Set(['project', 'a/b', 'x'])

    expect(logseqTagPages(paths, ['Project', 'a/b', 'plain', 'x'], tags)).toEqual(
      new Map([
        ['project', 'Tag/Project'],
        ['a/b', 'Tag/a/b'],
      ]),
    )
    expect(logseqTagPages(paths, ['Project', 'a/b', 'plain', 'x'], new Set())).toEqual(new Map())
  })

  it('rewrites a link to a tag page, but not a `#[[tag]]` nor the names of a `tags::` or `alias::` line', () => {
    const { rewrite } = logseqGraph(null, ['pages/Project.md'])
    const tagPages = new Map([['project', 'Tag/Project']])
    const text = [
      'tags:: [[project]]',
      'alias:: [[Project]]',
      '- see [[project]], [[ Project ]] and #[[project]]',
      '  owner:: [[project]]',
      '  ```',
      '  [[project]]',
      '  ```',
    ].join('\n')

    expect(rewrite(text, tagPages).split('\n')).toEqual([
      'tags:: [[project]]',
      'alias:: [[Project]]',
      '- see [[Tag/Project]], [[Tag/Project]] and #[[project]]',
      '  owner:: [[Tag/Project]]',
      '  ```',
      '  [[project]]',
      '  ```',
    ])
  })
})

describe('logseqAliases', () => {
  it('reads the `alias::` names among the lines a page opens with', () => {
    expect(
      logseqAliases('title:: T\nalias:: Sweetgrass, [[Beta, Inc]], #tagged,\n\n- body'),
    ).toEqual(['Sweetgrass', 'Beta, Inc', 'tagged'])
    expect(logseqAliases('Alias:: a\r\naliases:: b\r\n- body')).toEqual(['a', 'b'])
  })

  it('reads none from a block or after prose', () => {
    expect(logseqAliases('- alias:: x')).toEqual([])
    expect(logseqAliases('intro\nalias:: x')).toEqual([])
  })
})

describe('logseqGraph alias links', () => {
  const { rewrite } = logseqGraph(null, ['pages/Reading.md'])
  const aliases = new Map([['sweetgrass', 'Reading/Braiding']])
  const link = (text: string) => rewrite(text, new Map(), aliases)

  it('links an alias to its page, showing the alias as it was written', () => {
    expect(link('- see [[Sweetgrass]] and [[ sweetGrass ]]')).toBe(
      '- see [[Reading/Braiding|Sweetgrass]] and [[Reading/Braiding|sweetGrass]]',
    )
  })

  it('writes no second label where Logseq gives one, nor in an embed', () => {
    expect(link('- [that book]([[Sweetgrass]]) {{embed [[Sweetgrass]]}}')).toBe(
      '- [that book]([[Reading/Braiding]]) {{embed [[Reading/Braiding]]}}',
    )
  })

  it('leaves a `#[[tag]]`, the names of a `tags::` or `alias::` line, and code', () => {
    const text =
      'alias:: [[Sweetgrass]]\ntags:: [[Sweetgrass]]\n- #[[Sweetgrass]]\n```\n[[Sweetgrass]]\n```'
    expect(link(text)).toBe(text)
  })
})

describe('logseqTitleProperty', () => {
  it("reads `title::` among the page's leading property lines", () => {
    expect(logseqTitleProperty('title:: My Page\nalias:: x\n\n- body')).toBe('My Page')
    expect(logseqTitleProperty('alias:: x\r\nTitle:: a/b\r\n- body')).toBe('a/b')
  })

  it('reads no title from a block, after prose, or when empty', () => {
    expect(logseqTitleProperty('- title:: x')).toBeNull()
    expect(logseqTitleProperty('intro\ntitle:: x')).toBeNull()
    expect(logseqTitleProperty('title::   \n- body')).toBeNull()
  })
})

describe("logseqGraph markup of Logseq's own", () => {
  const rewrite = (content: string) => logseqGraph(null, []).rewrite(content)

  it('makes a numbered item one of a numbered list, and drops its other `logseq.` properties', () => {
    expect(
      rewrite(
        '- one\n  logseq.order-list-type:: number\n\t- two\n\t  logseq.tldraw.page:: x\n- logseq.order-list-type:: number\n- logseq.other:: x',
      ),
    ).toBe('- one\n  listStyle:: ordered\n\t- two\n- 1.\n-')
  })

  it('writes a video or a post as its address, but neither one by an id nor code', () => {
    expect(
      rewrite(
        '- {{video https://youtu.be/x}} and {{tweet https://x.com/a/1 }}\n- {{youtube abc}} `{{video https://a.b}}`\n- ```\n  {{video https://a.b}}\n  ```',
      ),
    ).toBe(
      '- https://youtu.be/x and https://x.com/a/1\n- {{youtube abc}} `{{video https://a.b}}`\n- ```\n  {{video https://a.b}}\n  ```',
    )
  })

  it('parts the address of a video from text right after it', () => {
    expect(rewrite('- {{video https://youtu.be/x}}now')).toBe('- https://youtu.be/x now')
    expect(rewrite('- {{video https://youtu.be/x}}-now')).toBe('- https://youtu.be/x -now')
  })

  it('leaves the mark that closes a phrase on the address of its video', () => {
    expect(rewrite('- **{{video https://youtu.be/x}}**, ({{video https://youtu.be/y}})')).toBe(
      '- **https://youtu.be/x**, (https://youtu.be/y)',
    )
  })

  it("keeps a page's dates as `created` and `updated`, but no block's", () => {
    expect(
      rewrite(
        'title:: Atlas\ncreated-at:: 1609459200000\nupdated-at:: 1609545600000\nlast-modified-at:: 1609545600001\n\n- a\n  created-at:: 1609459200000',
      ),
    ).toBe(
      'title:: Atlas\ncreated:: 2021-01-01T00:00:00.000Z\nupdated:: 2021-01-02T00:00:00.000Z\nlast-modified-at:: 1609545600001\n\n- a\n  created-at:: 1609459200000',
    )
    expect(rewrite('created:: long ago\ncreated-at:: 1609459200000')).toBe(
      'created:: long ago\ncreated-at:: 1609459200000',
    )
    expect(rewrite('created-at:: spring')).toBe('created-at:: spring')
  })
})

describe('logseqRefKeys', () => {
  const keys = (...texts: string[]) => [...logseqRefKeys(texts.map(logseqPropertyLines))]

  it('takes a key whose every value is links to pages, however it is spelled', () => {
    expect(
      keys(
        'Owner:: [[Marta Vidal]]\n\n- task\n  owner:: [[Rui]], [[Ana]]\n  effort:: 3',
        '- reviewer:: [[Ana]]\n- ```\n  reviewer:: code\n  ```',
      ),
    ).toEqual(['owner', 'reviewer'])
  })

  it.each([
    ['words beside a link', 'owner:: [[Marta]] and Rui'],
    ['a page in a namespace', 'owner:: [[People/Marta]]'],
    ['a link to a heading', 'owner:: [[Marta#Address]]'],
    ['text elsewhere', 'owner:: [[Marta]]\n- owner:: nobody'],
    ['the names of the page or its tags', 'tags:: [[a]]\nalias:: [[b]]\ntitle:: [[c]]'],
    ['a key the app keeps', 'template:: [[a]]'],
  ])('takes none for %s', (_, text) => {
    expect(keys(text)).toEqual([])
  })

  it("answers a note's own keys as it spells them, and the pages they name", () => {
    expect(
      logseqReferences(
        'Owner:: [[Rui]]\n- owner:: [[Ana]], [[Rui]]\n- effort:: 3',
        new Set(['owner']),
      ),
    ).toEqual({ keys: ['Owner', 'owner'], names: ['Rui', 'Ana'] })
  })
})
