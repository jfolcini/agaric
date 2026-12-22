/**
 * The Settings tabs. Out of `SettingsView.tsx` so the UI review tour
 * (`e2e/ui-review/`), whose tsconfig has no JSX, can name a shot for each.
 */
export type SettingsTab =
  | 'general'
  | 'appearance'
  | 'editor'
  | 'keyboard'
  | 'notifications'
  | 'spaces'
  | 'properties'
  | 'agent'
  | 'integrations'
  | 'sync'
  | 'data'
  | 'help'
  | 'status'
