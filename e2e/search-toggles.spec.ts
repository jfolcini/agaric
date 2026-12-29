// @real-backend
/**
 * E2E — search-view toggles + invalid-regex inline error
 *
 *   - clicking each toggle flips its `aria-pressed` and outlines it while pressed;
 *   - each toggle changes which seeded blocks the results render;
 *   - regex mode is symmetric with normal mode (cluster-1): structured tokens
 *     are parsed out and applied as filters, only the free-text remainder is
 *     the regex pattern;
 *   - an invalid regex surfaces inline (`search-inline-error`) and a
 *     non-regex backend error renders the visible error state.
 */

import {
  clearConsoleErrors,
  expect,
  openSearchView,
  searchResultIds,
  seedSearchBlocks,
  submitSearch,
  test,
} from './helpers'

/** Where two buttons' looks differ: inset line, fill and ink, or `same`. */
async function cueDiff(
  a: import('@playwright/test').Locator,
  b: import('@playwright/test').Locator,
): Promise<string> {
  const cue = (btn: import('@playwright/test').Locator) =>
    btn.evaluate((el) => {
      const style = getComputedStyle(el)
      return `${style.boxShadow} ${style.backgroundColor} ${style.color}`
    })
  const [left, right] = [await cue(a), await cue(b)]
  return left === right ? 'same' : `${left} | ${right}`
}

interface MockErrorWindow extends Window {
  __injectMockError?: (
    command: string,
    error: string | { kind: string; message: string; code?: string },
  ) => void
  __clearMockErrors?: () => void
}

test.describe('Search toggles @search', () => {
  /** Capitalised, lower-case TODO, and a longer word: each toggle drops a different one. */
  let capitalised: string
  let lowerTodo: string
  let longerWord: string

  test.beforeEach(async ({ page }) => {
    await openSearchView(page)
    ;[capitalised, lowerTodo, longerWord] = (await seedSearchBlocks(page, [
      { content: 'Quokka zone' },
      { content: 'a quokka here', todo: 'TODO' },
      { content: 'quokkas everywhere' },
    ])) as [string, string, string]
  })

  test('case / word / regex toggles flip aria-pressed and outline the pressed one', async ({
    page,
  }) => {
    await expect(page.getByRole('group', { name: 'Search modes' })).toBeVisible()
    // The outline is the non-colour cue: the pressed fill barely differs from the ground.
    const outline = (btn: import('@playwright/test').Locator) =>
      btn.evaluate((el) => {
        const { boxShadow, color } = getComputedStyle(el)
        return boxShadow.includes(`${color} 0px 0px 0px 1px inset`)
      })

    for (const testId of [
      'search-toggle-case-sensitive',
      'search-toggle-whole-word',
      'search-toggle-regex',
    ]) {
      const btn = page.getByTestId(testId)
      await expect(btn).toHaveAttribute('aria-pressed', 'false')
      await btn.click()
      await expect(btn).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => outline(btn)).toBe(true)
      // Reset so toggles don't interact across the loop.
      await btn.click()
      await expect(btn).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(() => outline(btn)).toBe(false)
    }
  })

  test('Replace takes the mode toggles’ cue: plain while closed, outlined while open', async ({
    page,
  }) => {
    const mode = page.getByTestId('search-toggle-case-sensitive')
    const replace = page.getByTestId('search-replace-toggle')
    await expect.poll(() => cueDiff(replace, mode)).toBe('same')
    await mode.click()
    await replace.click()
    await page.mouse.move(0, 0)
    await expect(mode).toHaveAttribute('aria-pressed', 'true')
    await expect(replace).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(() => cueDiff(replace, mode)).toBe('same')
  })

  test('default search folds case and matches inside words', async ({ page }) => {
    await submitSearch(page, 'quokka')
    await expect
      .poll(() => searchResultIds(page))
      .toEqual([capitalised, lowerTodo, longerWord].toSorted())
  })

  test('case-sensitive toggle drops a differently cased match', async ({ page }) => {
    await page.getByTestId('search-toggle-case-sensitive').click()
    await submitSearch(page, 'quokka')
    await expect.poll(() => searchResultIds(page)).toEqual([lowerTodo, longerWord].toSorted())
  })

  test('whole-word toggle drops a match inside a longer word', async ({ page }) => {
    await page.getByTestId('search-toggle-whole-word').click()
    await submitSearch(page, 'quokka')
    await expect.poll(() => searchResultIds(page)).toEqual([capitalised, lowerTodo].toSorted())
  })

  test('whole-word toggle counts an accented letter as part of the word', async ({ page }) => {
    await seedSearchBlocks(page, [{ content: 'quokkaé ici' }])
    await page.getByTestId('search-toggle-whole-word').click()
    await submitSearch(page, 'quokka')
    await expect.poll(() => searchResultIds(page)).toEqual([capitalised, lowerTodo].toSorted())
  })

  // `@real-only`: the mock's search knows neither toggles nor highlights.
  test(
    'accents are ignored, except by a regex, and the accented letters are highlighted',
    { tag: '@real-only' },
    async ({ page }) => {
      const [composed, plain, decomposed] = (await seedSearchBlocks(page, [
        { content: 'un Café noir' },
        { content: 'a cafe there' },
        { content: 'le cafe\u0301 du coin' },
      ])) as [string, string, string]
      const all = [composed, plain, decomposed].toSorted()

      for (const query of ['cafe', 'café']) {
        await submitSearch(page, query)
        await expect.poll(() => searchResultIds(page)).toEqual(all)
      }
      await expect(page.locator('mark').filter({ hasText: /^Café$/ })).toHaveCount(1)

      await page.getByTestId('search-toggle-case-sensitive').click()
      await expect.poll(() => searchResultIds(page)).toEqual([plain, decomposed].toSorted())
      await expect(page.locator('mark').filter({ hasText: /^cafe\u0301$/ })).toHaveCount(1)

      await page.getByTestId('search-toggle-case-sensitive').click()
      await page.getByTestId('search-toggle-regex').click()
      await submitSearch(page, 'cafe there')
      await expect.poll(() => searchResultIds(page)).toEqual([plain])
      await submitSearch(page, 'café')
      await expect.poll(() => searchResultIds(page)).toEqual([composed])
    },
  )

  test('regex mode parses structured filters out of the pattern (symmetric with normal mode)', async ({
    page,
  }) => {
    await page.getByTestId('search-toggle-regex').click()
    // Cluster-1 — regex mode is SYMMETRIC with normal mode: `state:TODO` is
    // applied as a filter and only `qu.kka` is the pattern. No block holds the
    // literal text `qu.kka`, so a hit proves the pattern ran as a regex.
    await submitSearch(page, 'qu.kka state:TODO')
    await expect.poll(() => searchResultIds(page)).toEqual([lowerTodo])
  })
})

test.describe('Search backend-error surface @search', () => {
  test.afterEach(async ({ page }) => {
    await page.evaluate(() => {
      ;(window as unknown as MockErrorWindow).__clearMockErrors?.()
    })
    // The injected backend failure flows through logger.error → console.error;
    // clear the captured buffer so the global no-console-errors gate passes
    // (documented opt-out in helpers.ts).
    clearConsoleErrors(page)
  })

  // An invalid regex surfaces inline. The injection is the
  // structured `{ kind: 'validation', code: 'InvalidRegex' }` wire object a
  // real backend rejection carries, so the panel's code-discriminated
  // `regexError` lights up `search-inline-error` and the body error-state
  // is suppressed.
  // `@mock-only`: the mock answers an invalid pattern with no rows, not with
  // `InvalidRegex` (`buildSearchRegex`), so the error comes from `__injectMockError`.
  test(
    'invalid regex shows the inline error (search-inline-error)',
    { tag: '@mock-only' },
    async ({ page }) => {
      await openSearchView(page)
      await page.evaluate(() => {
        ;(window as unknown as MockErrorWindow).__injectMockError?.('search_blocks', {
          kind: 'validation',
          code: 'InvalidRegex',
          message: 'unclosed group at position 0',
        })
      })

      await page.getByTestId('search-toggle-regex').click()
      const input = page.getByRole('combobox', { name: 'Search blocks' })
      await input.fill('(unclosed')
      await input.press('Enter')

      const inlineError = page.getByTestId('search-inline-error')
      await expect(inlineError).toBeVisible()
      await expect(inlineError).toContainText('unclosed group')
      // The inline regex error owns the failure; the body error-state stays out.
      await expect(page.getByTestId('search-error-state')).toHaveCount(0)
    },
  )

  // `@mock-only`: the error comes from the mock's `__injectMockError`.
  test(
    'a non-regex backend error renders a visible error state',
    { tag: '@mock-only' },
    async ({ page }) => {
      await openSearchView(page)
      await page.evaluate(() => {
        ;(window as unknown as MockErrorWindow).__injectMockError?.(
          'search_blocks',
          'database is locked',
        )
      })

      const input = page.getByRole('combobox', { name: 'Search blocks' })
      await input.fill('anything')
      await input.press('Enter')

      // Generic (non-regex) failures previously left the panel blank;
      // they now render a visible, role="alert" error state.
      const errorState = page.getByTestId('search-error-state')
      await expect(errorState).toBeVisible()
      await expect(errorState).toHaveAttribute('role', 'alert')
    },
  )
})
