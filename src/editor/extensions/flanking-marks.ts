/**
 * The typed and pasted markdown shortcuts of a mark extension (`*word*`,
 * `__word__`, `~~word~~`, `==word==`, …) held to the flanking rule the parser
 * reads those delimiters with, so typing `5 * 3 = 15 and 2 *` stays
 * text and a typed `un*break*able` formats, as each would read back once
 * stored. The typed ones wait while code before them is still open (`` `a*b*c ``).
 */

import {
  type ExtendedRegExpMatchArray,
  InputRule,
  type Mark,
  markInputRule,
  markPasteRule,
  PasteRule,
  type Range,
} from '@tiptap/core'
import type { MarkType } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'

import { outsideUnclosedCode } from '@/editor/extensions/code-context'
import {
  codePointAt,
  codePointBefore,
  flankClass,
  runFlank,
  underscoreRunFlank,
} from '@/editor/markdown-common'

/**
 * `run`…`run` around text, matched wherever the parser could read it, not
 * only after whitespace as TipTap's stock rules ask, but as a whole run, so
 * the `*` rule does not fire inside a `**` being typed. Text with an edge
 * space never flanks, so it is not matched either, and a paste goes on to the
 * next span (`a == b and ==c==`). `match[1]` is the text.
 */
function spanPattern(run: string): string {
  const char = `[${run[0]}]`
  const text = `(?!\\s)[^${run[0]}]*[^${run[0]}\\s]`
  return `(?<!${char})${char}{${run.length}}(${text})${char}{${run.length}}`
}

/**
 * The code point beside `pos` in its textblock, `''` past its edge or an
 * inline atom. Outside a run, `''` flanks as the parser's line edge and a ref
 * token's bracket both do.
 */
function charBeside(state: EditorState, pos: number, side: 'before' | 'after'): string {
  const $pos = state.doc.resolve(pos)
  const node = side === 'before' ? $pos.nodeBefore : $pos.nodeAfter
  const text = node?.isText ? (node.text ?? '') : ''
  return side === 'before' ? codePointBefore(text, text.length) : codePointAt(text, 0)
}

/**
 * Whether `run` can open and close between `before` and `after`, by the rule
 * the parser reads its char with.
 */
function flanks(before: string, run: string, after: string) {
  return run.startsWith('_')
    ? underscoreRunFlank(before + run + after, before.length)
    : runFlank(flankClass(before), flankClass(after))
}

/** Whether `run` around `text`, from `from` to `to` in `state`, opens and closes where it sits. */
function delimitersFlank(
  state: EditorState,
  { from, to }: { from: number; to: number },
  run: string,
  text: string,
): boolean {
  return (
    flanks(charBeside(state, from, 'before'), run, codePointAt(text, 0)).canOpen &&
    flanks(codePointBefore(text, text.length), run, charBeside(state, to, 'after')).canClose
  )
}

/** Whether `pos` is in a web address, whose own signs a mark would take out of it. */
function inAddress(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos)
  return /https?:\/\/\S*$/i.test($pos.parent.textBetween(0, $pos.parentOffset, undefined, ' '))
}

/**
 * The rule that turns `run` typed around text into the marks `types`. What is typed next has the
 * marks the closing run was typed in, not those of the text it closes: `**bold *it***` ends both.
 */
function typedRule(run: string, types: readonly MarkType[]): InputRule {
  const find = new RegExp(`${spanPattern(run)}$`)
  const [first, ...others] = types as [MarkType, ...MarkType[]]
  const rule = markInputRule({ find, type: first })
  const handler = (props: {
    state: EditorState
    range: Range
    match: ExtendedRegExpMatchArray
  }) => {
    const { state, range } = props
    const text = props.match[1] ?? ''
    if (inAddress(state, range.from) || !delimitersFlank(state, range, run, text)) return null
    const typedIn = state.doc.resolve(range.to).marks()
    if (rule.handler(props as Parameters<typeof rule.handler>[0]) === null) return null
    for (const type of others) {
      state.tr.addMark(range.from, range.from + text.length, type.create())
    }
    state.tr.setStoredMarks(typedIn.filter((mark) => !types.includes(mark.type)))
    return undefined
  }
  return outsideUnclosedCode(new InputRule({ find, handler }))
}

/**
 * `mark` with a typed and a pasted shortcut for each of its delimiter `runs` (`['**', '__']`).
 * Bold's also type bold italic with one char more (`***both***`), which a paste reads as Markdown.
 */
export function withFlankingShortcuts<Options, Storage>(
  mark: Mark<Options, Storage>,
  runs: readonly string[],
): Mark<Options, Storage> {
  return mark.extend({
    addInputRules() {
      const italic = this.type.schema.marks['italic']
      return runs.flatMap((run) => [
        typedRule(run, [this.type]),
        ...(this.name === 'bold' && italic
          ? [typedRule(`${run}${run[0]}`, [this.type, italic])]
          : []),
      ])
    },
    addPasteRules() {
      // A match that does not flank is left as text; null instead would drop
      // every match of the paste for this rule.
      return runs.map((run) => {
        const rule = markPasteRule({ find: new RegExp(spanPattern(run), 'g'), type: this.type })
        return new PasteRule({
          find: rule.find,
          handler: (props) =>
            delimitersFlank(props.state, props.range, run, props.match[1] ?? '')
              ? rule.handler(props)
              : undefined,
        })
      })
    },
  })
}
