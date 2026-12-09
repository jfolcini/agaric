/**
 * WCAG AA contrast regression guard for theme OKLCH tokens (#744).
 *
 * Several theme color tokens in `src/index.css` are used as body text on a
 * paired background (e.g. a Button label `--primary-foreground` on `--primary`,
 * or muted helper text `--muted-foreground` on `--background`). WCAG 2.x
 * requires a contrast ratio of at least 4.5:1 for normal-size text.
 *
 * Two pairs previously failed:
 *   - `--primary-foreground` on `--primary` (light + dark) = 4.09:1
 *   - Solarized Light `--muted-foreground` on `--background` = 3.89:1
 *
 * This test recomputes contrast from scratch (OKLCH → linear sRGB →
 * relative luminance → WCAG ratio) so a real regression — not a guessed
 * number — fails the suite. The token values below are mirrored from
 * `src/index.css`; if a value there changes, update it here too.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { dueDateColor, getTodayString } from '@/lib/date-utils'
import { HIGHLIGHT_COLORS } from '@/lib/highlight-colors'
import { TAG_COLOR_PRESETS } from '@/lib/tag-colors'

type Oklch = readonly [L: number, C: number, h: number]

/** OKLCH (D65) → linear-light sRGB, per the Oklab/CSS Color 4 matrices. */
function oklchToLinearSrgb([L, C, hDeg]: Oklch): [number, number, number] {
  const h = (hDeg * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b

  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3

  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x))

/** WCAG 2.x relative luminance from a linear-light sRGB OKLCH color. */
function relativeLuminance(color: Oklch): number {
  const [r, g, b] = oklchToLinearSrgb(color)
  return 0.2126 * clamp01(r) + 0.7152 * clamp01(g) + 0.0722 * clamp01(b)
}

/** WCAG 2.x contrast ratio between two OKLCH colors. */
function contrastRatio(fg: Oklch, bg: Oklch): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

const AA_NORMAL = 4.5
/** WCAG 1.4.11 minimum for a non-text indicator such as the focus ring. */
const NON_TEXT = 3

// Body-text token pairs mirrored from src/index.css. `min` is the WCAG ratio
// the pair must clear for the text size it renders at (all normal text → 4.5).
const PAIRS: ReadonlyArray<{
  name: string
  fg: Oklch
  bg: Oklch
  min: number
}> = [
  // ── Fixed in #744; ink since #5332 ─────────────────────────────────
  {
    name: 'light: --primary-foreground on --primary (Button label)',
    fg: [0.985, 0.004, 70],
    bg: [0.22, 0.01, 70],
    min: AA_NORMAL,
  },
  {
    name: 'dark: --primary-foreground on --primary (Button label)',
    fg: [0.2, 0.006, 70],
    bg: [0.86, 0.008, 70],
    min: AA_NORMAL,
  },
  {
    name: 'Solarized Light: --muted-foreground on --background',
    fg: [0.5, 0.02, 210],
    bg: [0.97, 0.02, 85],
    min: AA_NORMAL,
  },
  // ── Passing calibration pairs (left unchanged in #744) ─────────────
  {
    name: 'default: --muted-foreground on --background',
    fg: [0.51, 0.02, 70],
    bg: [0.99, 0.004, 70],
    min: AA_NORMAL,
  },
  // ── #1097: dark-family card/popover surfaces are tonally lifted above
  //    --background; --card-foreground/--popover-foreground must still clear AA
  //    on the brighter (lower-contrast) surface. ──────────────────────────
  {
    name: 'dark: --card-foreground on lifted --card',
    fg: [0.955, 0.004, 70],
    bg: [0.235, 0.006, 70],
    min: AA_NORMAL,
  },
  {
    name: 'Solarized Dark: --card-foreground on lifted --card',
    fg: [0.68, 0.01, 195],
    bg: [0.27, 0.04, 210],
    min: AA_NORMAL,
  },
  {
    name: 'Dracula: --card-foreground on lifted --card',
    fg: [0.96, 0.01, 90],
    bg: [0.32, 0.03, 275],
    min: AA_NORMAL,
  },
  {
    name: 'One Dark Pro: --card-foreground on lifted --card',
    fg: [0.75, 0.02, 255],
    bg: [0.33, 0.02, 260],
    min: AA_NORMAL,
  },
]

describe('theme OKLCH contrast (WCAG AA)', () => {
  it('reproduces a known WCAG ratio (sanity-checks the math)', () => {
    // Pure black on pure white is exactly 21:1.
    expect(contrastRatio([0, 0, 0], [1, 0, 0])).toBeCloseTo(21, 1)
    // The pre-fix --primary pair (L 0.55) was the documented 4.09:1 failure.
    expect(contrastRatio([0.911, 0.04, 84.583], [0.55, 0.188, 28.71])).toBeCloseTo(4.09, 1)
  })

  it.each(PAIRS)('$name clears its WCAG ratio', ({ fg, bg, min }) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(min)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Live-CSS guard (#1684).
//
// The PAIRS table above mirrors token values by hand, so a tweak in
// `src/index.css` can silently drift below AA while this suite stays green.
// The block below instead parses the *actual* OKLCH declarations out of
// `src/index.css` per theme selector and asserts the contrast guarantees the
// CSS comments themselves document — so a regression in the stylesheet fails
// CI, not just a stale copy.
// ─────────────────────────────────────────────────────────────────────────

// Resolved from the project root (vitest cwd) so it stays valid regardless of
// how `import.meta.url` is exposed under the test transform.
const CSS_PATH = resolve(process.cwd(), 'src/index.css')
const CSS_SOURCE = readFileSync(CSS_PATH, 'utf8')

/**
 * Slice the declaration body of a top-level theme selector (`:root`, `.dark`,
 * `.theme-solarized-light`, …) from the stylesheet. Brace-counts from the
 * selector's opening `{` so nested at-rules/blocks don't truncate it early.
 */
function themeBlock(selector: string): string {
  // Anchor on a selector that begins a line so we don't match it inside a
  // descendant rule like `.dark .hljs`.
  const re = new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`)
  const m = re.exec(CSS_SOURCE)
  if (!m) throw new Error(`theme selector not found in index.css: ${selector}`)
  return blockBody(CSS_SOURCE, m.index + m[0].length)
}

/** The body of the block whose opening `{` ends just before `start`. */
function blockBody(css: string, start: number): string {
  let depth = 1
  let i = start
  for (; i < css.length && depth > 0; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}') depth--
  }
  return css.slice(start, i - 1)
}

/** The last `--token: oklch(...)` declared in `css` (later declarations win). */
function findOklch(css: string, token: string): Oklch | undefined {
  const re = new RegExp(`--${token}\\s*:\\s*oklch\\(\\s*([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)`, 'g')
  let last: Oklch | undefined
  for (const m of css.matchAll(re)) last = [Number(m[1]), Number(m[2]), Number(m[3])]
  return last
}

function readOklch(block: string, token: string): Oklch {
  const value = findOklch(block, token)
  if (!value) throw new Error(`token --${token} (oklch) not found in theme block`)
  return value
}

/**
 * Every rule body inside `@media (prefers-contrast: more)` whose selector list
 * names `selector`, concatenated in source order so `findOklch` sees the
 * cascade winner last.
 */
function highContrastBody(selector: ':root' | '.dark' | '*'): string {
  const css = CSS_SOURCE.replace(/\/\*[\s\S]*?\*\//g, '')
  let out = ''
  for (const media of css.matchAll(/@media \(prefers-contrast: more\) \{/g)) {
    const body = blockBody(css, media.index + media[0].length)
    for (const rule of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if ((rule[1] ?? '').split(',').some((s) => s.trim() === selector)) out += rule[2]
    }
  }
  return out
}

// Each entry mirrors a contrast guarantee asserted in an index.css comment.
const DOCUMENTED_GUARANTEES: ReadonlyArray<{
  name: string
  selector: string
  fg: string
  bg: string
  min: number
  /** Documented ratio from the CSS comment, for a tighter regression bound. */
  documented: number
}> = [
  {
    // index.css :root --primary: ink, "16.6:1"
    name: 'light :root — --primary-foreground on --primary ≈16.59:1',
    selector: ':root',
    fg: 'primary-foreground',
    bg: 'primary',
    min: AA_NORMAL,
    documented: 16.59,
  },
  {
    // index.css .dark --primary: "Ink inverts … 11.8:1"
    name: 'dark .dark — --primary-foreground on --primary ≈11.82:1',
    selector: '.dark',
    fg: 'primary-foreground',
    bg: 'primary',
    min: AA_NORMAL,
    documented: 11.82,
  },
  {
    // index.css :root --ring is var(--primary): "16.8:1 on --background"
    name: 'light :root — --ring (its --primary) on --background ≈16.83:1',
    selector: ':root',
    fg: 'primary',
    bg: 'background',
    min: NON_TEXT,
    documented: 16.83,
  },
  {
    // index.css .dark --ring is var(--primary): "12.1:1 on --background"
    name: 'dark .dark — --ring (its --primary) on --background ≈12.06:1',
    selector: '.dark',
    fg: 'primary',
    bg: 'background',
    min: NON_TEXT,
    documented: 12.06,
  },
  {
    // index.css .theme-solarized-dark: 0.69 "clears 4.5:1 on every surface it sits on" (#6160)
    name: 'Solarized Dark — --muted-foreground on --popover ≈5.4:1',
    selector: '.theme-solarized-dark',
    fg: 'muted-foreground',
    bg: 'popover',
    min: AA_NORMAL,
    documented: 5.39,
  },
  {
    // index.css .theme-one-dark-pro: 0.73 "clears 4.5:1 on every surface it sits on" (#6160)
    name: 'One Dark Pro — --muted-foreground on --popover ≈5.1:1',
    selector: '.theme-one-dark-pro',
    fg: 'muted-foreground',
    bg: 'popover',
    min: AA_NORMAL,
    documented: 5.11,
  },
  {
    // index.css ~466-468: "muted-foreground … L 0.58 → 0.50 raises it to ≈5.45:1"
    name: 'Solarized Light — --muted-foreground on --background ≈5.45:1',
    selector: '.theme-solarized-light',
    fg: 'muted-foreground',
    bg: 'background',
    min: AA_NORMAL,
    documented: 5.45,
  },
]

describe('documented CSS contrast guarantees hold in src/index.css (#1684)', () => {
  it('the parser locates a known token and theme block', () => {
    // --background in :root is warm stone (#5332); a smoke test that the
    // brace-matching slice + token regex agree with the live stylesheet.
    expect(readOklch(themeBlock(':root'), 'background')).toEqual([0.99, 0.004, 70])
  })

  it.each(DOCUMENTED_GUARANTEES)(
    '$name (parsed from index.css)',
    ({ selector, fg, bg, min, documented }) => {
      const block = themeBlock(selector)
      const ratio = contrastRatio(readOklch(block, fg), readOklch(block, bg))
      // Hard floor: never regress below the WCAG minimum the comment promises.
      expect(ratio).toBeGreaterThanOrEqual(min)
      // Soft bound: stay within tolerance of the ratio the comment documents,
      // so a token tweak that changes the real contrast trips this test.
      expect(ratio).toBeCloseTo(documented, 1)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// Focus ring, chips, hover surfaces and graph nodes in every theme (#5332, #5429).
//
// Each token resolves through the cascade the page sees: a `prefers-contrast:
// more` override first (a `*` rule sets the token on every element below the
// root, so it beats the inherited theme value; the `:root` / `.dark` rules come
// later in index.css than every theme block), then the theme's own block, then
// `.dark` for the dark themes (`useTheme` sets both classes), then `:root`.
// ─────────────────────────────────────────────────────────────────────────

const THEMES = [
  { theme: 'Light', selector: ':root', dark: false },
  { theme: 'Dark', selector: '.dark', dark: true },
  { theme: 'Solarized Light', selector: '.theme-solarized-light', dark: false },
  { theme: 'Solarized Dark', selector: '.theme-solarized-dark', dark: true },
  { theme: 'Dracula', selector: '.theme-dracula', dark: true },
  { theme: 'One Dark Pro', selector: '.theme-one-dark-pro', dark: true },
] as const

type Theme = (typeof THEMES)[number]

const HIGH_CONTRAST_ROOT = highContrastBody(':root')
const HIGH_CONTRAST_DARK = highContrastBody('.dark')
const HIGH_CONTRAST_EVERY_ELEMENT = highContrastBody('*')

function cascade(theme: Theme, highContrast: boolean): string[] {
  const highContrastLayers = theme.dark
    ? [HIGH_CONTRAST_EVERY_ELEMENT, HIGH_CONTRAST_DARK, HIGH_CONTRAST_ROOT]
    : [HIGH_CONTRAST_EVERY_ELEMENT, HIGH_CONTRAST_ROOT]
  return [
    ...(highContrast ? highContrastLayers : []),
    themeBlock(theme.selector),
    ...(theme.dark ? [themeBlock('.dark')] : []),
    themeBlock(':root'),
  ]
}

function resolveToken(theme: Theme, highContrast: boolean, token: string): Oklch {
  // A token that names another (`--graph-accent: var(--brand)`) takes its value.
  const alias = /^var\(--([\w-]+)\)$/.exec(resolveDeclaration(theme, highContrast, token))?.[1]
  if (alias !== undefined) return resolveToken(theme, highContrast, alias)
  for (const css of cascade(theme, highContrast)) {
    const value = findOklch(css, token)
    if (value) return value
  }
  throw new Error(`--${token} resolves to no oklch() value for ${theme.theme}`)
}

/** The raw value of the cascade-winning `--token` declaration, oklch() or not. */
function resolveDeclaration(theme: Theme, highContrast: boolean, token: string): string {
  for (const css of cascade(theme, highContrast)) {
    const values = [...css.matchAll(new RegExp(`--${token}\\s*:\\s*([^;]+);`, 'g'))]
    const last = values.at(-1)?.[1]
    if (last !== undefined) return last.trim()
  }
  throw new Error(`--${token} is not declared for ${theme.theme}`)
}

const THEME_PAIRS = [
  { pair: 'focus ring on the page', fg: 'ring', bg: 'background', min: NON_TEXT },
  // --brand is inherited from :root / .dark by every theme (#5332).
  { pair: 'brand mark label (FAB)', fg: 'brand-foreground', bg: 'brand', min: AA_NORMAL },
  // Every theme: Button and Badge paint the fill opaque in dark themes too.
  {
    pair: 'destructive button label',
    fg: 'destructive-foreground',
    bg: 'destructive',
    min: AA_NORMAL,
  },
  { pair: 'P1 chip', fg: 'priority-urgent-foreground', bg: 'priority-urgent', min: AA_NORMAL },
  { pair: 'P2 chip', fg: 'priority-high-foreground', bg: 'priority-high', min: AA_NORMAL },
  { pair: 'P3 chip', fg: 'priority-normal-foreground', bg: 'priority-normal', min: AA_NORMAL },
  // Also every scheduled date: colour is for urgency (#7040).
  { pair: 'future due chip', fg: 'secondary-foreground', bg: 'secondary', min: AA_NORMAL },
  { pair: 'today due chip', fg: 'date-due-foreground', bg: 'date-due', min: AA_NORMAL },
  {
    pair: 'search match',
    fg: 'status-pending-foreground',
    bg: 'status-pending',
    min: AA_NORMAL,
  },
  { pair: 'overdue due chip', fg: 'alert-error-foreground', bg: 'alert-error', min: AA_NORMAL },
  // The Due panel's Overdue heading is text on the page, not a card (#7040).
  {
    pair: 'overdue heading',
    fg: 'alert-error-foreground',
    bg: 'background',
    min: AA_NORMAL,
  },
  { pair: 'hover / selected surface', fg: 'accent-foreground', bg: 'accent', min: AA_NORMAL },
  // Graph nodes are the buttons you pick out; the accent marks the current page (#5429).
  { pair: 'graph node', fg: 'graph-node', bg: 'background', min: NON_TEXT },
  { pair: 'graph current-page accent', fg: 'graph-accent', bg: 'background', min: NON_TEXT },
  // Journal pages are a kind of their own (#7040).
  { pair: 'graph journal node', fg: 'graph-journal', bg: 'background', min: NON_TEXT },
  // The selected tab's bar, on the document tab bar and every tab strip (#5924).
  { pair: 'selected tab bar', fg: 'tab-indicator', bg: 'background', min: NON_TEXT },
  // Query builder and Pair device put a tab strip on a dialog (#5920).
  { pair: 'selected tab bar in a dialog', fg: 'tab-indicator', bg: 'popover', min: NON_TEXT },
  // The checked ToggleGroup segment: its outline against the track and the
  // unchecked segments, and against its own fill (#5921).
  {
    pair: 'checked segment outline on the track',
    fg: 'foreground',
    bg: 'background',
    min: NON_TEXT,
  },
  { pair: 'checked segment outline on its fill', fg: 'foreground', bg: 'secondary', min: NON_TEXT },
  // Unchecked labels are muted, so the track stays --background (#5921).
  {
    pair: 'unchecked segment label on the track',
    fg: 'muted-foreground',
    bg: 'background',
    min: AA_NORMAL,
  },
  {
    pair: 'sidebar hover / active item',
    fg: 'sidebar-accent-foreground',
    bg: 'sidebar-accent',
    min: AA_NORMAL,
  },
  // Muted text on the surfaces it sits on, and the tokens `.hljs-*` paint a code
  // block's comments, keywords, built-ins, names and sections with on `bg-muted` (#6160).
  { pair: 'muted text / code comment', fg: 'muted-foreground', bg: 'muted', min: AA_NORMAL },
  { pair: 'muted text on hover', fg: 'muted-foreground', bg: 'accent', min: AA_NORMAL },
  { pair: 'muted text on secondary', fg: 'muted-foreground', bg: 'secondary', min: AA_NORMAL },
  // `Badge`'s `metadata` tone: a type label or a count in a list's card (#7040).
  { pair: 'type label on a list card', fg: 'muted-foreground', bg: 'card', min: AA_NORMAL },
  // A callout's label and icon on its tinted fill (#7040).
  { pair: 'callout info label', fg: 'alert-info-foreground', bg: 'alert-info', min: AA_NORMAL },
  {
    pair: 'callout warning label',
    fg: 'alert-warning-foreground',
    bg: 'alert-warning',
    min: AA_NORMAL,
  },
  { pair: 'callout tip label', fg: 'alert-tip-foreground', bg: 'alert-tip', min: AA_NORMAL },
  { pair: 'callout error label', fg: 'alert-error-foreground', bg: 'alert-error', min: AA_NORMAL },
  { pair: 'callout note label', fg: 'alert-note-foreground', bg: 'alert-note', min: AA_NORMAL },
  { pair: 'code keyword', fg: 'alert-error-foreground', bg: 'muted', min: AA_NORMAL },
  { pair: 'code built-in', fg: 'alert-warning-foreground', bg: 'muted', min: AA_NORMAL },
  { pair: 'code name / quote', fg: 'alert-tip-foreground', bg: 'muted', min: AA_NORMAL },
  { pair: 'code section', fg: 'alert-info-foreground', bg: 'muted', min: AA_NORMAL },
  // The check glyph on a completed task's filled box (#6528).
  { pair: 'DONE check mark', fg: 'task-done-foreground', bg: 'task-done', min: NON_TEXT },
  // The sync dot on the phone header's drawer button (#6528, #6870).
  { pair: 'sync dot, idle', fg: 'sync-idle', bg: 'background', min: NON_TEXT },
  { pair: 'sync dot, syncing', fg: 'sync-active', bg: 'background', min: NON_TEXT },
] as const

const CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    THEME_PAIRS.map(({ pair, fg, bg, min }) => ({
      pair,
      fg,
      bg,
      min,
      theme,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
      highContrast,
    })),
  ),
)

describe('focus ring, chips, hover surfaces and graph nodes clear WCAG in every theme', () => {
  it('the high-contrast reader finds the overrides, not the base theme', () => {
    // Without this, a parser that found nothing would re-measure the base
    // theme under every "(high contrast)" label and pass.
    expect(readOklch(HIGH_CONTRAST_ROOT, 'status-active')).not.toEqual(
      readOklch(themeBlock(':root'), 'status-active'),
    )
    expect(readOklch(HIGH_CONTRAST_DARK, 'status-active')).not.toEqual(
      readOklch(themeBlock('.dark'), 'status-active'),
    )
  })

  it('index.css paints the ring opaque, which the ring ratios assume', () => {
    // A `ring-ring/50` composites toward the page: 2.6:1 in light (#5332).
    expect(CSS_SOURCE).not.toMatch(/ring-ring\/\d/)
  })

  it.each(CASES)('$label — $pair', ({ theme, highContrast, fg, bg, min }) => {
    const ratio = contrastRatio(
      resolveToken(theme, highContrast, fg),
      resolveToken(theme, highContrast, bg),
    )
    expect(ratio).toBeGreaterThanOrEqual(min)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Two class spellings the app source never uses. A focus ring at an alpha
// composites toward the page and fails 3:1 (#5332, #7143): `focus-ring-visible`
// paints it opaque. `[@media(pointer:coarse)]` matches a mouse the desktop app
// reports as coarse (#7153): `coarse:` follows the platform's touch signal.
// ─────────────────────────────────────────────────────────────────────────

const SRC_ROOT = resolve(process.cwd(), 'src')
const APP_SOURCES = readdirSync(SRC_ROOT, { recursive: true, encoding: 'utf8' }).filter(
  (rel) => /\.tsx?$/.test(rel) && !rel.includes('__tests__') && !/\.test\.tsx?$/.test(rel),
)

const BANNED_CLASSES = [
  {
    spelling: 'focus ring at an alpha',
    pattern: /focus[\w-]*:ring-ring\/\d/,
    fix: 'paint the focus ring with focus-ring-visible',
  },
  {
    spelling: '[@media(pointer:coarse)]',
    pattern: /\[@media\(pointer:coarse\)\]/,
    fix: 'use the coarse: variant',
  },
]

describe('the app source spells no banned class (#7040)', () => {
  it.each(BANNED_CLASSES)('no $spelling', ({ pattern, fix }) => {
    // A walk that found nothing would pass every pattern.
    expect(APP_SOURCES).toContain(join('components', 'ui', 'button.tsx'))
    const hits = APP_SOURCES.flatMap((rel) =>
      readFileSync(join(SRC_ROOT, rel), 'utf8')
        .split('\n')
        .flatMap((line, i) => (pattern.test(line) ? [`src/${rel}:${i + 1}`] : [])),
    )
    expect(hits, fix).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Priority is its own scale (#7040): solid P1, tinted P2, neutral P3, all in
// ink, so no level shares a hue with overdue and destructive (red), due today
// (amber), in progress and focus (blue) or the search match (yellow).
// ─────────────────────────────────────────────────────────────────────────

const THEME_CASES = [false, true].flatMap((highContrast) =>
  THEMES.map((theme) => ({
    theme,
    highContrast,
    label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
  })),
)

describe('priority is an ink scale apart from every status hue (#7040)', () => {
  it.each(THEME_CASES)(
    '$label — P1, P2 and P3 carry no hue and step down from solid',
    ({ theme, highContrast }) => {
      const page = resolveToken(theme, highContrast, 'background')
      const levels = ['priority-urgent', 'priority-high', 'priority-normal'].map((token) =>
        resolveToken(theme, highContrast, token),
      )
      for (const [, chroma] of levels) expect(chroma).toBeLessThanOrEqual(0.04)
      const [p1, p2, p3] = levels.map(([lightness]) => Math.abs(lightness - page[0]))
      expect(p1).toBeGreaterThan(p2 ?? Infinity)
      expect(p2).toBeGreaterThan(p3 ?? Infinity)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// Colour roles stay apart in every theme (#7040).
//
// A role is the tokens that paint it (a chip's fill and text); its signature
// is the more chromatic of them, where its hue lives. Two roles that the user
// must tell apart by colour are distinct when one has no hue and the other
// does, or when both have a hue and the hues sit 30° or more apart: the
// collisions #7040 found were 0–15° apart (P2 and the yellow due chip at 90°,
// P1 and overdue at 25°, P3, DOING and focus at 250–265°), while the roles that
// do read apart (done green, in-progress blue, overdue red) sit 60° or more
// apart. "No hue" is chroma 0.04 or less, the ceiling of the warm-stone and
// Solarized base neutrals. Brand and destructive keep one red, so they are
// told apart by lightness: 0.08 or more, four OKLab just-noticeable steps
// (~0.02 each). The dark popover sits 0.03 or more above the card it opens
// over, the order of the step between the dark surfaces (page to card 0.045).
// ─────────────────────────────────────────────────────────────────────────

const NO_HUE = 0.04
const MIN_HUE_GAP = 30
const MIN_LIGHTNESS_GAP = 0.08
const MIN_SURFACE_STEP = 0.03

/** The tokens `dueDateColor` paints a date due today with (`bg-x text-x-foreground`). */
const DUE_TODAY = [...dueDateColor(getTodayString()).matchAll(/(?:bg|text)-([\w-]+)/g)].map(
  (m) => m[1] ?? '',
)

const HUE_ROLES = {
  P1: ['priority-urgent', 'priority-urgent-foreground'],
  P2: ['priority-high', 'priority-high-foreground'],
  P3: ['priority-normal', 'priority-normal-foreground'],
  overdue: ['alert-error', 'alert-error-foreground'],
  destructive: ['destructive'],
  'due today': DUE_TODAY,
  // A scheduled chip is neutral; these paint the Month and date-picker dots.
  scheduled: ['date-scheduled', 'date-scheduled-foreground'],
  'DOING / in progress': ['status-active', 'status-active-foreground'],
  'focus ring': ['ring'],
  // Month's today disc (`MonthlyDayCell`) and the date picker's outline are ink.
  today: ['foreground'],
  brand: ['brand'],
} as const satisfies Record<string, readonly string[]>

type HueRole = keyof typeof HUE_ROLES

const HUE_PAIRS: ReadonlyArray<readonly [HueRole, HueRole]> = [
  ['P1', 'overdue'],
  ['P1', 'destructive'],
  ['P2', 'due today'],
  ['due today', 'overdue'],
  ['scheduled', 'due today'],
  ['P3', 'DOING / in progress'],
  ['P3', 'focus ring'],
  ['today', 'brand'],
  ['today', 'destructive'],
]

function signature(theme: Theme, highContrast: boolean, role: HueRole): Oklch {
  const colors = HUE_ROLES[role].map((token) => resolveToken(theme, highContrast, token))
  return colors.reduce((a, b) => (b[1] > a[1] ? b : a))
}

function hueGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return Math.min(d, 360 - d)
}

const ROLE_CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    HUE_PAIRS.map(([a, b]) => ({
      a,
      b,
      theme,
      highContrast,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
    })),
  ),
)

describe('colour roles stay distinguishable in every theme (#7040)', () => {
  it('reads the due-today tokens from dueDateColor', () => {
    expect(DUE_TODAY).toHaveLength(2)
  })

  it.each(ROLE_CASES)('$label — $a vs $b', ({ a, b, theme, highContrast }) => {
    const [, chromaA, hueA] = signature(theme, highContrast, a)
    const [, chromaB, hueB] = signature(theme, highContrast, b)
    const huedA = chromaA > NO_HUE
    const huedB = chromaB > NO_HUE
    if (!huedA && !huedB && (a === 'focus ring' || b === 'focus ring')) {
      // An ink ring (the default themes, #7155) is told from a neutral chip by
      // lightness, as brand is from destructive.
      const [lightA] = signature(theme, highContrast, a)
      const [lightB] = signature(theme, highContrast, b)
      expect(Math.abs(lightA - lightB)).toBeGreaterThanOrEqual(MIN_LIGHTNESS_GAP - 1e-9)
      return
    }
    // Two neutrals have nothing to tell them apart by colour.
    expect(huedA || huedB, 'one of them carries a hue').toBe(true)
    if (huedA && huedB) expect(hueGap(hueA, hueB)).toBeGreaterThanOrEqual(MIN_HUE_GAP)
  })

  it.each(THEME_CASES)('$label — brand vs destructive by lightness', ({ theme, highContrast }) => {
    const [brand] = resolveToken(theme, highContrast, 'brand')
    const [destructive] = resolveToken(theme, highContrast, 'destructive')
    expect(Math.abs(brand - destructive)).toBeGreaterThanOrEqual(MIN_LIGHTNESS_GAP - 1e-9)
  })

  it('Dark — a popover sits above the card it opens over', () => {
    const dark = THEMES[1]
    const [popover] = resolveToken(dark, false, 'popover')
    const [card] = resolveToken(dark, false, 'card')
    expect(popover - card).toBeGreaterThanOrEqual(MIN_SURFACE_STEP)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Crimson, link and muted text in the default themes (#5332).
//
// Only Light and Dark: the alternate themes keep their own --destructive and
// --muted-foreground. The destructive label is pinned in every theme above.
// ─────────────────────────────────────────────────────────────────────────

const DEFAULT_THEME_PAIRS = [
  { pair: 'destructive text on the page', fg: 'destructive', bg: 'background' },
  { pair: 'link text on the page', fg: 'foreground', bg: 'background' },
  { pair: 'muted text on --muted (tag chip)', fg: 'muted-foreground', bg: 'muted' },
  { pair: 'muted text on the page', fg: 'muted-foreground', bg: 'background' },
  { pair: 'muted text on a hovered row', fg: 'muted-foreground', bg: 'accent' },
] as const

const DEFAULT_CASES = [false, true].flatMap((highContrast) =>
  THEMES.slice(0, 2).flatMap((theme) =>
    DEFAULT_THEME_PAIRS.map(({ pair, fg, bg }) => ({
      pair,
      fg,
      bg,
      theme,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
      highContrast,
    })),
  ),
)

describe('crimson, link and muted text clears WCAG AA in the default themes (#5332)', () => {
  it.each(DEFAULT_CASES)('$label — $pair', ({ theme, highContrast, fg, bg }) => {
    const ratio = contrastRatio(
      resolveToken(theme, highContrast, fg),
      resolveToken(theme, highContrast, bg),
    )
    expect(ratio).toBeGreaterThanOrEqual(AA_NORMAL)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Icons (#5368).
//
// The alternate themes tint the icons in ghost / outline buttons and sidebar
// nav rows from their palette, so each tint must clear 3:1 on every fill those
// icons sit on: the page, a hovered button, the sidebar and the active nav row.
// Light, Dark and high contrast keep ink icons (`currentColor`), whose
// contrast is the foreground's, already pinned above.
// ─────────────────────────────────────────────────────────────────────────

const ICON_GROUNDS = ['background', 'accent', 'sidebar', 'sidebar-accent'] as const

const ICON_CASES = THEMES.slice(2).flatMap((theme) =>
  ICON_GROUNDS.map((bg) => ({ theme, bg, label: theme.theme })),
)

const INK_ICON_CASES = [
  ...THEMES.slice(0, 2).map((theme) => ({ theme, highContrast: false, label: theme.theme })),
  ...THEMES.map((theme) => ({
    theme,
    highContrast: true,
    label: `${theme.theme} (high contrast)`,
  })),
]

describe('icons clear 3:1 on their fills in every theme (#5368)', () => {
  it.each(ICON_CASES)('$label — --icon on --$bg', ({ theme, bg }) => {
    const ratio = contrastRatio(resolveToken(theme, false, 'icon'), resolveToken(theme, false, bg))
    expect(ratio).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it.each(INK_ICON_CASES)('$label — icons keep their parent ink', ({ theme, highContrast }) => {
    expect(resolveDeclaration(theme, highContrast, 'icon')).toBe('currentColor')
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Form-field outlines under "more contrast" (#6528).
//
// The default outline is a deliberate hairline; a user who asks the OS for
// more contrast must be able to see where an input or select begins.
// ─────────────────────────────────────────────────────────────────────────

describe('form-field outlines clear 3:1 under more contrast in every theme (#6528)', () => {
  it.each(THEMES.map((theme) => ({ theme, label: `${theme.theme} (high contrast)` })))(
    '$label — --input on --background',
    ({ theme }) => {
      const ratio = contrastRatio(
        resolveToken(theme, true, 'input'),
        resolveToken(theme, true, 'background'),
      )
      expect(ratio).toBeGreaterThanOrEqual(NON_TEXT)
    },
  )
})

// ─────────────────────────────────────────────────────────────────────────
// Every `--x-foreground` on its `--x`, and the cross pairs no naming rule
// reaches (#6528).
//
// The generator reads the token names out of the theme blocks, so a new
// `-foreground` token is measured in every theme without a new row. A pair
// already pinned above, with its own threshold, is not measured twice.
// ─────────────────────────────────────────────────────────────────────────

const CROSS_PAIRS = [
  // `text-primary` links and labels sit on the page.
  { pair: 'primary text on the page', fg: 'primary', bg: 'background', min: AA_NORMAL },
  // `text-destructive` errors inside cards and dialogs.
  { pair: 'destructive text on a card', fg: 'destructive', bg: 'card', min: AA_NORMAL },
  { pair: 'star on the page', fg: 'star', bg: 'background', min: NON_TEXT },
  { pair: 'custom task state dot', fg: 'task-custom', bg: 'background', min: NON_TEXT },
  { pair: '==highlight== text', fg: 'highlight-foreground', bg: 'highlight', min: AA_NORMAL },
] as const

const PINNED = new Set([...THEME_PAIRS, ...CROSS_PAIRS].map(({ fg, bg }) => `${fg} on ${bg}`))

const FOREGROUND_BASES = [
  ...new Set(
    THEMES.flatMap(({ selector }) =>
      [...themeBlock(selector).matchAll(/--([\w-]+)-foreground\s*:/g)].map((m) => m[1] ?? ''),
    ),
  ),
]

const GENERATED_PAIRS = FOREGROUND_BASES.map((base) => ({ fg: `${base}-foreground`, bg: base }))
  .filter(({ fg, bg }) => !PINNED.has(`${fg} on ${bg}`))
  .map(({ fg, bg }) => ({ pair: `--${fg} on --${bg}`, fg, bg, min: AA_NORMAL }))

const ALL_PAIR_CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    [...GENERATED_PAIRS, ...CROSS_PAIRS].map(({ pair, fg, bg, min }) => ({
      pair,
      fg,
      bg,
      min,
      theme,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
      highContrast,
    })),
  ),
)

describe('every foreground token clears WCAG on its background in every theme (#6528)', () => {
  it('the generator finds the chip tokens the hand-picked list missed', () => {
    const generated = GENERATED_PAIRS.map(({ fg }) => fg)
    expect(generated).toContain('op-tag-foreground')
    expect(generated).toContain('primary-foreground')
    // Each highlight colour (#6759) is measured in every theme.
    for (const color of HIGHLIGHT_COLORS) {
      expect(generated).toContain(`highlight-${color.id}-foreground`)
    }
    // Pinned above with the 3:1 glyph threshold, so not re-measured at 4.5.
    expect(generated).not.toContain('task-done-foreground')
  })

  it.each(ALL_PAIR_CASES)('$label — $pair', ({ theme, highContrast, fg, bg, min }) => {
    const ratio = contrastRatio(
      resolveToken(theme, highContrast, fg),
      resolveToken(theme, highContrast, bg),
    )
    expect(ratio).toBeGreaterThanOrEqual(min)
  })
})

// ─────────────────────────────────────────────────────────────────────────
// Canvas cards in a colour (#7214).
//
// `CardView` tints a coloured card's surface with its accent, `color-mix(in
// oklab, accent 20%, --card)` in a light theme and 9% in a dark one, and draws
// its edge in the accent towards the text colour, `color-mix(in oklab, accent
// 40%, --foreground)`. The card's text must read on every tint, and the edge
// must show on the canvas (`--background`).
// ─────────────────────────────────────────────────────────────────────────

/** `color-mix(in oklab, a share, b)`, back in OKLCH. */
function mixOklab(a: Oklch, share: number, b: Oklch): Oklch {
  const lab = ([L, C, h]: Oklch) => {
    const rad = (h * Math.PI) / 180
    return [L, C * Math.cos(rad), C * Math.sin(rad)] as const
  }
  const [la, aa, ba] = lab(a)
  const [lb, ab, bb] = lab(b)
  const mix = (x: number, y: number) => share * x + (1 - share) * y
  const [L, A, B] = [mix(la, lb), mix(aa, ab), mix(ba, bb)]
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180) / Math.PI]
}

const CANVAS_COLOR_CASES = [false, true].flatMap((highContrast) =>
  THEMES.flatMap((theme) =>
    TAG_COLOR_PRESETS.map(({ name }) => ({
      theme,
      highContrast,
      name,
      label: `${theme.theme}${highContrast ? ' (high contrast)' : ''}`,
    })),
  ),
)

describe('a canvas card in a colour keeps its text and its edge readable in every theme (#7214)', () => {
  it('mixes as CSS does: none of a colour is the other, all of it is itself', () => {
    expect(mixOklab([0.6, 0.1, 30], 0, [0.2, 0, 0])).toEqual([0.2, 0, 0])
    const [L, C, h] = mixOklab([0.6, 0.1, 30], 1, [0.2, 0, 0])
    expect([L, C, h].map((v) => Number(v.toFixed(9)))).toEqual([0.6, 0.1, 30])
  })

  it.each(CANVAS_COLOR_CASES)(
    '$label — $name: text on the tint',
    ({ theme, highContrast, name }) => {
      const accent = resolveToken(theme, highContrast, `accent-${name}`)
      const surface = mixOklab(
        accent,
        theme.dark ? 0.09 : 0.2,
        resolveToken(theme, highContrast, 'card'),
      )
      const ratio = contrastRatio(resolveToken(theme, highContrast, 'card-foreground'), surface)
      expect(ratio).toBeGreaterThanOrEqual(AA_NORMAL)
    },
  )

  it.each(CANVAS_COLOR_CASES)(
    '$label — $name: edge on the canvas',
    ({ theme, highContrast, name }) => {
      const accent = resolveToken(theme, highContrast, `accent-${name}`)
      const edge = mixOklab(accent, 0.4, resolveToken(theme, highContrast, 'foreground'))
      const ratio = contrastRatio(edge, resolveToken(theme, highContrast, 'background'))
      expect(ratio).toBeGreaterThanOrEqual(NON_TEXT)
    },
  )
})
