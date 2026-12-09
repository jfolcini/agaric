#!/usr/bin/env node
// e2e/coverage-map.json: for each `src/` file, the Playwright specs that execute it.
// `scripts/e2e-related.sh` picks a change's specs from it.
//
//   node scripts/e2e-coverage-map.mjs build <dir>   rewrites the map from a coverage run
//   node scripts/e2e-coverage-map.mjs pick <root>   changed paths on stdin, one line each from
//                                                   <root>'s map: `<path>\t<specs>`, `<path>\t*`
//                                                   when every mapped spec runs it (the whole
//                                                   lane), `<path>\t?` when the map lacks it
//   node scripts/e2e-coverage-map.mjs unknown <root> the specs on disk <root>'s map does not hold,
//                                                   on one line
//   node scripts/e2e-coverage-map.mjs lacks <older>  exits 1, listing them, when the map in
//                                                   file <older> does not hold a spec the
//                                                   current one does (the weekly lane)
//
// <dir> is what a run with `E2E_COVERAGE_DIR=<dir>` leaves (`e2e/coverage.ts`): the mock lane
// and the bridge lane into one directory, since the mock runs a `REAL_BACKEND_SPECS` spec only
// for its `@mock-only` tests. `just e2e-coverage-map` does both.
//
// A file's value lists positions in `specs`, ranges joined (`0-3 7 12-15`): most files run in
// nearly every spec, and one line per file keeps a regeneration's diff to the files that moved.
import { existsSync, globSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { text } from 'node:stream/consumers'

const ROOT = path.join(import.meta.dirname, '..')
const MAP = 'e2e/coverage-map.json'

/**
 * Sorted positions as ranges: [0,1,2,5] is `0-2 5`.
 * @param {number[]} positions
 */
export function encodePositions(positions) {
  /** @type {[number, number][]} */
  const runs = []
  for (const at of positions) {
    const run = runs.at(-1)
    if (run !== undefined && run[1] === at - 1) run[1] = at
    else runs.push([at, at])
  }
  return runs.map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`)).join(' ')
}

/** @param {string} encoded */
export function decodePositions(encoded) {
  return encoded.split(' ').flatMap((part) => {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part)
    const first = Number(match?.[1])
    const last = Number(match?.[2] ?? first)
    if (match === null || last < first) throw new Error(`not a position or range: '${part}'`)
    return Array.from({ length: last - first + 1 }, (_, i) => first + i)
  })
}

/**
 * The map from a coverage run's lines, `{ spec, files }` each. A spec that ran no `src/` file (a
 * test of a helper, on a page of its own) is left out: no change to `src/` reaches it, and with
 * it in `specs` no file would count as run by every spec.
 * @param {{ spec: string, files: string[] }[]} records
 */
export function buildMap(records) {
  const specs = [...new Set(records.flatMap((r) => (r.files.length > 0 ? r.spec : [])))].toSorted()
  const position = new Map(specs.map((spec, i) => [spec, i]))
  /** @type {Map<string, Set<number>>} */
  const ranBy = new Map()
  for (const { spec, files } of records) {
    for (const file of files) {
      if (!ranBy.has(file)) ranBy.set(file, new Set())
      ranBy.get(file)?.add(position.get(spec) ?? -1)
    }
  }
  const files = Object.fromEntries(
    [...ranBy]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([file, at]) => [file, encodePositions([...at].toSorted((a, b) => a - b))]),
  )
  return { specs, files }
}

/**
 * What the map says runs `file`: its specs that still exist, `'*'` when every mapped spec runs
 * it, `'?'` when the map does not hold it.
 * @param {{ specs: string[], files: Record<string, string> }} map
 * @param {string} file
 * @param {(spec: string) => boolean} exists
 */
export function pick(map, file, exists) {
  const encoded = map.files[file]
  if (encoded === undefined) return '?'
  const positions = decodePositions(encoded)
  if (positions.length === map.specs.length) return '*'
  return positions.map((at) => map.specs[at] ?? '').filter(exists)
}

/**
 * The specs of `newer` that `older` does not hold: added since `older` was built, so no change
 * picks them from it. Which specs ran a file is not compared: between two runs of the same tree a
 * few specs gain or lose the editor's files, by whether it mounted before their last test ended.
 * @param {{ specs: string[] }} older
 * @param {{ specs: string[] }} newer
 */
export function unknownSpecs(older, newer) {
  return newer.specs.filter((spec) => !older.specs.includes(spec))
}

function build(dir) {
  const logs = globSync('*.jsonl', { cwd: dir })
  if (logs.length === 0) throw new Error(`${dir}: no coverage lines; run with E2E_COVERAGE_DIR`)
  const records = logs.flatMap((log) =>
    readFileSync(path.join(dir, log), 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line)),
  )
  const map = buildMap(records)
  // A lane that did not run would drop its specs from every file's list without a trace.
  const recorded = new Set(records.map((r) => r.spec))
  const unrecorded = globSync('e2e/*.spec.ts', { cwd: ROOT }).filter((s) => !recorded.has(s))
  if (unrecorded.length > 0) {
    throw new Error(
      `no test of these specs ran: ${unrecorded.join(' ')}. Run the mock and the bridge lane into ${dir} (just e2e-coverage-map).`,
    )
  }
  writeFileSync(path.join(ROOT, MAP), `${JSON.stringify(map, null, 2)}\n`)
  console.log(`${MAP}: ${Object.keys(map.files).length} files, ${map.specs.length} specs`)
}

async function pickStdin(root) {
  const map = JSON.parse(readFileSync(path.join(root, MAP), 'utf8'))
  const exists = (spec) => existsSync(path.join(root, spec))
  for (const file of (await text(process.stdin)).split('\n').filter((line) => line !== '')) {
    const specs = pick(map, file, exists)
    console.log(`${file}\t${typeof specs === 'string' ? specs : specs.join(' ')}`)
  }
}

function printUnknown(root) {
  const map = JSON.parse(readFileSync(path.join(root, MAP), 'utf8'))
  const onDisk = { specs: globSync('e2e/*.spec.ts', { cwd: root }).toSorted() }
  console.log(unknownSpecs(map, onDisk).join(' '))
}

const isMainModule =
  !!process.argv[1] && realpathSync(import.meta.filename) === realpathSync(process.argv[1])
function lacks(olderPath) {
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const unknown = unknownSpecs(read(olderPath), read(path.join(ROOT, MAP)))
  if (unknown.length === 0) {
    console.log(`${MAP} holds every spec of the rebuilt map.`)
    return
  }
  console.log(
    `${MAP} is stale: it does not hold ${unknown.length} spec(s) of the rebuilt map, so no change picks them. Commit the \`e2e-coverage-map\` artifact of this run, or run \`just e2e-coverage-map\`.\n`,
  )
  for (const spec of unknown) console.log(`- \`${spec}\``)
  process.exitCode = 1
}

if (isMainModule) {
  const [command, arg] = process.argv.slice(2)
  if (command === 'build' && arg !== undefined) build(arg)
  else if (command === 'pick' && arg !== undefined) await pickStdin(arg)
  else if (command === 'unknown' && arg !== undefined) printUnknown(arg)
  else if (command === 'lacks' && arg !== undefined) lacks(arg)
  else {
    console.error(
      'usage: e2e-coverage-map.mjs build <dir> | pick <root> | unknown <root> | lacks <older-map>',
    )
    process.exit(2)
  }
}
