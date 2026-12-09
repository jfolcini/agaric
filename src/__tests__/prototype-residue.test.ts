import { expect, it } from 'vitest'

import { snapshotPrototypes } from '@/__tests__/helpers/prototype-residue'

function method(): string {
  return 'original'
}

it('names and restores every property added, replaced or deleted since the snapshot', () => {
  const proto: Record<string, unknown> = { kept: method, replaced: method, deleted: method }
  const restore = snapshotPrototypes({ 'Fake.prototype': proto })

  proto['added'] = () => 'stub'
  proto['replaced'] = () => 'stub'
  delete proto['deleted']

  expect(restore()).toEqual([
    'Fake.prototype.replaced',
    'Fake.prototype.deleted',
    'Fake.prototype.added',
  ])
  expect(proto).toEqual({ kept: method, replaced: method, deleted: method })
  expect(restore()).toEqual([])
})
