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
