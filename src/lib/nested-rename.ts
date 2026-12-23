/**
 * What a rename means for the names under the old one: a folder in Pages and a
 * nested tag are only a shared start of names, so *Health/Meal plan* stays under
 * *Health* unless it is renamed too. `renameNested` (`@/stores/nested-rename`)
 * asks from outside React, so the open question lives here and
 * `NestedRenameDialog`, mounted once by `App`, shows it.
 */

import { useSyncExternalStore } from 'react'

import { nameKey } from '@/lib/name-tokens'

export interface NestedRename {
  id: string
  from: string
  to: string
}

export interface NestedRenamePlan {
  renames: NestedRename[]
  /** Those that keep their name, since another page or tag holds the new one. */
  taken: NestedRename[]
}

/**
 * The names under `from` at every depth, and what each becomes once `from` is
 * `to`. `names` are all of the space's; `fold` is what the view nests them by.
 */
export function planNestedRenames(
  names: readonly { id: string; name: string }[],
  from: string,
  to: string,
  fold: (name: string) => string = (name) => name,
): NestedRenamePlan {
  // The renamed one itself, which the list can still hold under its old name.
  const own = new Set([nameKey(from), nameKey(to)])
  const others = names.filter(({ name }) => !own.has(nameKey(name)))
  const prefix = fold(`${from}/`)
  const under = others
    .filter(({ name }) => fold(name).startsWith(prefix))
    .map(({ id, name }) => ({ id, from: name, to: `${to}${name.slice(from.length)}` }))
  // One left out keeps its name, which another may have been about to take.
  let renames = under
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
  return { renames, taken: under.filter((rename) => !renames.includes(rename)) }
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
