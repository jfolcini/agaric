/**
 * The `src/` files each test's pages execute, for
 * `e2e/coverage-map.json` (`just e2e-coverage-map`). With `E2E_COVERAGE_DIR`
 * set, the `coverage` fixture in `helpers/fixtures.ts` appends one line per test to a
 * file per worker there; `scripts/e2e-coverage-map.mjs build` folds them into
 * the map. Unset, nothing here runs.
 *
 * A file counts as executed when one of its functions was called. Its
 * module-level code runs with its chunk whether or not the test uses it, so
 * that says nothing about the spec.
 *
 * No test covers this module, which runs only inside a coverage run. Its two
 * failures are loud there: the fixture throws when the app ran and nothing
 * mapped to `src/`, and `build` refuses a run in which a spec left no line.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { SourceMap } from 'node:module'
import path from 'node:path'

import type { BrowserContext, Page, TestInfo } from '@playwright/test'

export const COVERAGE_DIR = process.env['E2E_COVERAGE_DIR']

type ScriptCoverage = Awaited<ReturnType<Page['coverage']['stopJSCoverage']>>[number]
type SourceAt = (offset: number) => string | null

const CHUNK = /\/assets\/[^/]+\.js$/

const sourceAtByScript = new Map<string, Promise<SourceAt>>()

/** Maps an offset in a built chunk to the repo path of the source it came from. */
async function loadSourceAt(url: string, text: string): Promise<SourceAt> {
  const res = await fetch(`${url}.map`)
  // A chunk of re-exports has no map, and the preview server answers with the app shell.
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return () => null
  const sourceMap = new SourceMap(await res.json())
  const lineStarts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1)
  const chunkDir = path.posix.dirname(new URL(url).pathname)
  return (offset) => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if ((lineStarts[mid] ?? 0) <= offset) lo = mid
      else hi = mid - 1
    }
    const entry = sourceMap.findEntry(lo, offset - (lineStarts[lo] ?? 0))
    const source = 'originalSource' in entry ? entry.originalSource : undefined
    if (source === undefined) return null
    // Sources are relative to the chunk, which the server serves from the build root.
    const file = path.posix.join(chunkDir, source).slice(1)
    return file.startsWith('src/') ? file : null
  }
}

async function executedSources(scripts: ScriptCoverage[], into: Set<string>): Promise<void> {
  for (const script of scripts) {
    const text = script.source
    if (text === undefined || !CHUNK.test(script.url)) continue
    let sourceAt = sourceAtByScript.get(script.url)
    if (sourceAt === undefined) {
      sourceAt = loadSourceAt(script.url, text)
      sourceAtByScript.set(script.url, sourceAt)
    }
    const at = await sourceAt
    for (const fn of script.functions) {
      const whole = fn.ranges[0]
      if (whole === undefined || whole.count === 0) continue
      // The script's own entry is its module-level code.
      if (whole.startOffset === 0 && whole.endOffset === text.length) continue
      const file = at(whole.startOffset)
      if (file !== null) into.add(file)
    }
  }
}

// Each spec's files already written by this worker, so a line holds only new ones.
const written = new Map<string, Set<string>>()

/** The body of the `coverage` fixture: every page the context opens is recorded. */
export async function recordCoverage(
  dir: string,
  context: BrowserContext,
  runTest: () => Promise<void>,
  testInfo: TestInfo,
): Promise<void> {
  const started: Promise<Page>[] = []
  const start = (page: Page): void => {
    started.push(page.coverage.startJSCoverage({ resetOnNavigation: false }).then(() => page))
  }
  context.pages().forEach(start)
  context.on('page', start)
  await Promise.all(started)
  await runTest()
  const files = new Set<string>()
  let ranApp = false
  for (const page of await Promise.all(started)) {
    // A page the test closed took its coverage with it.
    if (page.isClosed()) continue
    const scripts = await page.coverage.stopJSCoverage()
    ranApp ||= scripts.some((script) => CHUNK.test(script.url))
    await executedSources(scripts, files)
  }
  if (ranApp && files.size === 0) {
    throw new Error(
      'coverage: the app ran and none of it maps to src/. The build needs source maps: ' +
        'set E2E_COVERAGE_DIR for the server too, and do not reuse one started without it.',
    )
  }
  const spec = path.relative(process.cwd(), testInfo.file)
  const known = written.get(spec) ?? new Set()
  written.set(spec, known)
  const fresh = [...files].filter((file) => !known.has(file))
  fresh.forEach((file) => known.add(file))
  mkdirSync(dir, { recursive: true })
  appendFileSync(
    path.join(dir, `worker-${testInfo.workerIndex}.jsonl`),
    `${JSON.stringify({ spec, files: fresh })}\n`,
  )
}
