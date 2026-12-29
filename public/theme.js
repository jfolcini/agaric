/*
 * Puts the stored theme and look on <html> before the first frame. `applyStoredTheme`
 * (src/hooks/useTheme.ts) does the same, but only once the whole app has loaded, and
 * until then the window stood in the system's light or dark. A file and not inline: the
 * CSP allows no inline script. Without a stored look, `applyStoredTheme` picks the first.
 */
;(() => {
  const CLASSES = {
    light: [],
    dark: ['dark'],
    'solarized-light': ['theme-solarized-light'],
    'solarized-dark': ['dark', 'theme-solarized-dark'],
    dracula: ['dark', 'theme-dracula'],
    'one-dark-pro': ['dark', 'theme-one-dark-pro'],
  }
  const LOOKS = ['plain', 'spore', 'fly-agaric', 'foxfire']
  let theme = null
  let look = null
  try {
    theme = localStorage.getItem('theme-preference')
    look = localStorage.getItem('agaric:look')
  } catch {
    return
  }
  if (!LOOKS.includes(look)) return
  const is = (query) => matchMedia(query).matches
  if (!Object.hasOwn(CLASSES, theme)) theme = is('(prefers-color-scheme: dark)') ? 'dark' : 'light'
  const plain =
    (theme !== 'light' && theme !== 'dark') ||
    is('(prefers-contrast: more), (forced-colors: active)')
  document.documentElement.classList.add(...CLASSES[theme])
  document.documentElement.setAttribute('data-look', plain ? 'plain' : look)
})()
