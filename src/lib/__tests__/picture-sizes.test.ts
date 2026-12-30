import { expect, it } from 'vitest'

import { pictureSize, rememberPictureSize } from '@/lib/picture-sizes'

it('forgets the picture first seen longest ago, past 500', () => {
  for (let n = 0; n <= 500; n++) rememberPictureSize(`p${n}`, { width: n + 1, height: 9 })
  expect(pictureSize('p0')).toBeNull()
  expect(pictureSize('p1')).toEqual({ width: 2, height: 9 })
  expect(pictureSize('p500')).toEqual({ width: 501, height: 9 })
})

it('keeps no size for a picture that has none', () => {
  rememberPictureSize('svg', { width: 0, height: 0 })
  expect(pictureSize('svg')).toBeNull()
})
