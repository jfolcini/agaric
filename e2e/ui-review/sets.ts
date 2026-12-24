/**
 * What the UI review tour shoots in: a set is a window (`PROFILES`) in a look
 * (`LOOKS`), named `<profile>-<look>`.
 */

import { devices } from '@playwright/test'

import type { Layout } from './app'

const pixel = devices['Pixel 7']
const touch = { hasTouch: true, isMobile: true, userAgent: pixel.userAgent } as const

interface Profile {
  layout: Layout
  viewport: { width: number; height: number }
  deviceScaleFactor: number
  hasTouch?: true
  isMobile?: true
  userAgent?: string
}

export const PROFILES = {
  phone: { layout: 'phone', viewport: pixel.viewport, deviceScaleFactor: 2, ...touch },
  desktop: { layout: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  tablet: {
    layout: 'desktop',
    viewport: { width: 834, height: 1112 },
    deviceScaleFactor: 1,
    ...touch,
  },
  /** A phone on its side. */
  landscape: {
    layout: 'phone',
    viewport: { width: 915, height: 412 },
    deviceScaleFactor: 1,
    ...touch,
  },
  /** The narrowest that still has room for the side pane. */
  laptop: { layout: 'desktop', viewport: { width: 1024, height: 700 }, deviceScaleFactor: 1 },
  narrow: { layout: 'desktop', viewport: { width: 780, height: 700 }, deviceScaleFactor: 1 },
  ultrawide: { layout: 'desktop', viewport: { width: 2560, height: 1080 }, deviceScaleFactor: 1 },
  /** The interface zoom at 150%: the app's own setting zooms the Tauri window, which a browser lacks. */
  zoom150: { layout: 'desktop', viewport: { width: 960, height: 600 }, deviceScaleFactor: 1.5 },
  /** The windows of the README's and AppImageHub's pictures (`pictures.ts`): 1920 × 1200, 720 × 1466 and 2000 × 1400 px. */
  readme: { layout: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 4 / 3 },
  /** The same picture of a wider window, where Week has room for its seven columns. */
  'readme-wide': {
    layout: 'desktop',
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1.2,
  },
  'readme-phone': {
    layout: 'phone',
    viewport: { width: 360, height: 733 },
    deviceScaleFactor: 2,
    ...touch,
  },
  appimagehub: {
    layout: 'desktop',
    viewport: { width: 1250, height: 875 },
    deviceScaleFactor: 1.6,
  },
  /** Wide enough for the tasks beside the day, and for the week's columns. */
  'appimagehub-wide': {
    layout: 'desktop',
    viewport: { width: 1600, height: 1120 },
    deviceScaleFactor: 1.25,
  },
  /** The Snap Store's and the Microsoft Store's: 2560 × 1600 px, and the demo's 1280 × 800. */
  store: { layout: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 16 / 9 },
  'store-wide': {
    layout: 'desktop',
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1.6,
  },
  /** The Snap Store's banner, 2880 × 960 px: the app's window, beside its name. */
  banner: { layout: 'desktop', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  demo: { layout: 'desktop', viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1.25 },
} as const satisfies Record<string, Profile>

export interface Look {
  colorScheme?: 'light' | 'dark'
  forcedColors?: 'active'
  contrast?: 'more'
  /** Settings the app finds in `localStorage` as it starts. */
  settings?: Record<string, string>
}

const theme = (name: string): Look => ({ settings: { 'theme-preference': name } })

export const LOOKS = {
  light: { colorScheme: 'light' },
  dark: { colorScheme: 'dark' },
  'solarized-light': theme('solarized-light'),
  'solarized-dark': theme('solarized-dark'),
  dracula: theme('dracula'),
  'one-dark-pro': theme('one-dark-pro'),
  'plain-light': { colorScheme: 'light', settings: { 'agaric:look': 'plain' } },
  'plain-dark': { colorScheme: 'dark', settings: { 'agaric:look': 'plain' } },
  'fly-agaric-light': { colorScheme: 'light', settings: { 'agaric:look': 'fly-agaric' } },
  'fly-agaric-dark': { colorScheme: 'dark', settings: { 'agaric:look': 'fly-agaric' } },
  'foxfire-light': { colorScheme: 'light', settings: { 'agaric:look': 'foxfire' } },
  'foxfire-dark': { colorScheme: 'dark', settings: { 'agaric:look': 'foxfire' } },
  contrast: { contrast: 'more' },
  forced: { forcedColors: 'active' },
  large: { settings: { 'agaric-font-size': 'large' } },
  de: { settings: { 'agaric-language': 'de' } },
  'en-XA': { settings: { 'agaric-language': 'en-XA' } },
} as const satisfies Record<string, Look>

export type ProfileName = keyof typeof PROFILES
export type LookName = keyof typeof LOOKS
export type SetName = `${ProfileName}-${LookName}`

export const EVERY_SET = ['phone-light', 'phone-dark', 'desktop-light', 'desktop-dark'] as const
/** For what the same parts already show in dark elsewhere: forms, menus, states. */
export const LIGHT_SETS = ['phone-light', 'desktop-light'] as const
/** The themes beside light and dark, and the other looks in both. */
export const THEMES = [
  'solarized-light',
  'solarized-dark',
  'dracula',
  'one-dark-pro',
  'plain-light',
  'plain-dark',
  'fly-agaric-light',
  'fly-agaric-dark',
  'foxfire-light',
  'foxfire-dark',
] as const
