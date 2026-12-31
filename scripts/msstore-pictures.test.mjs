import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import test from 'node:test'

import { picture } from './lib/store-pictures.mjs'
import { placePictures, run } from './msstore-pictures.mjs'

const LISTING = {
  English: { captions: { 'day.png': 'A day', 'week.png': 'A week' } },
  German: { captions: { 'day.png': 'Heute', 'week.png': 'Eine Woche' } },
}
const nameOf = (file) => file.replace('.', '-new.')

const shot = (fileName, rest) => ({
  fileName,
  fileStatus: 'Uploaded',
  id: fileName,
  imageType: 'Screenshot',
  ...rest,
})
/** @returns {{ listings: Record<string, any> }} */
const draftWith = (images) => ({
  listings: Object.fromEntries(
    Object.entries(images).map(([code, held]) => [code, { baseListing: { images: held } }]),
  ),
})

void test('new pictures go up in order with the captions of the language, the old go, and a logo stays', () => {
  const logo = () => shot('logo.png', { imageType: 'Icon' })
  const draft = draftWith({ 'en-us': [shot('old.png'), logo()], 'de-de': [] })

  assert.equal(placePictures(draft, LISTING, nameOf), true)
  const added = (file, description) => ({
    fileName: nameOf(file),
    fileStatus: 'PendingUpload',
    description,
    imageType: 'Screenshot',
  })
  assert.deepEqual(draft.listings['en-us'].baseListing.images, [
    added('day.png', 'A day'),
    added('week.png', 'A week'),
    shot('old.png', { fileStatus: 'PendingDelete' }),
    logo(),
  ])
  assert.deepEqual(draft.listings['de-de'].baseListing.images, [
    added('day.png', 'Heute'),
    added('week.png', 'Eine Woche'),
  ])
})

void test('pictures the Store holds under their names are kept, with their captions, and need no upload', () => {
  const draft = draftWith({ 'de-de': [shot('week-new.png'), shot('day-new.png')] })

  assert.equal(placePictures(draft, LISTING, nameOf), false)
  assert.deepEqual(draft.listings['de-de'].baseListing.images, [
    shot('day-new.png', { description: 'Heute' }),
    shot('week-new.png', { description: 'Eine Woche' }),
  ])
})

void test('a page in a language the file does not have keeps its pictures', () => {
  const draft = draftWith({ 'pt-br': [shot('old.png')] })
  assert.equal(placePictures(draft, LISTING, nameOf), false)
  assert.deepEqual(draft.listings['pt-br'].baseListing.images, [shot('old.png')])
})

const ENV = {
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/?x=1',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-secret',
  TENANT_ID: 'tenant',
  CLIENT_ID: 'client',
  PRODUCT_ID: 'APP',
}
const APP = 'https://manage.devcenter.microsoft.com/v1.0/my/applications/APP'

/** Stands in for Entra, the Store, which answers an update with what it got, and its storage; `answers` replaces one. */
function store(t, draft, answers = {}) {
  const sent = []
  const log = t.mock.method(console, 'log', () => {})
  t.mock.method(globalThis, 'fetch', (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${url}`
    sent.push({ key, ...init })
    if (key === `PUT ${APP}/submissions/7`) return new Response(init.body)
    const answer = {
      'GET https://oidc.example/?x=1&audience=api://AzureADTokenExchange': { value: 'job-token' },
      'POST https://login.microsoftonline.com/tenant/oauth2/v2.0/token': { access_token: 'token' },
      [`GET ${APP}`]: { pendingApplicationSubmission: { id: '7' } },
      [`GET ${APP}/submissions/7`]: draft,
      'PUT https://blob.example/a?sig=a%2Bb': '',
      ...answers,
    }[key]
    if (answer === undefined) throw new Error(`unexpected request: ${key}`)
    return answer instanceof Response
      ? answer
      : new Response(answer === '' ? '' : JSON.stringify(answer))
  })
  return { sent, printed: () => log.mock.calls.map((call) => call.arguments.join(' ')).join('\n') }
}

const fullDraft = (images) => ({
  ...draftWith({ 'en-us': images }),
  id: '7',
  fileUploadUrl: 'https://blob.example/a?sig=a+b',
  applicationPackages: [{ fileName: 'Agaric.msix', fileStatus: 'PendingUpload' }],
})

void test('the archive with the package and the pictures goes up before the draft names them', async (t) => {
  const { sent, printed } = store(t, fullDraft([shot('old.png')]))
  let packed
  await run('/tmp/Agaric.msix', ENV, (archive, files) => {
    packed = files
    writeFileSync(archive, 'the archive')
  })

  const day = `day-${picture('day.png').sha256.slice(0, 12)}.png`
  assert.equal(basename(packed[0]), 'Agaric.msix')
  assert.equal(packed.length, 5)
  assert.equal(basename(packed[1]), day)
  assert.deepEqual(readFileSync(packed[1]), picture('day.png').bytes)

  const [upload, update] = sent.slice(-2)
  assert.equal(upload.key, 'PUT https://blob.example/a?sig=a%2Bb')
  assert.equal(String(upload.body), 'the archive')
  assert.equal(upload.headers.Authorization, undefined)
  assert.equal(update.key, `PUT ${APP}/submissions/7`)
  const body = JSON.parse(update.body)
  assert.deepEqual(body.applicationPackages, fullDraft([]).applicationPackages)
  assert.deepEqual(body.listings['en-us'].baseListing.images[0], {
    fileName: day,
    fileStatus: 'PendingUpload',
    description: "Today's page, with the tasks of every other page beside it",
    imageType: 'Screenshot',
  })
  assert.match(printed(), new RegExp(`en-us {2}PendingUpload {2}${day} {2}Today's page`))
  assert.doesNotMatch(printed(), /sig=|token/)
})

void test('unchanged pictures upload nothing, and their captions are still sent', async (t) => {
  const held = ['day', 'page', 'week', 'looks'].map((name) =>
    shot(`${name}-${picture(`${name}.png`).sha256.slice(0, 12)}.png`),
  )
  const { sent } = store(t, fullDraft(held))
  await run('/tmp/Agaric.msix', ENV, () => assert.fail('nothing to pack'))

  assert.equal(sent.filter(({ method }) => method === 'PUT').length, 1)
  const { images } = JSON.parse(sent.at(-1).body).listings['en-us'].baseListing
  assert.deepEqual(
    images.map(({ fileStatus, description }) => [fileStatus, typeof description]),
    held.map(() => ['Uploaded', 'string']),
  )
})

void test('a refused upload leaves the draft alone and says no address', async (t) => {
  const { sent } = store(t, fullDraft([]), {
    'PUT https://blob.example/a?sig=a%2Bb': new Response('<Error/>', { status: 403 }),
  })
  await assert.rejects(
    run('/tmp/Agaric.msix', ENV, (archive) => writeFileSync(archive, '')),
    { message: 'Uploading the pictures: 403' },
  )
  assert.equal(sent.filter(({ key }) => key.startsWith(`PUT ${APP}`)).length, 0)
})
