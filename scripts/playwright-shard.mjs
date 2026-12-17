#!/usr/bin/env node
// The Playwright spec files one CI shard runs, dealt by measured time.
//
//   node scripts/playwright-shard.mjs 3/4 [files…]         prints shard 3's files, of the
//                                                          files given or of every spec
//   node scripts/playwright-shard.mjs --legs 3 files…      prints how many of 3 shards the
//                                                          files need (a PR's pick)
//   node scripts/playwright-shard.mjs --update <report>    rewrites the times
//   node scripts/playwright-shard.mjs --minutes [files…]   prints the files' test minutes
//                                                          on the mock (none: the whole lane)
//
// Playwright's own `--shard` cuts the test list into contiguous runs of equal
// count, so the files with the slowest tests, which sort together, made one
// shard the long pole of `validate-all`. Each file's time is the sum of its
// tests' durations in a JSON-reporter run
// (`npx playwright test --reporter=json > report.json`), kept in
// e2e/spec-durations.json. A file the times do not know counts as their median.
import { globSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.join(import.meta.dirname, '..')
const DURATIONS = 'e2e/spec-durations.json'
// Playwright's default `testMatch`, under the config's `testDir`.
const SPEC_GLOB = 'e2e/**/*.{spec,test}.{js,jsx,cjs,mjs,ts,tsx,cts,mts}'

/**
 * A file's seconds; one of `files` the times do not know counts as the median of the nonzero ones it does.
 * @param {string[]} files
 * @param {Record<string, number>} seconds
 * @returns {(file: string) => number}
 */
function costOf(files, seconds) {
  const known = files.flatMap((file) => seconds[file] || []).toSorted((a, b) => a - b)
  const fallback = known[Math.floor(known.length / 2)] ?? 1
  return (file) => seconds[file] ?? fallback
}

/**
 * Deal `files` over `total` shards, longest first into the shard with the least time so far (fewest files on a tie).
 * @param {string[]} files
 * @param {number} total
 * @param {Record<string, number>} seconds
 */
export function dealSpecFiles(files, total, seconds) {
  const cost = costOf(files, seconds)
  /** @type {{ files: string[], time: number }[]} */
  const shards = Array.from({ length: total }, () => ({ files: [], time: 0 }))
  for (const file of files.toSorted((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const target = shards.reduce((least, shard) =>
      shard.time < least.time ||
      (shard.time === least.time && shard.files.length < least.files.length)
        ? shard
        : least,
    )
    target.files.push(file)
    target.time += cost(file)
  }
  return shards.map((shard) => shard.files.toSorted((a, b) => a.localeCompare(b)))
}

/** Each spec file's total test seconds in a Playwright JSON report, keyed by its repo path. */
export function secondsFromReport(report) {
  const seconds = {}
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const file = `e2e/${spec.file}`
      for (const test of spec.tests) {
        // A failed run's time says nothing about a green one, and a file
        // with no passed run counts as the median.
        for (const result of test.results.filter((r) => r.status === 'passed')) {
          seconds[file] = (seconds[file] ?? 0) + result.duration / 1000
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child)
  }
  for (const suite of report.suites) walk(suite)
  return Object.fromEntries(
    Object.entries(seconds)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([file, total]) => [file, Math.max(1, Math.round(total))]),
  )
}

/** `REAL_BACKEND_SPECS` in playwright.config.ts, which the bridge lane runs. */
function realBackendSpecs() {
  const config = readFileSync(path.join(ROOT, 'playwright.config.ts'), 'utf8')
  const list = /const REAL_BACKEND_SPECS = \[([^\]]*)\]/.exec(config)?.[1] ?? ''
  const specs = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1])
  if (specs.length === 0) throw new Error('playwright.config.ts: no REAL_BACKEND_SPECS list found')
  return specs
}

/** Each spec file's seconds on the mock lane. */
function mockLaneSeconds() {
  const seconds = JSON.parse(readFileSync(path.join(ROOT, DURATIONS), 'utf8'))
  // The mock lane runs a listed spec's `@mock-only` tests alone, a few seconds.
  for (const spec of realBackendSpecs()) seconds[`e2e/${spec}`] = 0
  return seconds
}

/**
 * The test minutes of `files`, rounded up.
 * @param {string[]} files
 * @param {Record<string, number>} seconds
 */
export function testMinutes(files, seconds) {
  const cost = costOf(files, seconds)
  return Math.ceil(files.reduce((sum, file) => sum + cost(file), 0) / 60)
}

/**
 * How many of `total` shards `files` need: the whole lane fills `total`, and a pick takes its
 * share of the lane's time, at least one shard and never more than it has files.
 * @param {string[]} files
 * @param {string[]} lane every spec file
 * @param {number} total
 * @param {Record<string, number>} seconds
 */
export function legsFor(files, lane, total, seconds) {
  const cost = costOf(lane, seconds)
  const time = (list) => list.reduce((sum, file) => sum + cost(file), 0)
  const share = Math.ceil((total * time(files)) / time(lane))
  return Math.max(1, Math.min(total, share, files.length))
}

const USAGE =
  'usage: playwright-shard.mjs <k>/<n> [files…] | --legs <n> files… | --update <report.json> | --minutes [files…]'

/** @param {string[]} argv */
function main([arg, ...rest]) {
  if (arg === '--update') {
    const [reportPath] = rest
    if (reportPath === undefined) throw new Error(USAGE)
    const seconds = secondsFromReport(JSON.parse(readFileSync(reportPath, 'utf8')))
    if (Object.keys(seconds).length === 0) throw new Error(`${reportPath} times no spec file`)
    writeFileSync(path.join(ROOT, DURATIONS), `${JSON.stringify(seconds, null, 2)}\n`)
    return
  }
  const files = globSync(SPEC_GLOB, { cwd: ROOT }).toSorted()
  if (arg === '--minutes') {
    console.log(testMinutes(rest.length > 0 ? rest : files, mockLaneSeconds()))
    return
  }
  if (arg === '--legs') {
    const [total, ...picked] = rest
    if (!/^[1-9]\d*$/.test(total ?? '') || picked.length === 0) throw new Error(USAGE)
    console.log(legsFor(picked, files, Number(total), mockLaneSeconds()))
    return
  }
  const match = /^(\d+)\/(\d+)$/.exec(arg ?? '')
  /** @type {[number, number]} */
  const [shard, total] = match ? [Number(match[1]), Number(match[2])] : [0, 0]
  if (shard < 1 || shard > total) throw new Error(USAGE)
  const mine =
    dealSpecFiles(rest.length > 0 ? rest : files, total, mockLaneSeconds())[shard - 1] ?? []
  // An empty list would make `npx playwright test` run every spec.
  if (mine.length === 0) throw new Error(`shard ${arg} has no spec files`)
  console.log(mine.join(' '))
}

// Entry-point check (#3373): realpath both sides, so a test can import the helpers.
const isMainModule =
  !!process.argv[1] && realpathSync(import.meta.filename) === realpathSync(process.argv[1])
if (isMainModule) {
  main(process.argv.slice(2))
}
