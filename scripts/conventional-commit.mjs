// commit-msg hook: refuse a message whose subject is not a Conventional Commit
// (https://www.conventionalcommits.org) or whose body does not follow a blank
// line. Merge commits and autosquash (`fixup!`, `squash!`, `amend!`) pass.
//
// Usage: node scripts/conventional-commit.mjs <message file>
import { readFileSync } from 'node:fs'
import process from 'node:process'

const TYPES = 'build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test'
const EXEMPT = /^(?:[Mm]erge\b|(?:amend|fixup|squash)! )/
const CONVENTIONAL = new RegExp(
  `^(?:${TYPES})(?:\\([\\p{L}\\p{N}_ :,\\-/.#]+\\))?!?: .+(?:\\n(?:\\n|$)|$)`,
  'iu',
)

const message = readFileSync(process.argv[2] ?? '', 'utf8')
  // What git drops itself: the diff `commit -v` appends, and comment lines.
  .replace(/^# -{24} >8 -{24}\n[^]*/m, '')
  .replace(/^#.*\n?/gm, '')

if (!EXEMPT.test(message) && !CONVENTIONAL.test(message)) {
  console.error(`Not a Conventional Commit: ${message.split('\n')[0]}`)
  console.error('Want "type(scope)!: subject", scope and ! optional, then a blank line before any')
  console.error(`body. Types: ${TYPES.replaceAll('|', ', ')}.`)
  process.exit(1)
}
