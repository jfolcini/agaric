#!/usr/bin/env node
// The mechanical half of a reflection pass over the session logs
// (`.claude/skills/reflect/SKILL.md` holds the judgment half).
//
// Usage:
//   node scripts/session-logs.mjs archive [--dry-run]
//       Fold every closed hundred of individual `session-N-*.md` files into its
//       `sessions-AAAA-BBBB.md` archive, the way docs/session-log/README.md
//       describes, and print the commit command. The newest hundred, which may
//       be partial, stays as individual files: the numbering guard reads its
//       max from them.
//   node scripts/session-logs.mjs digest [RANGE] [--examples N] [--notes N]
//       Print a markdown digest of the friction in RANGE, read from the
//       archives and the individual files alike, so a range may cover a partial
//       hundred. RANGE is `new` (the default: after the last reflection),
//       `all`, `latest` (the newest hundred), `N` or `A-B`.

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'

const FILE_RE = /^session-(\d+)([a-z]?)-[^/]+\.md$/
const ARCHIVE_RE = /^sessions-(\d{4})-(\d{4})\.md$/
const SECTION_RE = /^## Session (\d+)([a-z]?)\b/
const FENCE_RE = /^\s*(```|~~~)/
const ABOVE_RE = /Sessions above \d+ live as individual files/
const REFLECTED_RE = /^Reflected: sessions (\d+)\s*[–-]\s*(\d+)\s*$/m

/** `n` padded to the four digits archive names use. */
const pad4 = (n) => String(n).padStart(4, '0')

/** The hundred a session number belongs to, as its first and last number. */
export function hundredOf(n) {
  const last = Math.ceil(n / 100) * 100
  return { first: last - 99, last }
}

/** Calls `fn(line, inFence)` per line; a fence line itself counts as inside. */
function eachLine(text, fn) {
  let inFence = false
  return text.split('\n').map((line) => {
    const isFence = FENCE_RE.test(line)
    const out = fn(line, inFence || isFence)
    if (isFence) inFence = !inFence
    return out
  })
}

/** One heading level down for every heading outside a code fence. */
export function demoteHeadings(text) {
  return eachLine(text, (line, fenced) =>
    !fenced && /^#{1,5} /.test(line) ? `#${line}` : line,
  ).join('\n')
}

/** Splits an archive into its `## Session N` sections. */
export function splitArchive(text) {
  const sections = []
  /** @type {{ num: number, suffix: string, lines: string[] } | null} */
  let current = null
  eachLine(text, (line, fenced) => {
    const m = fenced ? null : SECTION_RE.exec(line)
    if (m) {
      current = { num: Number(m[1]), suffix: m[2] ?? '', lines: [line] }
      sections.push(current)
    } else if (current) {
      current.lines.push(line)
    }
  })
  return sections.map(({ num, suffix, lines }) => ({
    num,
    suffix,
    // An archive separates its sections with a `---` line; it is not content.
    text: lines
      .join('\n')
      .replace(/\n+---\s*$/, '')
      .trim(),
  }))
}

/** Every session in `dir`, from the archives and the individual files. */
export function readSessions(dir) {
  const sessions = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const file = FILE_RE.exec(name)
    if (file) {
      sessions.push({
        num: Number(file[1]),
        suffix: file[2] ?? '',
        text: readFileSync(path, 'utf8').trim(),
        source: name,
      })
    } else if (ARCHIVE_RE.test(name)) {
      for (const s of splitArchive(readFileSync(path, 'utf8')))
        sessions.push({ ...s, source: name })
    }
  }
  // Newest first; a split duplicate's later letter merged later.
  return sessions.toSorted((a, b) => b.num - a.num || b.suffix.localeCompare(a.suffix))
}

// Some old archives put the title on a `### Session N — title` line under a bare `## Session N`.
const titleOf = (s) => (/^#{1,3} Session \S+[ \t]*[—:-][ \t]*(.+)$/m.exec(s.text)?.[1] ?? '').trim()
const idOf = (s) => `${s.num}${s.suffix}`

// ---------------------------------------------------------------- archive ---

/**
 * The archive plan for the individual files in `names`: one entry per closed
 * hundred, that is every hundred below the one holding the highest number.
 */
export function planArchive(names) {
  const files = names
    .map((name) => ({ name, m: FILE_RE.exec(name) }))
    .filter(({ m }) => m)
    .map(({ name, m }) => ({ name, num: Number(m?.[1]), suffix: m?.[2] ?? '' }))
  if (files.length === 0) return []
  const open = hundredOf(Math.max(...files.map((f) => f.num))).first
  const byHundred = new Map()
  for (const f of files.filter((file) => file.num < open)) {
    const { first, last } = hundredOf(f.num)
    const key = `sessions-${pad4(first)}-${pad4(last)}.md`
    if (!byHundred.has(key)) byHundred.set(key, { archive: key, first, last, files: [] })
    byHundred.get(key).files.push(f)
  }
  return [...byHundred.values()]
    .map((plan) =>
      Object.assign(plan, {
        files: plan.files.toSorted((a, b) => b.num - a.num || b.suffix.localeCompare(a.suffix)),
      }),
    )
    .toSorted((a, b) => a.first - b.first)
}

/** The archive file for one hundred: header, then each session newest first. */
export function renderArchive({ first, last }, bodies, aboveBoundary) {
  const header = [
    `# Session Log Archive — Sessions ${first} – ${last}`,
    '',
    `Frozen archive of sessions ${first} – ${last}, newest first. Sessions above ${aboveBoundary} live as individual files in this folder — see [\`README.md\`](README.md).`,
  ].join('\n')
  return `${[header, ...bodies.map((b) => demoteHeadings(b.trim()))].join('\n\n---\n\n')}\n`
}

/** Points every markdown link at an archived file to its archive instead. */
export function rewriteLinks(text, archiveOf) {
  return text.replace(
    /\]\(([^)\s]*?)(session-\d+[a-z]?-[^)/\s#]+\.md)(#[^)\s]*)?\)/g,
    (all, prefix, name) => {
      const target = archiveOf.get(name)
      return target ? `](${prefix}${target})` : all
    },
  )
}

export function archive(root, dryRun) {
  const dir = join(root, 'docs/session-log')
  const names = readdirSync(dir)
  const plans = planArchive(names)
  if (plans.length === 0) {
    console.log('Nothing to archive: only the newest hundred is left as individual files.')
    return
  }
  const clash = plans.find((p) => existsSync(join(dir, p.archive)))
  if (clash) {
    throw new Error(
      `${clash.archive} already exists, so sessions ${clash.first}–${clash.last} were archived before; ` +
        `the files left over (${clash.files.map((f) => f.name).join(', ')}) need a look by hand.`,
    )
  }
  const boundary = plans.at(-1).last
  for (const p of plans) {
    console.log(`${dryRun ? 'Would fold' : 'Folding'} ${p.files.length} files into ${p.archive}`)
  }
  if (dryRun) return

  const archiveOf = new Map(plans.flatMap((p) => p.files.map((f) => [f.name, p.archive])))
  for (const p of plans) {
    const bodies = p.files.map((f) => readFileSync(join(dir, f.name), 'utf8'))
    writeFileSync(join(dir, p.archive), renderArchive(p, bodies, boundary))
  }
  for (const name of archiveOf.keys()) unlinkSync(join(dir, name))

  // Each archive says where the individual files start, and so does the README.
  for (const name of readdirSync(dir).filter((n) => ARCHIVE_RE.test(n))) {
    const path = join(dir, name)
    const text = readFileSync(path, 'utf8')
    const next = text.replace(ABOVE_RE, `Sessions above ${boundary} live as individual files`)
    if (next !== text) writeFileSync(path, next)
  }
  const readme = join(dir, 'README.md')
  const lastArchive = plans.at(-1).archive
  writeFileSync(
    readme,
    readFileSync(readme, 'utf8').replace(/… `sessions-\d{4}-\d{4}\.md`/, `… \`${lastArchive}\``),
  )

  const relinked = []
  // The new archives are not tracked yet, and hold the links the folded files had.
  const newArchives = plans.map((p) => `docs/session-log/${p.archive}`)
  for (const path of new Set([...trackedMarkdown(root), ...newArchives])) {
    const text = readFileSync(join(root, path), 'utf8')
    const next = rewriteLinks(text, archiveOf)
    if (next !== text) {
      writeFileSync(join(root, path), next)
      relinked.push(path)
    }
  }
  const add = ['docs/session-log', ...relinked.filter((p) => !p.startsWith('docs/session-log/'))]
  console.log(
    `Relinked ${relinked.length} files. Review the diff, then commit (the immutability guard needs the skip):`,
  )
  console.log(
    `  git add -A ${add.join(' ')} && SKIP=session-log-immutable git commit -s -m "docs(session-log): archive sessions ${plans[0].first}–${boundary}"`,
  )
  return relinked
}

/** The tracked markdown files under `root` that are still on disk, relative to it. */
function trackedMarkdown(root) {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-z', '--', '*.md'], { encoding: 'utf8' })
  if (r.error !== undefined || r.status !== 0) {
    throw new Error(
      `git ls-files failed, so no link was rewritten: ${r.error?.message ?? r.stderr.trim()}`,
    )
  }
  return r.stdout.split('\0').filter((p) => p !== '' && existsSync(join(root, p)))
}

// ----------------------------------------------------------------- digest ---

// A sentence is friction when it matches FRICTION once its code spans and the
// red-first vocabulary every log carries are taken out, unless it is a list of
// the checks a session ran.
const ROUTINE = /`[^`]*`|\bfalsif\w*|\bmutants?\b|\bstale-pins\b/gi
const CHECKLIST = /^(\*\*)?(ran|red|suites run|verification|checks|tests?)\b[^.]{0,3}:/i
const FRICTION =
  /\b(trap|gotcha|pitfall|surpris\w*|wasted?|stuck|hung|hangs?|flak\w*|broke|broken|fail(ed|ing|ures?)?|wrong|mistake\w*|forgot|missed|lesson\w*|regress\w*|revert\w*|retr(y|ied|ies)|re-?ran|re-?run|timed? ?out|timeouts?|OOM|out of memory|no space|ENOSPC|conflicts?|stale|drift\w*|premise|workaround\w*|aborted?)\b/i

/**
 * Topic themes a friction sentence is filed under; it can fall under several.
 *
 * @type {Array<[string, RegExp]>}
 */
export const THEMES = [
  ['maintainer corrections', /\bmaintainer\b|\bjfolcini\b|\bjavier\b/i],
  [
    'false premise / already done',
    /premise|already (fixed|on main|merged|done|landed)|duplicate (issue|pr)/i,
  ],
  ['flaky tests', /flak/i],
  [
    'timeouts & resources',
    /timed? ?out|timeout|\bOOM\b|out of memory|no space|ENOSPC|\bdisk\b|\bkilled\b/i,
  ],
  ['CI runs & capacity', /\bCI\b|workflow|runner|re-?run|queued|validate-all/i],
  ['hooks (prek, pre-commit, pre-push)', /\bprek\b|pre-commit|pre-push|\bhooks?\b/i],
  ['codegen (sqlx, bindings)', /sqlx|gen-sqlx|bindings\.ts|specta|codegen/i],
  ['lint & types', /oxlint|clippy|\btsc\b|typecheck|\blint\w*/i],
  ['git, merges & worktrees', /conflict|rebase|force-push|\bstash|worktree|merge (main|origin)/i],
  ['stale docs & copies', /stale|drift|out of date|outdated|dead (link|citation)/i],
  ['mock vs real backend', /tauri-mock|\bmock\b|conformance|\bbridge\b/i],
  ['e2e lanes', /playwright|\be2e\b|webdriver|wdio/i],
  ['review & reviewer bot', /\breview(er|s)?\b|re-review|\bbot\b/i],
  ['agents & orchestration', /subagent|subsession|builder|orchestrat/i],
  ['session-log process', /session[- ]log|numbering guard/i],
  ['dependencies & pins', /dependabot|\bbump\w*|cooldown|pins?\.txt|lockfile|cargo update/i],
  ['android', /android|gradle|\bapk\b|emulator|\badb\b/i],
  ['performance', /\bperf\b|bench\w*|\bslow\w*|latency/i],
]

// Section headings or bold lead-ins whose whole text is a lesson.
const NOTES_RE =
  /^(?:#{2,5} |\*\*)(traps?|lessons?(?: learned)?|process notes|notes for the next session|honest caveats|what was (?:slow|wrong|hard)|gotchas?|pitfalls?|friction|surprises?|left as it is)\b/i

/** The prose sentences of `text`, without code fences or tables. */
export function sentencesOf(text) {
  const prose = eachLine(text, (line, fenced) => (fenced || /^\s*\|/.test(line) ? '' : line)).join(
    '\n',
  )
  return prose
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.) )/)
    .flatMap((para) =>
      para
        .replace(/\s+/g, ' ')
        .trim()
        .split(/(?<=[.!?])\s+(?=[A-Z`*(#])/),
    )
    .map((s) => s.replace(/^(?:[-*]|\d+\.)\s+/, '').trim())
    .filter((s) => s.length > 12 && !s.startsWith('#'))
}

/** True when `sentence` reports friction rather than routine process. */
export function isFriction(sentence) {
  return !CHECKLIST.test(sentence) && FRICTION.test(sentence.replace(ROUTINE, ' '))
}

/** The themes `sentence` falls under; `other` when none does. */
export function themesOf(sentence) {
  const hits = THEMES.filter(([, re]) => re.test(sentence)).map(([name]) => name)
  return hits.length > 0 ? hits : ['other']
}

/** The text of each lesson section (see NOTES_RE) in `text`. */
export function notesOf(text) {
  const out = []
  /** @type {string[] | null} */
  let current = null
  eachLine(text, (line, fenced) => {
    if (fenced) return
    const startsBlock = /^#{2,5} /.test(line) || /^\*\*[^*]+[.:]\*\*/.test(line)
    if (startsBlock) {
      current = NOTES_RE.test(line) ? [line.replace(/^#{2,5} /, '')] : null
      if (current) out.push(current)
    } else if (current) {
      current.push(line)
    }
  })
  return out.map((lines) => lines.join('\n').trim()).filter((t) => t.length > 0)
}

/** Parses a RANGE argument against the newest session number `max`. */
export function parseRange(spec, max, reflectedThrough) {
  if (spec === 'all') return { from: 1, to: max }
  if (spec === 'new') return { from: reflectedThrough + 1, to: max }
  if (spec === 'latest') return { from: hundredOf(max).first, to: max }
  const m = /^(\d+)(?:\s*(?:-|–|\.\.)\s*(\d+))?$/.exec(spec)
  if (!m) throw new Error(`range "${spec}" is not new, all, latest, N or A-B`)
  const from = Number(m[1])
  const to = m[2] === undefined ? from : Number(m[2])
  if (from > to) throw new Error(`range "${spec}" runs backwards`)
  return { from, to }
}

/** The last session a reflection covered, or 0. */
export function lastReflected(sessions) {
  let last = 0
  for (const s of sessions) {
    for (const m of s.text.matchAll(new RegExp(REFLECTED_RE.source, 'gm')))
      last = Math.max(last, Number(m[2]))
  }
  return last
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** The digest of `sessions` (already filtered to the range), as markdown. */
export function renderDigest(sessions, { from, to }, { examples = 8, notes = 40 } = {}) {
  /** @type {Map<string, Array<{ s: { num: number, suffix: string, text: string }, sentence: string }>>} */
  const byTheme = new Map([...THEMES.map(([name]) => name), 'other'].map((name) => [name, []]))
  // Per hundred, by its first number: the sessions each theme was seen in.
  /** @type {Map<number, Map<string, number>>} */
  const bundles = new Map()
  for (const s of sessions) {
    const bundle = hundredOf(s.num).first
    const counts = bundles.get(bundle) ?? new Map()
    bundles.set(bundle, counts)
    const seen = new Set()
    for (const sentence of sentencesOf(s.text).filter(isFriction)) {
      for (const theme of themesOf(sentence)) {
        byTheme.get(theme)?.push({ s, sentence })
        if (!seen.has(theme)) {
          seen.add(theme)
          counts.set(theme, (counts.get(theme) ?? 0) + 1)
        }
      }
    }
  }
  const sessionsOf = (hits) => [...new Set(hits.map((h) => idOf(h.s)))]
  const recent = [...bundles.keys()].toSorted((a, b) => b - a).slice(0, 5)

  const out = [
    `# Session-log digest: sessions ${from}–${to}`,
    '',
    `${sessions.length} sessions, newest first. A friction sentence names a failure, a retry, a trap or a correction; a theme counts the sessions with one. Read a session in full with \`grep -nE '^## Session N( |$)' docs/session-log/sessions-*.md\` or its \`session-N-*.md\` file.`,
    '',
    `| theme | sessions | newest | ${recent.map((b) => `${b}–${b + 99}`).join(' | ')} |`,
    `| --- | --- | --- | ${recent.map(() => '---').join(' | ')} |`,
  ]
  // Largest first, with the unthemed remainder last.
  const ranked = [...byTheme.entries()]
    .filter(([, hits]) => hits.length > 0)
    .toSorted(
      (a, b) =>
        Number(a[0] === 'other') - Number(b[0] === 'other') ||
        sessionsOf(b[1]).length - sessionsOf(a[1]).length,
    )
  for (const [theme, hits] of ranked) {
    const counts = recent.map((b) => bundles.get(b)?.get(theme) ?? 0)
    out.push(
      `| ${theme} | ${sessionsOf(hits).length} | ${sessionsOf(hits)[0]} | ${counts.join(' | ')} |`,
    )
  }
  for (const [theme, hits] of ranked) {
    const ids = sessionsOf(hits)
    out.push('', `## ${theme}`, '', `Sessions (${ids.length}): ${clip(ids.join(', '), 400)}`, '')
    const shown = new Set()
    for (const { s, sentence } of hits) {
      if (shown.size >= examples) break
      if (shown.has(idOf(s))) continue
      shown.add(idOf(s))
      out.push(`- **${idOf(s)}**: ${clip(sentence, 300)}`)
    }
  }
  const noted = sessions.flatMap((s) => notesOf(s.text).map((text) => ({ s, text })))
  out.push('', `## Lesson sections (${Math.min(notes, noted.length)} of ${noted.length})`)
  for (const { s, text } of noted.slice(0, notes)) {
    out.push(
      '',
      `### ${idOf(s)}: ${clip(titleOf(s), 100)}`,
      '',
      clip(text.replace(/\n{2,}/g, '\n'), 900),
    )
  }
  return `${out.join('\n')}\n`
}

function digest(root, args) {
  const opt = (name, fallback) => {
    const i = args.indexOf(name)
    if (i === -1) return fallback
    const n = Number(args[i + 1])
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} needs a whole number`)
    args.splice(i, 2)
    return n
  }
  const examples = opt('--examples', 8)
  const notes = opt('--notes', 40)
  if (args.length > 1) throw new Error(`one RANGE at most, got: ${args.join(' ')}`)
  const sessions = readSessions(join(root, 'docs/session-log'))
  if (sessions.length === 0) throw new Error('no session logs found under docs/session-log')
  const range = parseRange(args[0] ?? 'new', sessions[0].num, lastReflected(sessions))
  const inRange = sessions.filter((s) => s.num >= range.from && s.num <= range.to)
  if (inRange.length === 0) {
    console.log(`No sessions in ${range.from}–${range.to}: nothing new since the last reflection.`)
    return
  }
  process.stdout.write(renderDigest(inRange, range, { examples, notes }))
}

function main() {
  const root = resolve(import.meta.dirname, '..')
  const [command, ...args] = process.argv.slice(2)
  if (command === 'archive') {
    const dryRun = args.includes('--dry-run')
    if (args.some((a) => a !== '--dry-run'))
      throw new Error(`archive takes only --dry-run, got: ${args.join(' ')}`)
    archive(root, dryRun)
  } else if (command === 'digest') {
    digest(root, args)
  } else {
    throw new Error(
      'usage: session-logs.mjs archive [--dry-run] | digest [RANGE] [--examples N] [--notes N]',
    )
  }
}

const isMainModule =
  !!process.argv[1] && realpathSync(import.meta.filename) === realpathSync(process.argv[1])
if (isMainModule) {
  try {
    main()
  } catch (err) {
    console.error(`session-logs: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
