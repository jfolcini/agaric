/**
 * A query block's search-syntax text: which text a block is read as,
 * and the filter each token compiles to.
 */

import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'

import type { FilterExpr, FilterPrimitive, PropertyPredicate, LastEditedSpec } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import {
  compileQueryText,
  compileQueryTextWithTags,
  filterToQueryText,
  isLegacyQueryText,
  type QueryTextDeps,
  readQueryText,
  unescapeQueryText,
} from '@/lib/query-text'
import { serialize } from '@/lib/search-query'
import {
  addLeafToTree,
  builderTreeToFilterExpr,
  filterExprToBuilderTree,
  makeEmptyRoot,
} from '@/stores/advancedQuery'

const TAG_WORK = '01HZY3V9Q8K2M4N6P7R8S9T0VW'
const PAGE = '01HZY3V9Q8K2M4N6P7R8S9T0VZ'
const TAG_HOME = '01HZY3V9Q8K2M4N6P7R8S9T0VX'
const TAG_NESTED = '01HZY3V9Q8K2M4N6P7R8S9T0VY'

const deps: QueryTextDeps = {
  listTags: async () => [
    { tag_id: TAG_WORK, name: 'Work' },
    { tag_id: TAG_HOME, name: 'home' },
  ],
  findPage: async (title) => (title === 'Ursula K. Le Guin' ? PAGE : null),
}

/** The filter the builder writes for these leaves, added one by one to its root `And`. */
function built(...primitives: FilterPrimitive[]): FilterExpr {
  const root = primitives.reduce(
    (tree, primitive, i) => addLeafToTree(tree, [], primitive, i + 1),
    makeEmptyRoot(),
  )
  return builderTreeToFilterExpr(root)
}

async function compiled(text: string): Promise<FilterExpr> {
  const result = await compileQueryText(text, deps)
  if (!result.ok) throw new Error(`"${text}" did not compile: ${JSON.stringify(result.problems)}`)
  return result.filter
}

async function problems(text: string) {
  const result = await compileQueryText(text, deps)
  if (result.ok) throw new Error(`"${text}" compiled`)
  return result.problems
}

describe('isLegacyQueryText', () => {
  it.each([
    // A key only the older text reads, each of them.
    ['property:context=@office', true],
    ['type:tag expr:work', true],
    ['type:property key:status value:done', true],
    ['type:property key:priority value:1 operator:gt', true],
    ['type:property key:due date:2026-01-05', true],
    ['type:backlinks target:00000000000000000000PAGE01', true],
    ['expr:work', true],
    ['key:status', true],
    ['value:done', true],
    ['target:X', true],
    ['operator:eq', true],
    ['date:2026-01-05', true],
    // Beside search tokens, a legacy key still decides.
    ['property:k=v state:TODO', true],
    ['tag:#work property:k=v', true],
    ['tag:project-x property:todo_state=TODO', true],
    // Nothing but `tag:` words without `#`.
    ['tag:work', true],
    ['tag:work tag:personal', true],
    ['tag:foo tag:foo', true],
    ['tag:', true],
    ['tag:"work"', true],
    ['tag:work table:true', true],
    ['tag:work table:true columns:due_date,owner', true],
    ['  tag:work\t tag:x  ', true],
    // Words without a key, which the older text skips, do not decide.
    ['tag:work hello', true],
    [`tag:work #[${TAG_WORK}]`, true],
    ['tag:"my tag"', true],
    // A `#` makes it the search syntax.
    ['tag:#work', false],
    ['tag:work tag:#home', false],
    ['#work', false],
    [`#[${TAG_WORK}]`, false],
    ['tag:#"my tag"', false],
    // So does any other word: a search token, free text, an unknown key.
    ['tag:work state:TODO', false],
    ['tag:work\nstate:TODO', false],
    ['tag:work foo:bar', false],
    ['state:TODO', false],
    ['prop:status=done', false],
    ['under:#work', false],
    ['due:today', false],
    ['hello', false],
    ['todo:TODO', false],
    // Quoting: the older text splits on whitespace, quotes or not.
    ['"type:tag"', false],
    ['prop:k="x type:y"', true],
    // The block's Markdown escapes are decoded first.
    ['property:project\\=beta', true],
    ['tag:\\#\\[x\\]', false],
    // No filter word at all.
    ['', false],
    ['table:true', false],
  ])('%j is legacy: %s', (text, legacy) => {
    expect(isLegacyQueryText(text)).toBe(legacy)
  })

  // The search serializer writes `tag:#x`, so a search-syntax text written
  // back by it can never turn legacy.
  it('stays the search syntax through a parse and serialize round trip', async () => {
    const word = fc.constantFrom(
      'tag:work',
      'tag:#work',
      'tag:',
      'tag:#',
      '#work',
      '#',
      'state:TODO',
      'state:todo',
      'not-prop:k=',
      'prop:k="a b"',
      'under:#x',
      'due:2026-01-05',
      'due:today',
      'type:tag',
      'property:k=v',
      'expr:x',
      'table:true',
      'columns:a,b',
      'hello',
      '"a b"',
      '"',
      '""',
      '\\#\\[x\\]',
      `#[${TAG_WORK}]`,
    )
    const space = fc.constantFrom(' ', '  ', '\t', '\n', ' ')
    const text = fc.oneof(
      fc
        .array(fc.tuple(word, space), { minLength: 1, maxLength: 6 })
        .map((parts) => parts.flat().join('')),
      fc.string({ maxLength: 30 }),
    )
    await fc.assert(
      fc.property(text, (s) => {
        fc.pre(!isLegacyQueryText(s))
        expect(isLegacyQueryText(serialize(readQueryText(s).ast))).toBe(false)
      }),
      { numRuns: 500 },
    )
  })
})

describe('unescapeQueryText', () => {
  it('decodes the escapes the Markdown parser decodes, and no others', () => {
    expect(unescapeQueryText('prop:a\\_b=\\$5 \\#\\[x\\] \\\\ \\a')).toBe('prop:a_b=$5 #[x] \\ \\a')
  })
})

describe('compileQueryText: each token is the leaf the builder writes', () => {
  it.each<[string, FilterPrimitive]>([
    ['tag:#work', { type: 'Tag', tag: TAG_WORK }],
    ['#work', { type: 'Tag', tag: TAG_WORK }],
    ['tag:#WORK', { type: 'Tag', tag: TAG_WORK }],
    ['tag:#"home"', { type: 'Tag', tag: TAG_HOME }],
    [`#[${TAG_HOME}]`, { type: 'Tag', tag: TAG_HOME }],
    ['state:TODO', { type: 'State', values: ['TODO'], is_null: false, exclude: false }],
    ['state:none', { type: 'State', values: [], is_null: true, exclude: false }],
    ['state:NONE', { type: 'State', values: [], is_null: true, exclude: false }],
    ['not-state:DONE', { type: 'State', values: ['DONE'], is_null: false, exclude: true }],
    ['not-state:none', { type: 'State', values: [], is_null: true, exclude: true }],
    ['priority:1', { type: 'Priority', values: ['1'], is_null: false, exclude: false }],
    ['priority:none', { type: 'Priority', values: [], is_null: true, exclude: false }],
    ['not-priority:3', { type: 'Priority', values: ['3'], is_null: false, exclude: true }],
    [
      'prop:status=done',
      {
        type: 'HasProperty',
        key: 'status',
        predicate: { type: 'Eq', value: { type: 'Text', value: 'done' } },
      },
    ],
    [
      'prop:status="in progress"',
      {
        type: 'HasProperty',
        key: 'status',
        predicate: { type: 'Eq', value: { type: 'Text', value: 'in progress' } },
      },
    ],
    [
      'prop:effort=3.5',
      {
        type: 'HasProperty',
        key: 'effort',
        predicate: { type: 'Eq', value: { type: 'Num', value: 3.5 } },
      },
    ],
    [
      'prop:deadline=2026-01-05',
      {
        type: 'HasProperty',
        key: 'deadline',
        predicate: { type: 'Eq', value: { type: 'Date', value: '2026-01-05' } },
      },
    ],
    ['prop:status=', { type: 'HasProperty', key: 'status', predicate: { type: 'Exists' } }],
    [
      'not-prop:status=done',
      {
        type: 'HasProperty',
        key: 'status',
        predicate: { type: 'Ne', value: { type: 'Text', value: 'done' } },
      },
    ],
    ['not-prop:status=', { type: 'HasProperty', key: 'status', predicate: { type: 'NotExists' } }],
    ['due:<2026-01-05', { type: 'DueDate', predicate: { type: 'Before', date: '2026-01-05' } }],
    [
      'due:<=2026-01-05',
      { type: 'DueDate', predicate: { type: 'OnOrBefore', date: '2026-01-05' } },
    ],
    ['due:=2026-01-05', { type: 'DueDate', predicate: { type: 'On', date: '2026-01-05' } }],
    ['due:2026-01-05', { type: 'DueDate', predicate: { type: 'On', date: '2026-01-05' } }],
    ['due:>=2026-01-05', { type: 'DueDate', predicate: { type: 'OnOrAfter', date: '2026-01-05' } }],
    ['due:>2026-01-05', { type: 'DueDate', predicate: { type: 'After', date: '2026-01-05' } }],
    ['due:none', { type: 'DueDate', predicate: { type: 'IsNull' } }],
    ['scheduled:2026-01-05', { type: 'Scheduled', predicate: { type: 'On', date: '2026-01-05' } }],
    [
      'scheduled:<2026-01-05',
      { type: 'Scheduled', predicate: { type: 'Before', date: '2026-01-05' } },
    ],
    ['scheduled:NONE', { type: 'Scheduled', predicate: { type: 'IsNull' } }],
  ])('%s', async (text, primitive) => {
    expect(await compiled(text)).toEqual(built(primitive))
  })

  it('ANDs the tokens: tags one leaf each, states and priorities one leaf per sign', async () => {
    expect(
      await compiled(
        'tag:#work #home #work state:TODO state:DOING state:TODO not-state:none priority:1 prop:a=b not-prop:c= due:<2026-01-05 scheduled:none',
      ),
    ).toEqual(
      built(
        { type: 'Tag', tag: TAG_WORK },
        { type: 'Tag', tag: TAG_HOME },
        { type: 'State', values: ['TODO', 'DOING'], is_null: false, exclude: false },
        { type: 'State', values: [], is_null: true, exclude: true },
        { type: 'Priority', values: ['1'], is_null: false, exclude: false },
        {
          type: 'HasProperty',
          key: 'a',
          predicate: { type: 'Eq', value: { type: 'Text', value: 'b' } },
        },
        { type: 'HasProperty', key: 'c', predicate: { type: 'NotExists' } },
        { type: 'DueDate', predicate: { type: 'Before', date: '2026-01-05' } },
        { type: 'Scheduled', predicate: { type: 'IsNull' } },
      ),
    )
  })

  it('a name no tag holds is any of the tags nested under it (#6760)', async () => {
    const nested: QueryTextDeps = {
      listTags: async () => [
        { tag_id: TAG_WORK, name: 'Projects/web' },
        { tag_id: TAG_HOME, name: 'projects/api' },
        { tag_id: 'LOOKALIKE', name: 'projectsx' },
        { tag_id: 'SITE', name: 'projects/web/site' },
      ],
      findPage: deps.findPage,
    }
    const tag = (id: string): FilterExpr => ({ type: 'Leaf', primitive: { type: 'Tag', tag: id } })
    expect(await compileQueryText('state:TODO tag:#projects', nested)).toEqual({
      ok: true,
      filter: {
        type: 'And',
        children: [
          {
            type: 'Leaf',
            primitive: { type: 'State', values: ['TODO'], is_null: false, exclude: false },
          },
          { type: 'Or', children: [tag(TAG_WORK), tag(TAG_HOME), tag('SITE')] },
        ],
      },
      fulltext: '',
      // The builder would save the `Or` as today's tags.
      textOnly: true,
    })
    // A name a tag holds is that tag's one leaf: the engine finds the nested ones.
    expect(await compileQueryText('tag:#projects/web', nested)).toEqual({
      ok: true,
      filter: { type: 'And', children: [tag(TAG_WORK)] },
      fulltext: '',
      textOnly: false,
    })
  })

  it('reads the text the block stores: escapes decoded, view words left out', async () => {
    expect(await compiled('prop:a\\_b=c table:true columns:due_date,owner')).toEqual(
      built({
        type: 'HasProperty',
        key: 'a_b',
        predicate: { type: 'Eq', value: { type: 'Text', value: 'c' } },
      }),
    )
  })

  it('looks up only the tags and page titles named in the text', async () => {
    const listTags = vi.fn(deps.listTags)
    const findPage = vi.fn(deps.findPage)
    await compileQueryText(`#[${TAG_WORK}] links-to:[[${PAGE}]]`, { listTags, findPage })
    expect(listTags).not.toHaveBeenCalled()
    expect(findPage).not.toHaveBeenCalled()
    await compileQueryText('#work prop:by=[[A]] OR links-to:[[A]]', { listTags, findPage })
    expect(listTags).toHaveBeenCalledTimes(1)
    expect(findPage.mock.calls.map(([title]) => title)).toEqual(['A'])
  })

  it('finds a page by its title, on each side of an OR too', async () => {
    const byAuthor: FilterPrimitive = {
      type: 'HasProperty',
      key: 'author',
      predicate: { type: 'Eq', value: { type: 'Ref', value: PAGE } },
    }
    const links: FilterPrimitive = { type: 'LinksTo', target: PAGE }
    expect(await compiled('prop:author=[[Ursula K. Le Guin]]')).toEqual(built(byAuthor))
    expect(
      await compiled('prop:author=[[Ursula K. Le Guin]] OR links-to:[[Ursula K. Le Guin]]'),
    ).toEqual({
      type: 'Or',
      children: [byAuthor, links].map((primitive) => ({ type: 'Leaf', primitive })),
    })
  })

  it.each(['links-to:[[Nobody]]', 'NOT links-to:[[Nobody]]'])(
    'names the page %s asks for that the space has not',
    async (text) => {
      expect(await compileQueryText(text, deps)).toEqual({
        ok: false,
        problems: [
          {
            token: 'links-to:[[Nobody]]',
            column: text.indexOf('links-to') + 1,
            message: t('query.text.unknownPage', { name: 'Nobody' }),
          },
        ],
      })
    },
  )
})

describe('compileQueryText: the tokens a query block refused before #6742', () => {
  const tags = [
    { tag_id: TAG_WORK, name: 'Work' },
    { tag_id: TAG_HOME, name: 'home' },
  ]
  // A Wednesday.
  const today = new Date(2026, 10, 18)
  const run = (text: string) => {
    const result = compileQueryTextWithTags(text, tags, today)
    if (!result.ok) throw new Error(`"${text}" did not compile: ${JSON.stringify(result.problems)}`)
    return result
  }
  const glob = (pattern: string, exclude = false): FilterExpr => ({
    type: 'Leaf',
    primitive: { type: 'PathGlob', pattern, exclude },
  })

  it.each<[string, FilterPrimitive['type'], object]>([
    ['today', 'DueDate', { type: 'Between', from: '2026-11-18', to: '2026-11-18' }],
    ['yesterday', 'DueDate', { type: 'Between', from: '2026-11-17', to: '2026-11-17' }],
    ['overdue', 'DueDate', { type: 'Before', date: '2026-11-18' }],
    ['older', 'DueDate', { type: 'Before', date: '2026-10-19' }],
    ['this-week', 'DueDate', { type: 'Between', from: '2026-11-16', to: '2026-11-22' }],
    ['next-week', 'DueDate', { type: 'Between', from: '2026-11-23', to: '2026-11-29' }],
    ['this-month', 'DueDate', { type: 'Between', from: '2026-11-01', to: '2026-11-30' }],
    ['this-week', 'Scheduled', { type: 'Between', from: '2026-11-16', to: '2026-11-22' }],
  ])(
    'a relative date, %s, is the dates it names on the day the query runs',
    (name, type, predicate) => {
      const result = run(`${type === 'DueDate' ? 'due' : 'scheduled'}:${name}`)
      expect(result.filter).toEqual(built({ type, predicate } as FilterPrimitive))
      // The builder's form has it, as the word.
      expect(result.textOnly).toBe(false)
    },
  )

  it('a relative date moves with the day: the week of a Sunday ends on it, the next starts after', () => {
    const due = (day: Date) => compileQueryTextWithTags('due:this-week', [], day)
    expect(due(new Date(2026, 10, 22))).toMatchObject({
      filter: built({
        type: 'DueDate',
        predicate: { type: 'Between', from: '2026-11-16', to: '2026-11-22' },
      }),
    })
    expect(due(new Date(2026, 10, 23))).toMatchObject({
      filter: built({
        type: 'DueDate',
        predicate: { type: 'Between', from: '2026-11-23', to: '2026-11-29' },
      }),
    })
  })

  it('a week follows the week-start setting: a Sunday start runs Sunday to Saturday', () => {
    localStorage.setItem('week-start-preference', '0')
    try {
      expect(run('due:this-week').filter).toEqual(
        built({
          type: 'DueDate',
          predicate: { type: 'Between', from: '2026-11-15', to: '2026-11-21' },
        }),
      )
      expect(run('due:next-week').filter).toEqual(
        built({
          type: 'DueDate',
          predicate: { type: 'Between', from: '2026-11-22', to: '2026-11-28' },
        }),
      )
      // On a Sunday its own week starts that day.
      expect(compileQueryTextWithTags('due:this-week', [], new Date(2026, 10, 22))).toMatchObject({
        filter: built({
          type: 'DueDate',
          predicate: { type: 'Between', from: '2026-11-22', to: '2026-11-28' },
        }),
      })
    } finally {
      localStorage.removeItem('week-start-preference')
    }
  })

  it('free text is the full-text term, beside the filters and alone', () => {
    expect(run('state:TODO meeting notes')).toEqual({
      ok: true,
      filter: built({ type: 'State', values: ['TODO'], is_null: false, exclude: false }),
      fulltext: 'meeting notes',
      textOnly: true,
    })
    expect(run('meeting')).toEqual({
      ok: true,
      filter: { type: 'And', children: [] },
      fulltext: 'meeting',
      textOnly: true,
    })
  })

  it('under: is the tag attached, inline or inherited', () => {
    const result = run('under:#work under:#home')
    expect(result.filter).toEqual(
      built({ type: 'TagUnder', tag: TAG_WORK }, { type: 'TagUnder', tag: TAG_HOME }),
    )
    expect(result.textOnly).toBe(true)
    expect(compileQueryTextWithTags('under:#nope', tags, today)).toEqual({
      ok: false,
      problems: [
        { token: 'under:#nope', column: 1, message: t('query.text.unknownTag', { name: 'nope' }) },
      ],
    })
  })

  it('not-tag: is the complement of the tag attached, even beside under:', () => {
    const not = (tag: string): FilterExpr => ({
      type: 'Not',
      child: { type: 'Leaf', primitive: { type: 'Tag', tag } },
    })
    const result = run('under:#work not-tag:#home')
    expect(result.filter).toEqual({
      type: 'And',
      children: [{ type: 'Leaf', primitive: { type: 'TagUnder', tag: TAG_WORK } }, not(TAG_HOME)],
    })
    expect(result.textOnly).toBe(true)
    expect(compileQueryTextWithTags('not-tag:#nope', tags, today)).toEqual({
      ok: false,
      problems: [
        {
          token: 'not-tag:#nope',
          column: 1,
          message: t('query.text.unknownTag', { name: 'nope' }),
        },
      ],
    })
  })

  it('path: is the patterns search binds; several page names are any of them', () => {
    expect(run('path:Journal').filter).toEqual({ type: 'And', children: [glob('*journal*')] })
    expect(run('path:"Old Notes/*"').filter).toEqual({
      type: 'And',
      children: [glob('old notes/*')],
    })
    expect(run('path:{Work,Home}/* path:Inbox state:TODO')).toEqual({
      ok: true,
      filter: {
        type: 'And',
        children: [
          { type: 'Or', children: [glob('work/*'), glob('home/*'), glob('*inbox*')] },
          {
            type: 'Leaf',
            primitive: { type: 'State', values: ['TODO'], is_null: false, exclude: false },
          },
        ],
      },
      fulltext: '',
      textOnly: false,
    })
  })

  it('not-path: leaves out a block on any of its page names', () => {
    expect(run('not-path:Journal/*,Archive not-path:Old').filter).toEqual({
      type: 'And',
      children: [glob('journal/*', true), glob('*archive*', true), glob('*old*', true)],
    })
  })

  it('a page name search would refuse is named with its column', () => {
    // Each entry expands to the cap; together they pass it.
    const wide = `path:${'{a,b}'.repeat(6)},${'{c,d}'.repeat(6)}`
    const result = compileQueryTextWithTags(`state:TODO ${wide}`, tags, today)
    expect(result).toEqual({
      ok: false,
      problems: [
        { token: wide, column: 12, message: expect.stringContaining('expansion exceeded cap') },
      ],
    })
  })
})

describe('compileQueryText: what it cannot run, named with its column', () => {
  it('a token the parser refuses, with its message: states are written as the parser spells them', async () => {
    expect(await problems('tag:#work state:todo')).toEqual([
      {
        token: 'state:todo',
        column: 11,
        message: t('searchQuery.unknownState', { value: 'todo' }),
      },
    ])
  })

  it('a word with a key no filter has, which search reads as text', async () => {
    expect(await problems('state:TODO foo:bar')).toEqual([
      { token: 'foo:bar', column: 12, message: "unknown filter key 'foo:'" },
    ])
    // Without an OR a parenthesis is text, and so is the word it stands on.
    for (const text of ['budget (re:plan)', '(state:TODO) roof', '(tag:#a)']) {
      expect(await problems(text).catch(String)).toContain('compiled')
    }
    expect(await problems('call (Re: budget) NOT (draft)').catch(String)).toContain('compiled')
    // The parentheses of a group are not part of its words.
    expect(await problems('NOT (foo:bar)')).toHaveLength(1)
    expect(await problems('NOT ((foo:bar) baz:c) (a:b)')).toMatchObject([
      { token: 'foo:bar' },
      { token: 'baz:c' },
    ])
    expect(await problems('(foo:bar OR baz)')).toContainEqual({
      token: 'foo:bar',
      column: 2,
      message: "unknown filter key 'foo:'",
    })
  })

  it('an incomplete token', async () => {
    expect(await problems('due:<2026-0')).toEqual([
      {
        token: 'due:<2026-0',
        column: 1,
        message: t('searchQuery.dateExpectedAfterOperator', { op: '<', rest: '2026-0' }),
      },
    ])
  })

  it('a tag the space has no tag of that name for', async () => {
    expect(await problems('state:TODO tag:#nope')).toEqual([
      { token: 'tag:#nope', column: 12, message: t('query.text.unknownTag', { name: 'nope' }) },
    ])
  })

  it('counts columns in the text as the editor shows it, view words included', async () => {
    expect(await problems('table:true prop:a\\_b=c tag:#x')).toEqual([
      { token: 'tag:#x', column: 23, message: t('query.text.unknownTag', { name: 'x' }) },
    ])
  })

  it('nothing to run: a block of view words alone runs nothing rather than everything', async () => {
    expect(await problems('table:true columns:a')).toEqual([])
  })
})

describe('compileQueryText: OR between conditions (#6742)', () => {
  const tags = [
    { tag_id: TAG_WORK, name: 'Work' },
    { tag_id: TAG_HOME, name: 'home' },
    { tag_id: TAG_NESTED, name: 'projects/web' },
  ]
  const leaf = (primitive: FilterPrimitive): FilterExpr => ({ type: 'Leaf', primitive })
  const todo = leaf({ type: 'State', values: ['TODO'], is_null: false, exclude: false })
  const run = (text: string) => {
    const result = compileQueryTextWithTags(text, tags)
    if (!result.ok) throw new Error(`"${text}" did not compile: ${JSON.stringify(result.problems)}`)
    return result
  }

  it('compiles the implicit AND tighter than OR, each AND run as a flat text', () => {
    expect(run('state:TODO tag:#work OR tag:#home')).toEqual({
      ok: true,
      filter: {
        type: 'Or',
        children: [
          { type: 'And', children: [leaf({ type: 'Tag', tag: TAG_WORK }), todo] },
          leaf({ type: 'Tag', tag: TAG_HOME }),
        ],
      },
      fulltext: '',
      textOnly: false,
    })
  })

  it.each([
    ['state:TODO OR path:" , "', { type: 'Or', children: [todo, { type: 'And', children: [] }] }],
    ['NOT path:" , "', { type: 'Not', child: { type: 'And', children: [] } }],
    ['NOT not-path:" , "', { type: 'Not', child: { type: 'And', children: [] } }],
  ] satisfies [string, FilterExpr][])(
    'a page name with nothing in it leaves nothing out: %s (#7855)',
    (text, filter) => {
      expect(run(text).filter).toEqual(filter)
    },
  )

  it('compiles a group, and repeated states within a run OR as they always did', () => {
    expect(run('state:TODO state:DOING (tag:#work OR priority:1)').filter).toEqual({
      type: 'And',
      children: [
        leaf({ type: 'State', values: ['TODO', 'DOING'], is_null: false, exclude: false }),
        {
          type: 'Or',
          children: [
            leaf({ type: 'Tag', tag: TAG_WORK }),
            leaf({ type: 'Priority', values: ['1'], is_null: false, exclude: false }),
          ],
        },
      ],
    })
  })

  it('compiles each tag on its own: tag: beside under: across an OR', () => {
    const result = run('tag:#work OR under:#projects')
    expect(result.filter).toEqual({
      type: 'Or',
      children: [
        leaf({ type: 'Tag', tag: TAG_WORK }),
        { type: 'Or', children: [leaf({ type: 'TagUnder', tag: TAG_NESTED })] },
      ],
    })
    // `under:` and a name standing for its nested tags have no form control.
    expect(result.textOnly).toBe(true)
  })

  it('compiles a not-tag: in a run as the complement of its tag', () => {
    expect(run('tag:#work not-tag:#projects OR tag:#home').filter).toEqual({
      type: 'Or',
      children: [
        {
          type: 'And',
          children: [
            leaf({ type: 'Tag', tag: TAG_WORK }),
            {
              type: 'Not',
              child: { type: 'Or', children: [leaf({ type: 'Tag', tag: TAG_NESTED })] },
            },
          ],
        },
        leaf({ type: 'Tag', tag: TAG_HOME }),
      ],
    })
  })

  it('keeps free text beside a group as the full-text term', () => {
    const result = run('meeting (tag:#work OR tag:#home)')
    expect(result.fulltext).toBe('meeting')
    expect(result.textOnly).toBe(true)
  })

  it('names what it cannot run with its column: a word in an OR of filters, an unknown tag', () => {
    expect(compileQueryTextWithTags('notes tag:#work OR tag:#nope', tags)).toEqual({
      ok: false,
      problems: [
        { token: 'notes', column: 1, message: t('searchQuery.textBesideFilterOr') },
        { token: 'tag:#nope', column: 20, message: t('query.text.unknownTag', { name: 'nope' }) },
      ],
    })
  })
})

describe('filterToQueryText: the text the builder saves', () => {
  const text = (value: string): FilterPrimitive => ({
    type: 'HasProperty',
    key: 'k',
    predicate: { type: 'Eq', value: { type: 'Text', value } },
  })
  const todo: FilterPrimitive = { type: 'State', values: ['TODO'], is_null: false, exclude: false }
  const prop = (predicate: PropertyPredicate): FilterPrimitive => ({
    type: 'HasProperty',
    key: 'k',
    predicate,
  })

  it('writes a page-name pattern as the builder holds it, which finds the same pages', () => {
    const pattern = (value: string) => built({ type: 'PathGlob', pattern: value, exclude: false })
    expect(filterToQueryText(pattern('Projects'))).toBe('path:Projects')
    expect(compileQueryTextWithTags('path:Projects', [])).toEqual({
      ok: true,
      filter: pattern('*projects*'),
      fulltext: '',
      textOnly: false,
    })
    expect(filterToQueryText(pattern('{A,B} notes'))).toBe('path:"{A,B} notes"')
    const nothingInIt = pattern(' , ')
    expect(filterToQueryText({ type: 'Not', child: nothingInIt })).toBe('NOT path:" , "')
  })

  it('leaves a range of property values to the text, which the form has no control for', () => {
    const range = built(
      prop({
        type: 'Between',
        from: { type: 'Num', value: 1 },
        to: { type: 'Num', value: 5 },
      }),
    )
    expect(filterToQueryText(range)).toBe('prop:k=1..5')
    expect(compileQueryTextWithTags('prop:k=1..5', [])).toEqual({
      ok: true,
      filter: range,
      fulltext: '',
      textOnly: true,
    })
    expect(compileQueryTextWithTags('not-prop:k=1..5', [])).toMatchObject({ textOnly: true })
    // Text that looks like a range, which the form can hold.
    expect(compileQueryTextWithTags('prop:k~=1..5', [])).toMatchObject({ textOnly: false })
  })

  /** The leaves of a root `And`, in an order that does not depend on theirs. */
  function leafSet(filter: FilterExpr): string[] {
    if (filter.type !== 'And') throw new Error('not an And')
    return filter.children.map((child) => JSON.stringify(child)).toSorted()
  }

  /** `filter` with nested nodes of one kind flattened, a single child unwrapped and children sorted. */
  function sortedTree(filter: FilterExpr): unknown {
    if (filter.type === 'Leaf') {
      const { primitive } = filter
      return 'matcher' in primitive
        ? { ...primitive, matcher: sortedTree(primitive.matcher) }
        : filter
    }
    if (filter.type === 'Not') return { not: sortedTree(filter.child) }
    const children = filter.children
      .map(sortedTree)
      .flatMap((c) =>
        typeof c === 'object' && c !== null && filter.type in c
          ? ((c as Record<string, unknown[]>)[filter.type] ?? [])
          : [c],
      )
      .toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    return children.length === 1 ? children[0] : { [filter.type]: children }
  }

  it.each<[FilterPrimitive, string]>([
    [{ type: 'Tag', tag: TAG_WORK }, `#[${TAG_WORK}]`],
    [todo, 'state:TODO'],
    [
      { type: 'State', values: ['TODO', 'DOING'], is_null: true, exclude: false },
      'state:TODO state:DOING state:none',
    ],
    [{ type: 'State', values: ['DONE'], is_null: false, exclude: true }, 'not-state:DONE'],
    [{ type: 'Priority', values: ['1'], is_null: false, exclude: false }, 'priority:1'],
    [{ type: 'Priority', values: [], is_null: true, exclude: true }, 'not-priority:none'],
    [text('done'), 'prop:k=done'],
    [text('in progress'), 'prop:k="in progress"'],
    [
      {
        type: 'HasProperty',
        key: 'k',
        predicate: { type: 'Eq', value: { type: 'Num', value: 3.5 } },
      },
      'prop:k=3.5',
    ],
    [
      {
        type: 'HasProperty',
        key: 'k',
        predicate: { type: 'Ne', value: { type: 'Date', value: '2026-01-05' } },
      },
      'not-prop:k=2026-01-05',
    ],
    [{ type: 'HasProperty', key: 'k', predicate: { type: 'Exists' } }, 'prop:k='],
    [{ type: 'HasProperty', key: 'k', predicate: { type: 'NotExists' } }, 'not-prop:k='],
    [{ type: 'DueDate', predicate: { type: 'Before', date: '2026-01-05' } }, 'due:<2026-01-05'],
    [
      { type: 'DueDate', predicate: { type: 'OnOrBefore', date: '2026-01-05' } },
      'due:<=2026-01-05',
    ],
    [{ type: 'DueDate', predicate: { type: 'On', date: '2026-01-05' } }, 'due:2026-01-05'],
    [{ type: 'DueDate', predicate: { type: 'OnOrAfter', date: '2026-01-05' } }, 'due:>=2026-01-05'],
    [
      { type: 'Scheduled', predicate: { type: 'After', date: '2026-01-05' } },
      'scheduled:>2026-01-05',
    ],
    [{ type: 'Scheduled', predicate: { type: 'IsNull' } }, 'scheduled:none'],
    [{ type: 'LastEdited', spec: { type: 'Rolling', days: 1 } }, 'edited:today'],
    [{ type: 'LastEdited', spec: { type: 'Rolling', days: 7 } }, 'edited:this-week'],
    [{ type: 'LastEdited', spec: { type: 'Rolling', days: 30 } }, 'edited:this-month'],
    [{ type: 'LastEdited', spec: { days: 30, type: 'OlderThan' } }, 'edited:older'],
    [{ type: 'LastEdited', spec: { type: 'Rolling', days: 14 } }, 'edited:14d'],
    [prop({ type: 'Lt', value: { type: 'Num', value: 4 } }), 'prop:k<4'],
    [prop({ type: 'Lte', value: { type: 'Num', value: 4 } }), 'prop:k<=4'],
    [prop({ type: 'Gt', value: { type: 'Date', value: '2026-01-05' } }), 'prop:k>2026-01-05'],
    [prop({ type: 'Gte', value: { type: 'Num', value: -4.5 } }), 'prop:k>=-4.5'],
    [prop({ type: 'Contains', value: { type: 'Text', value: 'a b' } }), 'prop:k~="a b"'],
    [prop({ type: 'StartsWith', value: { type: 'Text', value: 'a' } }), 'prop:k^=a'],
    [prop({ type: 'Eq', value: { type: 'Ref', value: PAGE } }), `prop:k=[[${PAGE}]]`],
    [prop({ type: 'Ne', value: { type: 'Ref', value: PAGE } }), `not-prop:k=[[${PAGE}]]`],
    [text('5'), 'prop:k="5"'],
    [text('2026-01-05'), 'prop:k="2026-01-05"'],
    [text('1..5'), 'prop:k="1..5"'],
    [text('true'), 'prop:k=true'],
    [
      { type: 'Scheduled', predicate: { type: 'Between', from: '2026-01-01', to: '2026-01-05' } },
      'scheduled:2026-01-01..2026-01-05',
    ],
    [{ type: 'Created', after: '2026-01-05', before: null }, 'created:>=2026-01-05'],
    [{ type: 'Created', after: null, before: '2026-01-05' }, 'created:<2026-01-05'],
    [{ type: 'Created', after: '2026-01-05', before: '2026-01-06' }, 'created:2026-01-05'],
    [
      { type: 'Created', after: '2026-01-05', before: '2026-02-01' },
      'created:2026-01-05..2026-01-31',
    ],
    [
      { type: 'BlockType', values: ['page', 'tag'], exclude: false },
      'block-type:page block-type:tag',
    ],
    [{ type: 'BlockType', values: ['page'], exclude: true }, 'not-block-type:page'],
    [{ type: 'LinksTo', target: PAGE }, `links-to:[[${PAGE}]]`],
    [{ type: 'LinkedFrom', source: PAGE }, `linked-from:[[${PAGE}]]`],
    [{ type: 'PathGlob', pattern: '*projects*', exclude: false }, 'path:*projects*'],
    [{ type: 'PathGlob', pattern: '*my notes*', exclude: true }, 'not-path:"*my notes*"'],
  ])('%j is %s, and reads back as itself', (primitive, expected) => {
    const filter = built(primitive)
    expect(filterToQueryText(filter)).toBe(expected)
    expect(compileQueryTextWithTags(expected, [])).toEqual({
      ok: true,
      filter,
      fulltext: '',
      textOnly: false,
    })
  })

  it('writes the leaves in the builder order; the builder reopens the same filter', () => {
    const filter = built(
      todo,
      { type: 'Tag', tag: TAG_WORK },
      { type: 'DueDate', predicate: { type: 'IsNull' } },
      text('done'),
    )
    const written = filterToQueryText(filter)
    expect(written).toBe(`state:TODO #[${TAG_WORK}] due:none prop:k=done`)
    const read = compileQueryTextWithTags(written ?? '', [])
    if (!read.ok) throw new Error('did not compile')
    const reopened = builderTreeToFilterExpr(filterExprToBuilderTree(read.filter, () => 0))
    expect(leafSet(reopened)).toEqual(leafSet(filter))
  })

  // An OR between leaves, and parentheses for an OR inside an AND.
  const asLeaf = (primitive: FilterPrimitive): FilterExpr => ({ type: 'Leaf', primitive })
  const work = asLeaf({ type: 'Tag', tag: TAG_WORK })
  const home = asLeaf({ type: 'Tag', tag: TAG_HOME })
  it.each<[string, FilterExpr, string]>([
    [
      'an Or',
      { type: 'Or', children: [asLeaf(todo), asLeaf(text('a'))] },
      'state:TODO OR prop:k=a',
    ],
    [
      'an Or inside an And',
      { type: 'And', children: [asLeaf(todo), { type: 'Or', children: [work, home] }] },
      `state:TODO (#[${TAG_WORK}] OR #[${TAG_HOME}])`,
    ],
    [
      'a negated leaf',
      { type: 'And', children: [{ type: 'Not', child: asLeaf(todo) }] },
      'NOT state:TODO',
    ],
    ['a negated tag', { type: 'Not', child: work }, `not-tag:#[${TAG_WORK}]`],
    [
      'a negated Or',
      { type: 'Not', child: { type: 'Or', children: [asLeaf(todo), asLeaf(text('a'))] } },
      'NOT (state:TODO OR prop:k=a)',
    ],
    [
      'a negated And beside another filter',
      {
        type: 'And',
        children: [home, { type: 'Not', child: { type: 'And', children: [asLeaf(todo), work] } }],
      },
      `#[${TAG_HOME}] NOT (state:TODO #[${TAG_WORK}])`,
    ],
    [
      'a negated leaf of two words',
      { type: 'Not', child: asLeaf({ ...todo, values: ['TODO', 'DOING'] }) },
      'NOT (state:TODO state:DOING)',
    ],
    [
      'a negated group of one',
      { type: 'Not', child: { type: 'And', children: [asLeaf(todo)] } },
      'NOT state:TODO',
    ],
    [
      'a negation twice',
      { type: 'Not', child: { type: 'Not', child: asLeaf(todo) } },
      'NOT NOT state:TODO',
    ],
    [
      'an And inside an Or',
      { type: 'Or', children: [{ type: 'And', children: [asLeaf(todo), work] }, home] },
      `state:TODO #[${TAG_WORK}] OR #[${TAG_HOME}]`,
    ],
    ['a nested group of one', { type: 'And', children: [built(todo)] }, 'state:TODO'],
    [
      'an Or inside an Or',
      { type: 'Or', children: [asLeaf(todo), { type: 'Or', children: [work, home] }] },
      `state:TODO OR #[${TAG_WORK}] OR #[${TAG_HOME}]`,
    ],
  ])('%s is written as text, and reads back as the same tree', (_name, filter, expected) => {
    expect(filterToQueryText(filter)).toBe(expected)
    const read = compileQueryTextWithTags(expected, [])
    if (!read.ok) throw new Error('did not compile')
    expect(sortedTree(read.filter)).toEqual(sortedTree(filter))
  })

  it.each<[string, FilterExpr]>([
    ['an empty Or', { type: 'And', children: [asLeaf(todo), { type: 'Or', children: [] }] }],
    ['no filter', built()],
    ['a tag matched inline too', built({ type: 'TagOrRef', tag: TAG_WORK })],
    ['an order on text', built(prop({ type: 'Gt', value: { type: 'Text', value: 'a' } }))],
    [
      'a creation date the text cannot name',
      built({ type: 'Created', after: 'soon', before: null }),
    ],
    ['a creation date alone in its field', built({ type: 'Created', after: null, before: null })],
    [
      'a block type of a newer build',
      built({ type: 'BlockType', values: ['canvas'], exclude: false }),
    ],
    ['a page that is not an id', built({ type: 'LinksTo', target: 'work' })],
    [
      'a parent whose own filter has no text',
      built({ type: 'HasParentMatching', matcher: asLeaf({ type: 'Tag', tag: 'work' }) }),
    ],
    // The text would read these back as another filter.
    ['text holding a Markdown escape', built(text('a\\*b'))],
    [
      'a page name holding a Markdown escape',
      built({ type: 'PathGlob', pattern: 'a\\*b', exclude: false }),
    ],
    ['text holding a legacy key', built(text('x type:y'))],
    ['text holding a quote', built(text('a "b" c'))],
    ['two state leaves, which the text would merge', built(todo, { ...todo, values: ['DOING'] })],
    ['a tag named twice', built({ type: 'Tag', tag: TAG_WORK }, { type: 'Tag', tag: TAG_WORK })],
    ['a tag that is not an id', built({ type: 'Tag', tag: 'work' })],
    ['a state the search syntax rejects', built({ ...todo, values: ['todo'] })],
    [
      'two due dates',
      built(
        { type: 'DueDate', predicate: { type: 'OnOrAfter', date: '2026-01-01' } },
        { type: 'DueDate', predicate: { type: 'Before', date: '2026-01-05' } },
      ),
    ],
  ])('%s stays a v2 payload', (_name, filter) => {
    expect(filterToQueryText(filter)).toBeNull()
  })

  const either: FilterExpr = { type: 'Or', children: [asLeaf(todo), work] }
  it.each<[string, string, FilterExpr, string]>([
    ['words alone', 'budget', built(), 'budget'],
    [
      'words and conditions',
      'budget',
      built(todo, { type: 'Tag', tag: TAG_WORK }),
      `budget state:TODO #[${TAG_WORK}]`,
    ],
    ['a phrase', '"annual  budget" plan', built(todo), '"annual  budget" plan state:TODO'],
    ['an OR of words alone', 'budget OR plan', built(), 'budget OR plan'],
    ['an OR of words', 'budget OR plan', built(todo), '(budget OR plan) state:TODO'],
    ['a phrase holding OR, in parentheses', '("a OR b")', built(todo), '("a OR b") state:TODO'],
    ['an OR of conditions', 'budget', either, `budget (state:TODO OR #[${TAG_WORK}])`],
    ['an OR of each', 'budget OR plan', either, `(budget OR plan) (state:TODO OR #[${TAG_WORK}])`],
    [
      'any of one condition',
      'budget',
      { type: 'Or', children: [asLeaf(todo)] },
      'budget state:TODO',
    ],
    ['spaces around the words', '  budget ', built(todo), 'budget state:TODO'],
  ])('writes %s first, and reads both back', (_name, fulltext, filter, expected) => {
    expect(filterToQueryText(filter, fulltext)).toBe(expected)
    const read = compileQueryTextWithTags(expected, [])
    if (!read.ok) throw new Error('did not compile')
    expect(read.fulltext).toBe(fulltext.trim())
    expect(sortedTree(read.filter)).toEqual(sortedTree(filter))
  })

  it.each<[string, string, FilterExpr]>([
    ['a word that reads as a filter', 'state:TODO', built()],
    ['such a word beside its own filter', 'state:TODO', built(todo)],
    ['a word that reads as a view word', 'budget table:true', built(todo)],
    ['a word of the older text', 'type:tag', built(todo)],
    ['a word holding a Markdown escape', 'a\\*b', built(todo)],
    ['words beside a filter with no text', 'budget', built({ type: 'TagOrRef', tag: TAG_WORK })],
    ['words beside a group that matches nothing', 'budget', { type: 'Or', children: [] }],
  ])('has no text for %s', (_name, fulltext, filter) => {
    expect(filterToQueryText(filter, fulltext)).toBeNull()
  })

  it.each<LastEditedSpec>([
    { type: 'OlderThan', days: 14 },
    { type: 'Rolling', days: 0 },
    { type: 'Range', start: '2026-01-01', end: '2026-01-31' },
  ])('leaves the window %j, which `edited:` cannot say, to the payload', (spec) => {
    expect(filterToQueryText(built({ type: 'LastEdited', spec }))).toBeNull()
  })

  it('keeps an edited: date as typed text, on each side of an OR too', () => {
    for (const typed of ['edited:2026-01-05', 'edited:<2026-01-05 OR state:TODO']) {
      expect(compileQueryTextWithTags(typed, [])).toMatchObject({ ok: true, textOnly: true })
    }
    expect(compileQueryTextWithTags('edited:7d OR state:TODO', [])).toMatchObject({
      ok: true,
      textOnly: false,
    })
  })

  it.each<[FilterPrimitive, string]>([
    [{ type: 'DueDate', predicate: { type: 'On', date: 'this-week' } }, 'due:this-week'],
    [{ type: 'Scheduled', predicate: { type: 'On', date: 'overdue' } }, 'scheduled:overdue'],
    [{ type: 'LinksTo', target: 'this-page' }, 'links-to:this-page'],
  ])('writes the word a form kept, %j', (primitive, word) => {
    expect(filterToQueryText(built(primitive))).toBe(word)
  })

  it('never writes a text that reads back as another filter, or as the older text', async () => {
    const value = fc.oneof(
      fc.constantFrom(
        'done',
        'in progress',
        '5',
        'today',
        'this-page',
        'today..2026-01-05',
        'a*b',
        'x type:y',
        'tag:z',
        '"q"',
        'a}}b',
        '',
      ),
      fc.string({ maxLength: 12 }),
    )
    const key = fc.oneof(fc.constantFrom('k', 'a_b', 'my key', 'k=v'), fc.string({ maxLength: 6 }))
    const state = fc.constantFrom('TODO', 'DOING', 'DONE', 'todo', 'none', 'x y')
    const date = fc.constantFrom('2026-01-05', '2026-13-40', 'today', '')
    const leaf: fc.Arbitrary<FilterPrimitive> = fc.oneof(
      fc.constantFrom(TAG_WORK, TAG_HOME, 'work').map((tag) => ({ type: 'Tag' as const, tag })),
      fc.record({
        type: fc.constantFrom('State' as const, 'Priority' as const),
        values: fc.array(state, { maxLength: 3 }),
        is_null: fc.boolean(),
        exclude: fc.boolean(),
      }),
      fc
        .tuple(
          key,
          fc.oneof(
            value.map((v) => ({ type: 'Text' as const, value: v })),
            // `+ 0` makes -0 a 0: a filter travels as JSON, which has no -0.
            fc.double({ noNaN: true }).map((v) => ({ type: 'Num' as const, value: v + 0 })),
            date.map((v) => ({ type: 'Date' as const, value: v })),
            fc.constantFrom(PAGE, 'A page').map((v) => ({ type: 'Ref' as const, value: v })),
          ),
          fc.constantFrom(
            'Eq' as const,
            'Ne' as const,
            'Lt' as const,
            'Lte' as const,
            'Gt' as const,
            'Gte' as const,
            'Contains' as const,
            'StartsWith' as const,
          ),
        )
        .map(([k, v, type]) => ({
          type: 'HasProperty' as const,
          key: k,
          predicate: { type, value: v },
        })),
      fc.tuple(key, fc.integer(), fc.integer()).map(([k, from, to]) => ({
        type: 'HasProperty' as const,
        key: k,
        predicate: {
          type: 'Between' as const,
          from: { type: 'Num' as const, value: from },
          to: { type: 'Num' as const, value: to },
        },
      })),
      fc
        .tuple(fc.option(date), fc.option(date))
        .map(([after, before]) => ({ type: 'Created' as const, after, before })),
      fc
        .tuple(fc.array(fc.constantFrom('page', 'todo', 'x'), { maxLength: 2 }), fc.boolean())
        .map(([values, exclude]) => ({ type: 'BlockType' as const, values, exclude })),
      fc.constantFrom(PAGE, 'A page').map((target) => ({ type: 'LinksTo' as const, target })),
      fc.tuple(key, fc.constantFrom('Exists' as const, 'NotExists' as const)).map(([k, type]) => ({
        type: 'HasProperty' as const,
        key: k,
        predicate: { type },
      })),
      fc
        .tuple(
          fc.constantFrom('DueDate' as const, 'Scheduled' as const),
          fc.constantFrom('Before' as const, 'On' as const, 'After' as const),
          date,
        )
        .map(([type, op, d]) => ({ type, predicate: { type: op, date: d } })),
      fc
        .tuple(
          fc.constantFrom('Rolling' as const, 'OlderThan' as const),
          fc.constantFrom(0, 1, 14, 30),
        )
        .map(([type, days]) => ({ type: 'LastEdited' as const, spec: { type, days } })),
    )
    // Trees of And and Or over those leaves, as the builder's groups nest.
    const relation = fc.constantFrom(
      { type: 'HasParentMatching' as const },
      { type: 'Related' as const, by: { type: 'Page' as const } },
      { type: 'Related' as const, by: { type: 'LinksTo' as const } },
      { type: 'Related' as const, by: { type: 'LinkedFrom' as const } },
      { type: 'Related' as const, by: { type: 'Below' as const } },
      { type: 'Related' as const, by: { type: 'Property' as const, key: 'k' } },
      { type: 'Related' as const, by: { type: 'Property' as const, key: 'my key' } },
    )
    const { tree } = fc.letrec<{ tree: FilterExpr }>((tie) => ({
      tree: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        fc
          .oneof(
            leaf,
            fc.constantFrom<FilterPrimitive>(
              { type: 'Tag', tag: TAG_WORK },
              { type: 'Tag', tag: TAG_HOME },
              todo,
              { type: 'Priority', values: ['1'], is_null: false, exclude: false },
              text('done'),
            ),
          )
          .map((primitive): FilterExpr => ({ type: 'Leaf', primitive })),
        fc
          .tuple(
            fc.constantFrom('And' as const, 'Or' as const),
            fc.array(tie('tree'), { maxLength: 3 }),
          )
          .map(([type, children]): FilterExpr => ({ type, children })),
        tie('tree').map((child): FilterExpr => ({ type: 'Not', child })),
        fc.tuple(relation, tie('tree')).map(([by, matcher]) => asLeaf({ ...by, matcher })),
      ),
    }))
    let written = 0
    let writtenWithOr = 0
    let writtenWithNot = 0
    let writtenWithRelation = 0
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.array(leaf, { maxLength: 4 }).map((primitives) => built(...primitives)),
          tree.map((root): FilterExpr => ({ type: 'And', children: [root] })),
          // An Or at the root, so a written OR is common rather than a tail the guard below can miss.
          fc
            .array(tree, { minLength: 2, maxLength: 3 })
            .map((children): FilterExpr => ({ type: 'And', children: [{ type: 'Or', children }] })),
        ),
        (filter) => {
          const queryText = filterToQueryText(filter)
          if (queryText === null) return
          written += 1
          if (queryText.includes(' OR ')) writtenWithOr += 1
          if (queryText.includes('NOT ')) writtenWithNot += 1
          if (queryText.includes(':(')) writtenWithRelation += 1
          expect(isLegacyQueryText(queryText)).toBe(false)
          // As the builder reads it, `today` and `this-page` staying the words they are.
          const read = compileQueryTextWithTags(queryText, [], null, new Map([['', 'this-page']]))
          if (!read.ok) throw new Error(`"${queryText}" did not compile`)
          expect(sortedTree(read.filter)).toEqual(sortedTree(filter))
        },
      ),
      { numRuns: 2000 },
    )
    // The property is vacuous if nothing was ever written as text.
    expect(written).toBeGreaterThan(100)
    expect(writtenWithOr).toBeGreaterThan(20)
    expect(writtenWithNot).toBeGreaterThan(20)
    expect(writtenWithRelation).toBeGreaterThan(20)
  })
})

describe('this-page', () => {
  const names = { listTags: async () => [], findPage: async () => null }

  it('is the page the block is on, wherever a filter takes a page', async () => {
    const leaf = (primitive: unknown) => ({ type: 'Leaf', primitive })
    await expect(
      compileQueryText(
        'links-to:this-page linked-from:this-page prop:client=this-page on-page:(links-to:this-page)',
        names,
        'PAGE_1',
      ),
    ).resolves.toEqual({
      ok: true,
      fulltext: '',
      textOnly: false,
      filter: {
        type: 'And',
        children: [
          leaf({ type: 'LinksTo', target: 'PAGE_1' }),
          leaf({ type: 'LinkedFrom', source: 'PAGE_1' }),
          leaf({
            type: 'HasProperty',
            key: 'client',
            predicate: { type: 'Eq', value: { type: 'Ref', value: 'PAGE_1' } },
          }),
          leaf({
            type: 'Related',
            by: { type: 'Page' },
            matcher: { type: 'And', children: [leaf({ type: 'LinksTo', target: 'PAGE_1' })] },
          }),
        ],
      },
    })
  })

  it.each([
    ['prop:finished=today', true],
    ['prop:finished>=today', true],
    ['prop:finished="today"', false],
    ['prop:finished~=today', false],
    ['due:tomorrow', true],
    ['due:15-dec', true],
    ['due:2026-12-15', false],
  ])('%s opens as text: %s', async (text, textOnly) => {
    await expect(compileQueryText(text, names, 'PAGE_1')).resolves.toMatchObject({
      ok: true,
      textOnly,
    })
  })

  it('is a problem at its word where there is no page', async () => {
    await expect(compileQueryText('state:TODO links-to:this-page', names)).resolves.toEqual({
      ok: false,
      problems: [{ token: 'links-to:this-page', column: 12, message: t('query.text.noThisPage') }],
    })
  })
})
