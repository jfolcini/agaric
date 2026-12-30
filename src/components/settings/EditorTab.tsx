/**
 * EditorTab — editor behaviour settings.
 *
 * Hosts *Edit pages as* (blocks or one page per document) and the
 * inline `:` emoji-picker toggle. The preference
 * is stored in localStorage under `EMOJI_PICKER_ENABLED_KEY` and read live by
 * the editor's emoji extension, so toggling it takes effect on the next
 * keystroke without remounting the editor.
 */

import type React from 'react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { Card, CardContent } from '@/components/ui/card'
import { FilterPill } from '@/components/ui/filter-pill'
import { SectionHeading } from '@/components/ui/section-heading'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { ToggleRow } from '@/components/ui/toggle-row'
import { useExternalImageAllowlist, useExternalImagePolicy } from '@/hooks/useExternalImagePolicy'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { EMOJI_PICKER_ENABLED_KEY, TAB_INDENTS_BLOCKS_KEY } from '@/lib/editor-preferences'
import { type ExternalImagePolicy, isExternalImagePolicy } from '@/lib/external-image-policy'
import { shortcutText } from '@/lib/keyboard-config'
import { useLocalStoragePreference } from '@/lib/local-storage-preference'
import { isMobilePlatform } from '@/lib/platform'
import { PREFERENCES, usePreference } from '@/lib/preferences'

export function EditorTab(): React.ReactElement {
  const { t } = useTranslation()
  const keyboardHints = useKeyboardHints()
  const [emojiEnabled, setEmojiEnabled] = useLocalStoragePreference<boolean>(
    EMOJI_PICKER_ENABLED_KEY,
    true,
  )
  const [tabIndents, setTabIndents] = useLocalStoragePreference<boolean>(
    TAB_INDENTS_BLOCKS_KEY,
    true,
  )
  // External-image load policy + the managed per-host allowlist.
  const { policy, setPolicy } = useExternalImagePolicy()
  const [linkPreviewFetch, setLinkPreviewFetch] = usePreference(PREFERENCES.linkPreviewHoverFetch)
  const [revealMarkdown, setRevealMarkdown] = usePreference(PREFERENCES.revealMarkdownSyntax)
  const [editMode, setEditMode] = usePreference(PREFERENCES.editMode)
  const { allowlist, removeHost } = useExternalImageAllowlist()

  const handlePolicyChange = useCallback(
    (value: string) => {
      // The Select can only emit the values we render, but validate defensively.
      if (!isExternalImagePolicy(value)) return
      setPolicy(value satisfies ExternalImagePolicy)
    },
    [setPolicy],
  )

  // Stable, sorted for a deterministic managed-domains list.
  const allowedHosts = [...allowlist].toSorted((a, b) => a.localeCompare(b))

  return (
    <Card>
      <CardContent className="space-y-6">
        {/* #5691 — the mode pages open in, on this device. */}
        <SettingRow
          label={t('settings.editor.editModeLabel')}
          controlId="edit-mode-select"
          description={
            keyboardHints
              ? t('settings.editor.editModeHelpKeys', { keys: shortcutText('togglePageMode') })
              : t('settings.editor.editModeHelp')
          }
        >
          <Select
            value={editMode}
            onValueChange={(value) => {
              if (value === 'blocks' || value === 'page') setEditMode(value)
            }}
          >
            <SelectTrigger
              id="edit-mode-select"
              className="sm:w-72"
              aria-describedby={settingDescriptionId('edit-mode-select')}
              data-testid="edit-mode-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="blocks">{t('settings.editor.editModeBlocks')}</SelectItem>
              <SelectItem value="page">{t('settings.editor.editModePage')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>

        <ToggleRow
          id="emoji-picker-toggle"
          label={t('settings.editor.emojiPickerLabel')}
          description={t('settings.editor.emojiPickerHelp')}
          checked={emojiEnabled}
          onCheckedChange={setEmojiEnabled}
          data-testid="emoji-picker-toggle"
        />

        {/* #912 — accessibility opt-out: turn off Tab-indent to restore Tab as
            the focus-navigation key. The block's menu still indents. */}
        {keyboardHints && (
          <ToggleRow
            id="tab-indent-toggle"
            label={t('settings.editor.tabIndentLabel')}
            description={t('settings.editor.tabIndentHelp')}
            info={t('settings.editor.tabIndentInfo')}
            checked={tabIndents}
            onCheckedChange={setTabIndents}
            data-testid="tab-indent-toggle"
          />
        )}

        <ToggleRow
          id="reveal-markdown-toggle"
          label={t('settings.editor.revealMarkdownLabel')}
          description={t('settings.editor.revealMarkdownHelp')}
          info={t('settings.editor.revealMarkdownInfo')}
          checked={revealMarkdown}
          onCheckedChange={setRevealMarkdown}
          data-testid="reveal-markdown-toggle"
        />

        {/* #1492 — external-image load policy (Always / Ask each time / Never).
            Privacy-first default is "click" (ask each time): external http(s)
            images show a placeholder until the user loads them; choosing Load
            remembers the domain. Local/data/asset/same-origin images are never
            gated. */}
        <SettingRow
          label={t('settings.editor.externalImageLabel')}
          controlId="external-image-policy-select"
          description={t('settings.editor.externalImageHelp')}
          info={t('settings.editor.externalImageInfo')}
        >
          <Select value={policy} onValueChange={handlePolicyChange}>
            <SelectTrigger
              id="external-image-policy-select"
              className="sm:w-72"
              aria-describedby={settingDescriptionId('external-image-policy-select')}
              data-testid="external-image-policy-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="always">{t('settings.editor.externalImageAlways')}</SelectItem>
              <SelectItem value="click">{t('settings.editor.externalImageClick')}</SelectItem>
              <SelectItem value="never">{t('settings.editor.externalImageNever')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>

        {/* Managed domains — hosts remembered via "Load" in Ask-each-time mode.
            Only surfaced when non-empty (keeps the tab clean for the common
            default). Removing a host stops its images auto-loading. */}
        {allowedHosts.length > 0 && (
          <div className="space-y-2" data-testid="external-image-allowlist">
            <SectionHeading level={2} size="sub">
              {t('settings.editor.externalImageAllowedHosts')}
            </SectionHeading>
            {/* Removable host chips via the shared FilterPill primitive (#1754) so
                the remove control matches the design system (lucide X icon, 44px
                coarse-pointer touch target, focus ring, accessible aria-label)
                instead of a bespoke text-× button. */}
            <ul className="flex flex-wrap gap-2 list-none m-0 p-0">
              {allowedHosts.map((host) => (
                <li key={host} className="contents">
                  <FilterPill
                    label={host}
                    onRemove={() => removeHost(host)}
                    removeAriaLabel={t('settings.editor.externalImageRemoveHost', { host })}
                    className="font-mono"
                    data-testid={`external-image-host-${host}`}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* #3684 — the hover/focus link-preview fetch is the only outbound
            request to a host chosen by note content rather than by the user. */}
        {!isMobilePlatform() && (
          <ToggleRow
            id="link-preview-fetch-toggle"
            label={t('settings.editor.linkPreviewLabel')}
            description={t('settings.editor.linkPreviewHelp')}
            info={t('settings.editor.linkPreviewInfo')}
            checked={linkPreviewFetch}
            onCheckedChange={setLinkPreviewFetch}
            data-testid="link-preview-fetch-toggle"
          />
        )}
      </CardContent>
    </Card>
  )
}
