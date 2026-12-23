/**
 * AppearanceTab — theme cards and note text size, the look, accent and note typeface, then
 * interface zoom, animation speed, tooltip delay, and the custom CSS stylesheet
 * with its switch.
 *
 * Delegates each preference to its shared hook. The hooks are
 * localStorage-backed and re-read across windows via synthetic `storage`
 * events; App also mounts the hooks that apply app-wide DOM state at boot.
 */

import type React from 'react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { AccentPicker } from '@/components/settings/AccentPicker'
import { LookCards } from '@/components/settings/LookCards'
import { NoteFontCards } from '@/components/settings/NoteFontCards'
import { ThemeCards } from '@/components/settings/ThemeCards'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingRow, settingDescriptionId } from '@/components/ui/setting-row'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useCustomCss } from '@/hooks/useCustomCss'
import { type FontSize, useFontSize } from '@/hooks/useFontSize'
import { type MotionPreference, useMotionPreference } from '@/hooks/useMotionPreference'
import { type TooltipDelay, useTooltipDelay } from '@/hooks/useTooltipDelay'
import { CUSTOM_CSS_DOCS_URL } from '@/lib/config'
import { openUrl } from '@/lib/open-url'
import { isMobilePlatform } from '@/lib/platform'
import {
  INTERFACE_ZOOM_LEVELS,
  type InterfaceZoom,
  PREFERENCES,
  usePreference,
} from '@/lib/preferences'

// The trigger fills a phone row; from `sm` up it sits beside the label at a
// fixed width instead of stretching across the panel.
const SELECT_TRIGGER_WIDTH = 'sm:w-48'

export function AppearanceTab(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const { motion, setMotion } = useMotionPreference()
  const { tooltipDelay, setTooltipDelay } = useTooltipDelay()
  const { fontSize, setFontSize } = useFontSize()
  const customCss = useCustomCss()
  const [zoom, setZoom] = usePreference(PREFERENCES.interfaceZoom)
  const percent = new Intl.NumberFormat(i18n.language, { style: 'percent' })

  const handleFontSizeChange = useCallback(
    (value: string) => {
      setFontSize(value as FontSize)
    },
    [setFontSize],
  )

  const handleZoomChange = useCallback(
    (value: string) => {
      setZoom(Number(value) as InterfaceZoom)
    },
    [setZoom],
  )

  const handleMotionChange = useCallback(
    (value: string) => {
      setMotion(value as MotionPreference)
    },
    [setMotion],
  )

  const handleTooltipDelayChange = useCallback(
    (value: string) => {
      setTooltipDelay(value as TooltipDelay)
    },
    [setTooltipDelay],
  )

  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="space-y-6">
          <ThemeCards />

          {/* Note text size: block content only (`useFontSize`). */}
          <SettingRow
            label={t('settings.fontSizeLabel')}
            controlId="font-size-select"
            description={t('settings.fontSizeHelp')}
          >
            <Select value={fontSize} onValueChange={handleFontSizeChange}>
              <SelectTrigger
                id="font-size-select"
                className={SELECT_TRIGGER_WIDTH}
                aria-describedby={settingDescriptionId('font-size-select')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="small">{t('settings.fontSizeSmall')}</SelectItem>
                <SelectItem value="medium">{t('settings.fontSizeMedium')}</SelectItem>
                <SelectItem value="large">{t('settings.fontSizeLarge')}</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('settings.makeItYours')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <LookCards />
          <AccentPicker />
          <NoteFontCards />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-6">
          {/* Interface zoom (#5646): the webview's page zoom, desktop only. A phone
            follows the system font size instead. */}
          {isMobilePlatform() ? null : (
            <SettingRow
              label={t('settings.zoomLabel')}
              controlId="zoom-select"
              description={t('settings.zoomHelp')}
            >
              <Select value={String(zoom)} onValueChange={handleZoomChange}>
                <SelectTrigger
                  id="zoom-select"
                  className={SELECT_TRIGGER_WIDTH}
                  aria-describedby={settingDescriptionId('zoom-select')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INTERFACE_ZOOM_LEVELS.map((level) => (
                    <SelectItem key={level} value={String(level)}>
                      {percent.format(level)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
          )}

          {/* Animation speed. A single knob over the design-system `--motion-scale`
            token (see `useMotionPreference`): System follows the OS reduced-motion
            setting, Fast halves every duration, Off disables animations. */}
          <SettingRow
            label={t('settings.motionLabel')}
            controlId="motion-select"
            description={t('settings.motionHelp')}
          >
            <Select value={motion} onValueChange={handleMotionChange}>
              <SelectTrigger
                id="motion-select"
                className={SELECT_TRIGGER_WIDTH}
                aria-describedby={settingDescriptionId('motion-select')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="system">{t('settings.motionSystem')}</SelectItem>
                <SelectItem value="full">{t('settings.motionFull')}</SelectItem>
                <SelectItem value="fast">{t('settings.motionFast')}</SelectItem>
                <SelectItem value="off">{t('settings.motionOff')}</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>

          {/* Tooltip delay (#2851). A separate axis from animation speed: how
            long to hover before a tooltip opens. Only affects the app-level
            baseline that most tooltips inherit — the deliberate per-surface
            deviations (sidebar, toolbars, gutter) are unaffected. A finger does not
            hover, so a phone has no such row. */}
          {isMobilePlatform() ? null : (
            <SettingRow
              label={t('settings.tooltipDelayLabel')}
              controlId="tooltip-delay-select"
              description={t('settings.tooltipDelayHelp')}
            >
              <Select value={tooltipDelay} onValueChange={handleTooltipDelayChange}>
                <SelectTrigger
                  id="tooltip-delay-select"
                  className={SELECT_TRIGGER_WIDTH}
                  aria-describedby={settingDescriptionId('tooltip-delay-select')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="instant">{t('settings.tooltipDelayInstant')}</SelectItem>
                  <SelectItem value="fast">{t('settings.tooltipDelayFast')}</SelectItem>
                  <SelectItem value="default">{t('settings.tooltipDelayDefault')}</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
          )}

          {/* Custom CSS (#6558): the switch comes first and stays reachable while
            a broken sheet is applied; `agaric://settings/safe-mode` is the way
            back when the sheet hides Settings too. */}
          <div className="space-y-2">
            <SettingRow
              label={t('settings.customCssLabel')}
              controlId="custom-css-enabled"
              description={t('settings.customCssHelp')}
              info={t('settings.customCssInfo')}
            >
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void openUrl(CUSTOM_CSS_DOCS_URL)}
                >
                  {t('settings.customCssDocs')}
                </Button>
                <Switch
                  id="custom-css-enabled"
                  aria-describedby={settingDescriptionId('custom-css-enabled')}
                  checked={customCss.enabled}
                  onCheckedChange={customCss.setEnabled}
                />
              </div>
            </SettingRow>
            <Textarea
              aria-label={t('settings.customCssTextLabel')}
              className="font-mono"
              spellCheck={false}
              rows={6}
              value={customCss.css}
              onChange={(e) => customCss.setCss(e.target.value)}
              placeholder=":root { --background: oklch(0.97 0.02 85); }"
            />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
