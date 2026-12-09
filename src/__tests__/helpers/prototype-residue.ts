/**
 * Cross-file DOM prototype leak guard.
 *
 * happy-dom shares its element classes between the windows `vmForks` gives
 * each test file, so a stub assigned to `Element.prototype` and never restored
 * stays on for every later file in the worker (session 4692: a
 * `scrollIntoView = vi.fn()` reached `DiffDisplay`'s tests).
 * `src/test-setup.ts` snapshots the shared prototypes and, after the file's
 * last test, restores anything that changed and fails the file, naming it.
 */

interface Snapshot {
  name: string
  proto: object
  descriptors: Map<PropertyKey, PropertyDescriptor>
}

function ownDescriptors(proto: object): Map<PropertyKey, PropertyDescriptor> {
  return new Map(
    Reflect.ownKeys(proto).map((key) => [
      key,
      Reflect.getOwnPropertyDescriptor(proto, key) as PropertyDescriptor,
    ]),
  )
}

const DESCRIPTOR_FIELDS = ['value', 'get', 'set', 'writable', 'enumerable', 'configurable'] as const

function sameDescriptor(a: PropertyDescriptor | undefined, b: PropertyDescriptor | undefined) {
  if (a === undefined || b === undefined) return a === b
  return DESCRIPTOR_FIELDS.every((field) => Object.is(a[field], b[field]))
}

/**
 * Record the own properties of each prototype. The returned function restores
 * every property added, replaced or deleted since, and returns their names.
 */
export function snapshotPrototypes(prototypes: Readonly<Record<string, object>>): () => string[] {
  const snapshots: Snapshot[] = Object.entries(prototypes).map(([name, proto]) => ({
    name,
    proto,
    descriptors: ownDescriptors(proto),
  }))
  return () => {
    const leaked: string[] = []
    for (const { name, proto, descriptors } of snapshots) {
      const now = ownDescriptors(proto)
      for (const key of new Set([...descriptors.keys(), ...now.keys()])) {
        const before = descriptors.get(key)
        if (sameDescriptor(before, now.get(key))) continue
        leaked.push(`${name}.${String(key)}`)
        if (before === undefined) Reflect.deleteProperty(proto, key)
        else Reflect.defineProperty(proto, key, before)
      }
    }
    return leaked
  }
}

export function prototypeLeakMessage(leaked: readonly string[]): string {
  return (
    `This file left ${leaked.length === 1 ? 'a DOM prototype property' : 'DOM prototype properties'} ` +
    `changed after its last test: ${leaked.join(', ')}.\n` +
    'happy-dom shares its element classes between the test files of a worker, so the change ' +
    'would have reached every later file. It has been restored; fix the test that made it: ' +
    "stub with `vi.spyOn(Element.prototype, '…').mockImplementation(…)` and call " +
    '`mockRestore()` when the test ends, never by assignment.'
  )
}
