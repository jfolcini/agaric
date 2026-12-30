#!/usr/bin/env node
// #2947 — files the mutants that got away from `scheduled-deep-checks.yml`'s
// `mutants` (cargo-mutants) and `mutants-frontend` (StrykerJS) lanes as GitHub
// issues, one per AREA: a source file for the rust lane, a Stryker module for
// the frontend lane.
//
// An area with a finding has an open issue that lists its findings; one without
// has none. GitHub's own list of issues is the only state: an area's issue is
// found by its title, so renaming one files a duplicate. The job edits bodies
// and never comments, so filing and reopening are the only notifications.
//
// A finding is one of two things, listed apart because they ask for different
// work (#3788): a SURVIVOR (a test ran the mutated code and did not fail) or a
// mutant with NO COVERAGE (no test ran it at all; Stryker only).
//
// Usage:
//   node scripts/file-mutation-survivors.mjs --lane rust --rust-missed <missed.txt>
//   node scripts/file-mutation-survivors.mjs --lane frontend --frontend-dir <dir>
//     [--require-input]         fail when the lane left no report (#3364), which is
//                               not the same as "nothing survived"
//     [--dry-run]               print the writes instead of making them
//     [--repo owner/repo]       default: $GITHUB_REPOSITORY
//     [--accepted-file <path>]  default: mutation-accepted.tsv at the repo root
//     [--rust-root <dir>]       default: src-tauri; where rust ids' files resolve
//   node scripts/file-mutation-survivors.mjs --accept
//     read mutant ids from stdin, print their mutation-accepted.tsv lines
//
// ── Accepted-equivalent mutants (#5986) ───────────────────────────────────
//
// Some mutants no test can kill, such as a `?.` that only satisfies a type. The
// committed `mutation-accepted.tsv` records them, one fingerprint per line, and
// a match is left out of the findings. The fingerprint holds the source line's
// text instead of its number, so an entry survives a line shift, and is inert
// once its line is edited:
//   frontend  file, mutator, the column relative to the trimmed line, which
//             occurrence of that text in the file it is, the trimmed line. It
//             names no replacement, so it covers all of its mutator's there.
//   rust      file, cargo-mutants' description, the trimmed line.
// To record one: in the PR that proves it equivalent, paste its issue line into
// `--accept` on the checkout the run mutated, and append the output.
//
// Exit codes: 0 on success, 1 on a real error (bad arguments, a malformed
// accepted file, a failing `gh` call).

import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { MODULE_NAMES } from '../stryker.modules.mjs'
import { errorMessage } from './lib/error-message.mjs'
import { frontendKey, parseAcceptedFile } from './lib/mutation-accepted.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
// cargo-mutants runs from `src-tauri/`, so its ids name files relative to it.
const RUST_ROOT = join(REPO_ROOT, 'src-tauri')
const LABELS = ['testing', 'github-actions']
const NO_COVERAGE = ' (NoCoverage)'

/**
 * @typedef {{ id: string, area: string, key: string | undefined }} Mutant
 *   `key` is its `mutation-accepted.tsv` fingerprint, when its line can be read.
 * @typedef {{ mutants: Mutant[], reports: number, expected: number }} LaneReport
 * @typedef {{ number: number, title: string, body: string, state: string }} Issue
 */

/** The lines of a source file, or none when it does not exist. @returns {string[]} */
const sourceLines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [])

/** The fingerprint of a rust id (`[rust] <file>:<line>:<column>: <description>`). */
function rustKey(id, root) {
  const [, file, line, description] = /^\[rust\] (.+?):(\d+):\d+: (.+)$/.exec(id) ?? []
  const text = file && sourceLines(join(root, file))[Number(line) - 1]?.trim()
  return text ? ['rust', file, description, text].join('\t') : undefined
}

/** cargo-mutants' `missed.txt`: one survivor per line. @returns {LaneReport} */
function rustReport(missedTxt, root) {
  if (!existsSync(missedTxt)) return { mutants: [], reports: 0, expected: 1 }
  const lines = readFileSync(missedTxt, 'utf8').split('\n')
  const mutants = lines.filter(Boolean).map((line) => {
    const id = `[rust] ${line}`
    return { id, area: `rust: ${line.split(':', 1)[0]}`, key: rustKey(id, root) }
  })
  return { mutants, reports: 1, expected: 1 }
}

/**
 * Stryker's `<module>/mutation.json` files. The id carries the column because
 * one line can hold a killed mutant and a survivor. @returns {LaneReport}
 */
function frontendReport(dir) {
  const mutants = []
  let reports = 0
  for (const path of globSync('**/mutation.json', { cwd: dir })) {
    let report
    try {
      report = JSON.parse(readFileSync(join(dir, path), 'utf8'))
    } catch {
      continue // Truncated: a missing report, which `reports` then falls short by.
    }
    if (report.files === undefined) throw new Error(`${join(dir, path)} has no "files"`)
    reports++
    const module = basename(dirname(path))
    for (const [file, { source, mutants: all }] of Object.entries(report.files)) {
      for (const { status, mutatorName, location } of all) {
        if (status !== 'Survived' && status !== 'NoCoverage') continue
        const { line, column } = location.start
        const suffix = status === 'NoCoverage' ? NO_COVERAGE : ''
        mutants.push({
          id: `[frontend] ${module}: ${file}:${line}:${column} [${mutatorName}]${suffix}`,
          area: `frontend: ${module}`,
          key: source && frontendKey(file, mutatorName, source.split('\n'), line, column),
        })
      }
    }
  }
  return { mutants, reports, expected: MODULE_NAMES.length }
}

/** `--accept`: the accepted-file lines of the mutant ids among `text`'s lines. */
export function acceptedLinesFor(text, { repoRoot = REPO_ROOT, rustRoot = RUST_ROOT } = {}) {
  const keys = new Set()
  for (const id of text.split('\n').map((l) => l.trim())) {
    if (!id.startsWith('[frontend] ') && !id.startsWith('[rust] ')) continue
    const [, file, line, column, mutator] =
      /^\[frontend\] [^:]+: (.+?):(\d+):(\d+) \[([^\]]+)\]/.exec(id) ?? []
    const key = file
      ? frontendKey(file, mutator, sourceLines(join(repoRoot, file)), Number(line), Number(column))
      : rustKey(id, rustRoot)
    if (key === undefined) throw new Error(`--accept: cannot resolve the source line of ${id}`)
    keys.add(key)
  }
  return [...keys].toSorted((a, b) => a.localeCompare(b))
}

/** @param {Mutant[]} mutants @returns {Map<string, string[]>} area -> its sorted ids */
function idsByArea(mutants) {
  const areas = new Map()
  for (const { id, area } of mutants.toSorted((a, b) => a.id.localeCompare(b.id)))
    areas.set(area, [...(areas.get(area) ?? []), id])
  return areas
}

const issueTitle = (area) => `Mutation survivors — ${area} (auto-filed, do not rename)`
const TITLE = /^Mutation survivors — (.+) \(auto-filed, do not rename\)$/

/** The lane's issues by area; of several for one area the open one, else the newest. */
function laneIssues(repo, lane) {
  const search = ['--search', 'in:title "Mutation survivors"', '--state', 'all', '--limit', '1000']
  const out = execFileSync(
    'gh',
    ['issue', 'list', '--repo', repo, ...search, '--json', 'number,title,body,state'],
    { encoding: 'utf8', maxBuffer: Infinity },
  )
  /** @type {Issue[]} */
  const issues = JSON.parse(out)
  const isOpen = (i) => Number(i.state === 'OPEN')
  /** @type {Map<string, Issue>} */
  const byArea = new Map()
  for (const issue of issues.toSorted((a, b) => isOpen(a) - isOpen(b) || a.number - b.number)) {
    const area = TITLE.exec(issue.title)?.[1]
    if (area?.startsWith(`${lane}: `)) byArea.set(area, issue)
  }
  return byArea
}

const RUN_LINE = /\n+_List last changed by .*$/

/** @param {{ area: string, ids: string[], accepted: string[], runUrl: string | undefined }} opts */
function issueBody({ area, ids, accepted, runUrl }) {
  const noCoverage = ids.filter((id) => id.endsWith(NO_COVERAGE))
  const survived = ids.filter((id) => !id.endsWith(NO_COVERAGE))
  const section = (heading, list) =>
    list.length === 0 ? [] : ['', `### ${heading} (${list.length})`, '```', ...list, '```']
  return [
    `Mutation findings in **${area}** from the weekly \`scheduled-deep-checks.yml\` mutation lanes: **${noCoverage.length} with no coverage** (no test executed the mutated code at all) and **${survived.length} survivor(s)** (a test ran and did not fail).`,
    '',
    '`scripts/file-mutation-survivors.mjs` keeps this issue: it rewrites the lists when a run finds something else, closes the issue when a complete run finds nothing here, and reopens it when a mutant gets away again. **Do not rename it**: the script finds it by its title.',
    '',
    'Start with the mutants that have no coverage: they need a test that runs the code. A survivor needs a stronger one. A mutant that no test can kill goes in `mutation-accepted.tsv`, in the PR that proves it equivalent (`node scripts/file-mutation-survivors.mjs --accept` prints its line).',
    ...section('No coverage: no test executed this code', noCoverage),
    ...section('Survivors: a test ran and did not fail', survived),
    // Without this, a close reads as "every mutant here is killed" (#4173).
    ...(ids.length === 0
      ? section(
          'Accepted as equivalent in `mutation-accepted.tsv`: still surviving, not reported',
          accepted,
        )
      : []),
    ...(runUrl ? ['', `_List last changed by [this run](${runUrl})._`] : []),
  ].join('\n')
}

/**
 * The writes that make the lane's issues say what the run found.
 * @param {{ findings: Map<string, string[]>, accepted: Map<string, string[]>,
 *   issues: Map<string, Issue>, complete: boolean, runUrl: string | undefined }} opts
 */
function planWrites({ findings, accepted, issues, complete, runUrl }) {
  const writes = []
  for (const [area, ids] of findings) {
    const issue = issues.get(area)
    const body = issueBody({ area, ids, accepted: [], runUrl })
    const action = !issue ? 'create' : issue.state === 'OPEN' ? 'edit' : 'reopen'
    if (action === 'edit' && issue?.body.replace(RUN_LINE, '') === body.replace(RUN_LINE, ''))
      continue
    writes.push({ action, area, number: issue?.number, body })
  }
  // A clean area and one whose report is missing look the same.
  if (!complete) return writes
  for (const [area, { number, state }] of issues) {
    if (state !== 'OPEN' || findings.has(area)) continue
    const body = issueBody({ area, ids: [], accepted: accepted.get(area) ?? [], runUrl })
    writes.push({ action: 'close', area, number, body })
  }
  return writes
}

function applyWrite({ action, area, number, body }, repo) {
  const gh = (verb, args, input = '') =>
    execFileSync('gh', ['issue', verb, ...args, '--repo', repo], {
      input,
      stdio: ['pipe', 'inherit', 'inherit'],
    })
  if (action === 'create') {
    const labels = LABELS.flatMap((l) => ['--label', l])
    gh('create', ['--title', issueTitle(area), ...labels, '--body-file', '-'], body)
    return
  }
  if (action === 'reopen') gh('reopen', [String(number)])
  gh('edit', [String(number), '--body-file', '-'], body)
  if (action === 'close') gh('close', [String(number)])
}

function main() {
  const { values: args } = parseArgs({
    options: {
      lane: { type: 'string' },
      'rust-missed': { type: 'string' },
      'frontend-dir': { type: 'string' },
      'require-input': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      repo: { type: 'string', default: process.env['GITHUB_REPOSITORY'] },
      'accepted-file': { type: 'string', default: join(REPO_ROOT, 'mutation-accepted.tsv') },
      'rust-root': { type: 'string', default: RUST_ROOT },
      accept: { type: 'boolean' },
    },
  })
  if (args.accept) {
    const lines = acceptedLinesFor(readFileSync(0, 'utf8'), { rustRoot: args['rust-root'] })
    console.log(lines.join('\n'))
    return
  }
  const { lane, repo } = args
  if (lane !== 'rust' && lane !== 'frontend')
    throw new Error(`--lane must be one of rust, frontend; got ${lane}`)
  if (!repo) throw new Error('--repo (or $GITHUB_REPOSITORY) is required')

  const flag = lane === 'rust' ? 'rust-missed' : 'frontend-dir'
  const input = args[flag]
  if (!input) throw new Error(`--lane ${lane} needs --${flag}`)
  const { reports, expected, ...report } =
    lane === 'rust' ? rustReport(input, args['rust-root']) : frontendReport(input)
  // One id covers every replacement a mutator made at that spot.
  const mutants = [...new Map(report.mutants.map((m) => [m.id, m])).values()]
  if (args['require-input'] && reports === 0)
    throw new Error(
      `--require-input: the ${lane} lane left no report at "${input}", which is not the same as "nothing survived" (#3364). Its own job says why.`,
    )

  const entries = parseAcceptedFile(
    readFileSync(args['accepted-file'], 'utf8'),
    args['accepted-file'],
  )
  const isAccepted = ({ key }) => key !== undefined && entries.has(key)
  const accepted = mutants.filter(isAccepted)
  const findings = mutants.filter((m) => !isAccepted(m))
  const matched = new Set(accepted.map((m) => m.key))
  const laneEntries = [...entries].filter((e) => e.startsWith(`${lane}\t`))
  console.log(
    `${lane}: ${findings.length} finding(s) in ${reports} of ${expected} report(s); ${accepted.length} accepted mutant(s) left out; ${laneEntries.filter((e) => !matched.has(e)).length} of ${laneEntries.length} ${lane} entries matched nothing`,
  )

  const { GITHUB_SERVER_URL: server, GITHUB_RUN_ID: run } = process.env
  const writes = planWrites({
    findings: idsByArea(findings),
    accepted: idsByArea(accepted),
    issues: laneIssues(repo, lane),
    complete: reports >= expected,
    runUrl: server && run ? `${server}/${repo}/actions/runs/${run}` : undefined,
  })
  console.log(`${writes.length} issue(s) to write`)
  for (const write of writes) {
    const { action, area, number, body } = write
    const what = `${action} ${number ? `#${number} ` : ''}${area}`
    if (args['dry-run']) console.log(`[dry-run] would ${what}\n${body}\n`)
    else {
      applyWrite(write, repo)
      console.log(what)
    }
  }
}

if (import.meta.main) {
  try {
    main()
  } catch (err) {
    console.error(`file-mutation-survivors: ${errorMessage(err)}`)
    process.exit(1)
  }
}
