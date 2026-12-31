/**
 * What a rename means for the names under the old one: a folder in Pages and a
 * nested tag are only a shared start of names, so *Health/Meal plan* stays under
 * *Health* unless it is renamed too. `renameNested` (`@/stores/nested-rename`)
 * asks from outside React, so the open question lives here and
 * `NestedRenameDialog`, mounted once by `App`, shows it.
 */

import { useSyncExternalStore } from 'react'

import { nameKey } from '@/lib/name-tokens'
import { foldAsciiUppercase } from '@/lib/sqlite-collation'

export interface NestedRename {
  id: string
  from: string
  to: string
}

export interface NestedRenamePlan {
  renames: NestedRename[]
  /** Those that keep their name, since another page or tag holds the new one. */
  taken: NestedRename[]
  /** Tags that keep their name, since it holds a space, which a new tag name cannot. */
  spaced: NestedRename[]
}

/**
 * The names under `from` at every depth, and what each becomes once `from` is
 * `to`. `names` are all of the space's. Tags nest in any capitals, pages do not.
 * Of a `folder` none is renamed already, so a page titled `from` is one of those to rename.
 */
export function planNestedRenames(
  kind: 'pages' | 'tags',
  names: readonly { id: string; name: string }[],
  from: string,
  to: string,
  folder = false,
): NestedRenamePlan {
  // The renamed one itself, which the list can still hold under its old name.
  const own = new Set(folder ? [] : [nameKey(from), nameKey(to)])
  const others = names.filter(({ name }) => !own.has(nameKey(name)))
  const fold = (name: string) => (kind === 'tags' ? foldAsciiUppercase(name) : name)
  const prefix = fold(`${from}/`)
  const under = others
    .filter(({ name }) => fold(name).startsWith(prefix) || (folder && name === from))
    .map(({ id, name }) => ({ id, from: name, to: `${to}${name.slice(from.length)}` }))
    // New capitals can be the ones a nested tag has already.
    .filter((rename) => rename.to !== rename.from)
  const spaced = kind === 'tags' ? under.filter((rename) => /\s/.test(rename.to)) : []
  // One left out keeps its name, which another may have been about to take.
  let renames = under.filter((rename) => !spaced.includes(rename))
  for (let before = -1; before !== renames.length;) {
    before = renames.length
    const moving = new Set(renames.map(({ id }) => id))
    const held = new Set(others.filter(({ id }) => !moving.has(id)).map((n) => nameKey(n.name)))
    renames = renames.filter((rename) => {
      const key = nameKey(rename.to)
      if (held.has(key)) return false
      held.add(key)
      return true
    })
  }
  const taken = under.filter((rename) => !renames.includes(rename) && !spaced.includes(rename))
  return { renames, taken, spaced }
}

export interface NestedRenameQuestion extends NestedRenamePlan {
  kind: 'pages' | 'tags'
  /** The first answer counts: whether they are renamed too. */
  answer: (rename: boolean) => void
}

let open: NestedRenameQuestion | null = null
const listeners = new Set<() => void>()

function show(question: NestedRenameQuestion | null): void {
  open = question
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Ask whether `plan` is carried out, answering a question still open with no. */
export function askNestedRename(
  kind: NestedRenameQuestion['kind'],
  plan: NestedRenamePlan,
): Promise<boolean> {
  open?.answer(false)
  return new Promise((resolve) => {
    show({
      ...plan,
      kind,
      answer: (rename) => {
        show(null)
        resolve(rename)
      },
    })
  })
}

/** The question to show, if one is open. */
export function useNestedRenameQuestion(): NestedRenameQuestion | null {
  return useSyncExternalStore(subscribe, () => open)
}
