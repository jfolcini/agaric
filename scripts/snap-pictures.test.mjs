import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import { picture } from './lib/store-pictures.mjs'
import { bind, run } from './snap-pictures.mjs'

// Made with pymacaroons, which snapcraft uses: a root, its discharge, and
// `root.prepare_for_request(discharge)`.
const ROOT =
  'MDAxZmxvY2F0aW9uIGRhc2hib2FyZC5leGFtcGxlCjAwMTRpZGVudGlmaWVyIHJvb3QKMDAxMmNpZCBjYXZlYXQgaWQKMDA1MXZpZCCC_pym10XslGHSiG3o4AyKdI_8QTgT0lF5H3aK65UxdmNCSjEnojjTeFQGrfpA2v1Ph0T0UPpzCrVeQZJCUcsAMBR-FkgIjAAKMDAxNWNsIGxvZ2luLmV4YW1wbGUKMDAyZnNpZ25hdHVyZSDK0ZxW-0UE3IP2ehabvkAd4F8i5zGj4dEBOtsKM1h7hwo'
const DISCHARGE =
  'MDAxYmxvY2F0aW9uIGxvZ2luLmV4YW1wbGUKMDAxOWlkZW50aWZpZXIgY2F2ZWF0IGlkCjAwMjNjaWQgbG9naW4uZXhhbXBsZXxleHBpcmVzfDIwMzAKMDAyZnNpZ25hdHVyZSCTB-lN-wSqQlr1z3z_3oESK0MgUCn6m_a1ELmrnx3Msgo'
const BOUND =
  'MDAxYmxvY2F0aW9uIGxvZ2luLmV4YW1wbGUKMDAxOWlkZW50aWZpZXIgY2F2ZWF0IGlkCjAwMjNjaWQgbG9naW4uZXhhbXBsZXxleHBpcmVzfDIwMzAKMDAyZnNpZ25hdHVyZSAhhR3rOjJabOh6gJEdJ4r59V5fMzCmiqnnKZL78WRh7Qo'

const LOGIN = Buffer.from(
  JSON.stringify({ t: 'u1-macaroon', v: { r: ROOT, d: 'an old discharge' } }),
).toString('base64')

const held = (type, name, hash = name) => ({ type, filename: name, url: `https://x/${name}`, hash })
const ours = (type, name) => held(type, name, picture(name).sha256)
const ICON = held('icon', 'icon.png')
const SHOTS = ['day.png', 'page.png', 'week.png', 'looks.png']

/** Stands in for the login server and the store, which holds `pictures`. */
function store(t, pictures) {
  const sent = []
  const log = t.mock.method(console, 'log', () => {})
  t.mock.method(globalThis, 'fetch', (url, init) => {
    sent.push({ url, ...init })
    if (url === 'https://login.ubuntu.com/api/v2/tokens/refresh') {
      assert.deepEqual(JSON.parse(init.body), { discharge_macaroon: 'an old discharge' })
      return Response.json({ discharge_macaroon: DISCHARGE })
    }
    return pictures instanceof Response ? pictures : Response.json(pictures)
  })
  return { sent, printed: () => log.mock.calls.map((call) => call.arguments.join(' ')).join('\n') }
}

void test('the discharge is bound to its root as snapcraft binds it', () => {
  assert.equal(bind(ROOT, DISCHARGE), BOUND)
  assert.throws(() => bind(ROOT, 'AAAA'), /format/)
})

void test('list prints what the store holds, with the refreshed login, and sends nothing', async (t) => {
  const { sent, printed } = store(t, [ICON, held('screenshot', 'old.png')])
  await run('list', LOGIN)

  assert.deepEqual(
    sent.map(({ method }) => method),
    ['POST', undefined],
  )
  assert.equal(sent[1].headers.Authorization, `Macaroon root=${ROOT}, discharge=${BOUND}`)
  assert.equal(printed(), 'icon  icon.png  icon.png\nscreenshot  old.png  old.png')
})

void test('upload sends only the pictures the store lacks, in order, and names the icon', async (t) => {
  const { sent } = store(t, [
    held('screenshot', 'old.png'),
    ICON,
    ours('screenshot', 'week.png'),
    held('banner', 'old-banner.png'),
  ])
  await run('upload', LOGIN)

  const { method, body } = sent.at(-1)
  assert.equal(method, 'PUT')
  const info = JSON.parse(body.get('info'))
  assert.deepEqual(info[0], ICON)
  const sentAs = (name) => [name, picture(name).sha256]
  assert.deepEqual(
    info.slice(1).map(({ type, filename, hash }) => [type, filename, hash]),
    [['banner', ...sentAs('banner.png')], ...SHOTS.map((name) => ['screenshot', ...sentAs(name)])],
  )
  const files = [...body.keys()].filter((key) => key !== 'info')
  assert.deepEqual(files, ['banner.png', 'day.png', 'page.png', 'looks.png'])
  for (const key of files) {
    const bytes = Buffer.from(await body.get(key).arrayBuffer())
    const { hash } = info.find((entry) => entry.key === key)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
  }
})

void test('upload sends nothing when the store holds the same pictures', async (t) => {
  const { sent } = store(t, [
    ours('banner', 'banner.png'),
    ICON,
    ...SHOTS.map((name) => ours('screenshot', name)),
  ])
  await run('upload', LOGIN)
  assert.equal(sent.filter(({ method }) => method === 'PUT').length, 0)
})

void test('screenshots in another order are sent again, without a file', async (t) => {
  const { sent } = store(t, [
    ours('banner', 'banner.png'),
    ...SHOTS.toReversed().map((name) => ours('screenshot', name)),
  ])
  await run('upload', LOGIN)
  const { body } = sent.at(-1)
  assert.deepEqual([...body.keys()], ['info'])
  assert.deepEqual(
    JSON.parse(body.get('info')).map(({ filename }) => filename),
    ['banner.png', ...SHOTS],
  )
})

void test('a missing permission is said in the words of the store, and a bad login without its text', async (t) => {
  const message = 'Permission is required: package_upload'
  store(t, Response.json({ error_list: [{ message }] }, { status: 403 }))
  await assert.rejects(run('list', LOGIN), {
    message: `Reading the Snap Store's pictures: 403 ${message}`,
  })
  await assert.rejects(run('list', Buffer.from('secret').toString('base64')), {
    message: 'SNAPCRAFT_STORE_CREDENTIALS is not what `snapcraft export-login` writes',
  })
})

// 2 MB is the Snap Store's limit; the sizes and shapes are set in e2e/ui-review/sets.ts.
void test('every picture is within what the stores take', () => {
  for (const name of ['banner.png', ...SHOTS]) {
    assert.ok(picture(name).bytes.length <= 2_000_000, name)
  }
})
