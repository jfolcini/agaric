/**
 * MeetingDialog — the `/meeting` dialog.
 *
 * Makes a meeting page through `add_meeting`: the title and date, a template
 * of the space, and under *Add a recording* its audio, transcript and summary,
 * each optional, the summary written as page content or attached as a file. The
 * page is linked from the block the command ran in, in one transaction, so
 * the success toast's Undo reverts the whole meeting. On a phone
 * (`usePhoneLayout`) it is a bottom sheet.
 */

import { format } from 'date-fns'
import { Plus } from 'lucide-react'
import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FileField } from '@/components/attachments/FileField'
import { meetingLinkPage } from '@/components/attachments/meeting-link'
import { DateField } from '@/components/properties/DateField'
import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SheetBody } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { unwrap, validationCode } from '@/lib/app-error'
import type {
  AddMeetingInput,
  BlockRow,
  MeetingFileInput,
  MeetingResult,
  WithOps,
} from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { blobToBase64, MAX_ATTACHMENT_BYTES } from '@/lib/file-utils'
import { formatBytes } from '@/lib/format'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { requireActiveScope } from '@/lib/space-scope'
import { loadTemplatePages } from '@/lib/template-utils'
import { buildFlatTree } from '@/lib/tree-utils'
import { writesSettled } from '@/lib/unanswered-writes'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

const NO_TEMPLATE = 'none'
const JOURNAL_DAY = /^\d{4}-\d{2}-\d{2}$/

type SummaryMode = 'text' | 'file'

/**
 * The day the meeting defaults to: the journal day the block is on, else
 * today.
 */
async function defaultMeetingDate(blockId: string | undefined): Promise<string> {
  if (blockId === undefined) return format(new Date(), 'yyyy-MM-dd')
  const block = unwrap(await commands.getBlock(blockId))
  const page = unwrap(await commands.getBlock(block.page_id ?? block.id))
  const title = String(page.content)
  return JOURNAL_DAY.test(title) ? title : format(new Date(), 'yyyy-MM-dd')
}

/** Take the meeting back and close its page, once what was typed there is saved: a save after it finds no line. */
async function undoMeeting(created: WithOps<MeetingResult>, pages: string[]): Promise<void> {
  await flushActiveDraft()
  await writesSettled()
  if (await takeBack(pages, created.op_refs)) {
    useTabsStore.getState().removePages([created.page_id])
  }
}

async function fileInput(file: File | null): Promise<MeetingFileInput | null> {
  if (file === null) return null
  return { filename: file.name, bytes: await blobToBase64(file) }
}

/** The new page's title and its first empty line, or else its first; null when it cannot be read, the meeting being made all the same. */
async function openedMeeting(
  { page_id }: MeetingResult,
  spaceId: string,
): Promise<{ title: string; freeLine: string } | null> {
  try {
    const [page, { blocks }] = await Promise.all([
      commands.getBlock(page_id).then(unwrap),
      commands.loadPageSubtree(page_id, requireActiveScope(spaceId)).then(unwrap),
    ])
    const lines = buildFlatTree(blocks, page_id)
    const line = lines.find((block) => !block.content?.trim()) ?? lines[0]
    return { title: page.content as string, freeLine: line?.id ?? page_id }
  } catch (err) {
    logger.warn('MeetingDialog', 'could not read the new meeting', { page_id }, err)
    return null
  }
}

/** The page that `err` refused a meeting `title` for, if it did and it can be found. */
async function meetingThere(
  err: unknown,
  title: string,
  spaceId: string,
): Promise<{ id: string; title: string } | null> {
  if (validationCode(err) !== ValidationCode.DuplicatePageTitle) return null
  try {
    const held = unwrap(await commands.resolvePageTitle(title, requireActiveScope(spaceId)))
    return held.page_id === null ? null : { id: held.page_id, title: held.title }
  } catch (reason) {
    logger.warn('MeetingDialog', 'could not find the meeting that is there', undefined, reason)
    return null
  }
}

export interface MeetingDialogProps {
  open: boolean
  /** The block the meeting is linked from; without one, its day's journal. */
  linkBlockId?: string
  onClose: () => void
  /** Called once the meeting exists, and again after its Undo, so the link's page reloads. */
  onCreated: (created: MeetingResult) => void | Promise<void>
  /** Opens the meeting's page, `blockId` taking the caret; without it the user stays. */
  onOpenPage?: (pageId: string, title: string, blockId: string) => void
}

export function MeetingDialog({
  open,
  linkBlockId,
  onClose,
  onCreated,
  onOpenPage,
}: MeetingDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const { Root, Content, Header, Title, Description, Footer, isMobile } = useDialogOrSheet('dialog')
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const id = useId()
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(() => format(new Date(), 'yyyy-MM-dd'))
  // The block's day lands a round trip after mount; a date picked by then wins.
  const dateTouched = useRef(false)
  const [templates, setTemplates] = useState<BlockRow[]>([])
  const [templateId, setTemplateId] = useState(NO_TEMPLATE)
  const [audio, setAudio] = useState<File | null>(null)
  const [transcript, setTranscript] = useState<File | null>(null)
  const [summaryMode, setSummaryMode] = useState<SummaryMode>('text')
  const [summaryText, setSummaryText] = useState('')
  const [summaryFile, setSummaryFile] = useState<File | null>(null)
  const [hasRecording, setHasRecording] = useState(false)
  // The page of this title and day the space has already.
  const [taken, setTaken] = useState<{ id: string; title: string } | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let live = true
    defaultMeetingDate(linkBlockId).then(
      (day) => {
        if (live && !dateTouched.current) setDate(day)
      },
      (err: unknown) =>
        logger.warn('MeetingDialog', 'could not read the block’s day', undefined, err),
    )
    loadTemplatePages(spaceId).then(
      (pages) => {
        if (!live) return
        setTemplates(pages)
        // The last template made from here, unless it is no longer a template.
        const last = spaceId === null ? '' : readPreference(PREFERENCES.meetingTemplate, spaceId)
        if (pages.some((page) => page.id === last)) setTemplateId(last)
      },
      (err: unknown) =>
        logger.warn('MeetingDialog', 'could not list the templates', undefined, err),
    )
    return () => {
      live = false
    }
  }, [linkBlockId, spaceId])

  const create = async () => {
    if (spaceId === null) return
    const attachedSummary = summaryMode === 'file' ? summaryFile : null
    // Not read: as one call it can be more than Android's heap holds, which closes the app.
    for (const file of [audio, transcript, attachedSummary]) {
      if (file !== null && file.size > MAX_ATTACHMENT_BYTES) {
        notify.error(t('blockTree.attachmentTooLarge', { size: formatBytes(file.size) }))
        return
      }
    }
    setSaving(true)
    const name = title.trim() || t('meeting.defaultTitle')
    try {
      const input: AddMeetingInput = {
        space_id: spaceId,
        title: name,
        date,
        template_id: templateId === NO_TEMPLATE ? null : templateId,
        link_block_id: linkBlockId ?? null,
        audio: await fileInput(audio),
        transcript: await fileInput(transcript),
        summary_text: summaryMode === 'text' && summaryText.trim() !== '' ? summaryText : null,
        summary_file: await fileInput(attachedSummary),
      }
      const created = unwrap(await commands.addMeeting(input))
      // Closed, the dialog gives the caret back to the block, which is to open with its link in it.
      await onCreated(created)
      const page = onOpenPage && (await openedMeeting(created, spaceId))
      writePreference(PREFERENCES.meetingTemplate, templateId, spaceId)
      const linkPage = await meetingLinkPage(created)
      const pages = linkPage === null ? [] : [linkPage]
      recordOffPage(pages, created.op_refs)
      offerUndo(
        t('meeting.created', { title: `${name} ${date}` }),
        created.op_refs,
        () => void undoMeeting(created, pages).then(() => onCreated(created)),
        { kind: 'success' },
      )
      if (page) onOpenPage(created.page_id, page.title, page.freeLine)
      onClose()
    } catch (err) {
      const holder = await meetingThere(err, `${name} ${date}`, spaceId)
      if (holder) setTaken(holder)
      else
        reportIpcErrorWithReason('MeetingDialog', 'meeting.createFailed', err, t, { linkBlockId })
      setSaving(false)
    }
  }

  const field = (name: string) => `${id}-${name}`
  // The fields scroll and the buttons stay: a sheet with the keyboard up is short.
  const Body = isMobile ? SheetBody : DialogBody

  return (
    <Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !saving) onClose()
      }}
    >
      <Content data-testid="meeting-dialog" className="sm:max-w-md">
        <Header>
          <Title>{t('meeting.title')}</Title>
          <Description>{t('meeting.description')}</Description>
        </Header>
        <form
          className="flex min-h-0 flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <Body>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor={field('title')}>{t('meeting.titleLabel')}</Label>
                <Input
                  id={field('title')}
                  value={title}
                  placeholder={t('meeting.defaultTitle')}
                  onChange={(e) => {
                    setTitle(e.target.value)
                    setTaken(null)
                  }}
                  aria-invalid={taken !== null || undefined}
                  aria-describedby={taken ? field('taken') : undefined}
                />
                {taken && (
                  <div className="flex flex-wrap items-center gap-x-2">
                    <FieldError id={field('taken')}>{t('meeting.titleTaken')}</FieldError>
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      onClick={() => {
                        onClose()
                        useTabsStore.getState().navigateToPage(taken.id, taken.title)
                      }}
                    >
                      {t('meeting.openTaken')}
                    </Button>
                  </div>
                )}
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={field('date')}>{t('meeting.dateLabel')}</Label>
                <DateField
                  id={field('date')}
                  className="h-9 text-sm"
                  value={date}
                  onPick={(day) => {
                    dateTouched.current = true
                    setDate(day)
                    setTaken(null)
                  }}
                  ariaLabel={t('meeting.dateLabel')}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={field('template')}>{t('meeting.templateLabel')}</Label>
                <Select value={templateId} onValueChange={setTemplateId}>
                  <SelectTrigger id={field('template')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_TEMPLATE}>{t('meeting.noTemplate')}</SelectItem>
                    {templates.map((page) => (
                      <SelectItem key={page.id} value={page.id}>
                        {page.content}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {hasRecording ? (
                <>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor={field('audio')}>{t('meeting.audioLabel')}</Label>
                    <FileField
                      id={field('audio')}
                      // oxlint-disable-next-line jsx-a11y/no-autofocus -- shown on demand, by the button it stands in for
                      autoFocus
                      label={t('meeting.audioLabel')}
                      choose={t('meeting.chooseAudio')}
                      accept="audio/*,.opus,.oga,.m4a"
                      file={audio}
                      onChange={setAudio}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor={field('transcript')}>{t('meeting.transcriptLabel')}</Label>
                    <FileField
                      id={field('transcript')}
                      label={t('meeting.transcriptLabel')}
                      choose={t('meeting.chooseTranscript')}
                      accept=".md,.markdown,.txt,text/markdown,text/plain"
                      file={transcript}
                      onChange={setTranscript}
                    />
                  </div>
                  <fieldset className="flex flex-col gap-1">
                    <legend className="text-sm font-medium">{t('meeting.summaryLabel')}</legend>
                    <ToggleGroup
                      type="single"
                      aria-label={t('meeting.summaryLabel')}
                      value={summaryMode}
                      onValueChange={(value) => {
                        if (value === 'text' || value === 'file') setSummaryMode(value)
                      }}
                    >
                      <ToggleGroupItem value="text">{t('meeting.summaryAsText')}</ToggleGroupItem>
                      <ToggleGroupItem value="file">{t('meeting.summaryAsFile')}</ToggleGroupItem>
                    </ToggleGroup>
                    {summaryMode === 'text' ? (
                      <Textarea
                        aria-label={t('meeting.summaryTextLabel')}
                        value={summaryText}
                        onChange={(e) => setSummaryText(e.target.value)}
                      />
                    ) : (
                      <FileField
                        label={t('meeting.summaryFileLabel')}
                        choose={t('meeting.chooseSummary')}
                        accept=".md,.markdown,.txt,text/markdown,text/plain"
                        file={summaryFile}
                        onChange={setSummaryFile}
                      />
                    )}
                  </fieldset>
                </>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  className="self-start"
                  onClick={() => setHasRecording(true)}
                >
                  <Plus />
                  {t('meeting.addRecording')}
                </Button>
              )}
            </div>
          </Body>
          <Footer>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {t('action.cancel')}
            </Button>
            <Button type="submit" loading={saving} disabled={spaceId === null}>
              {t('meeting.create')}
            </Button>
          </Footer>
        </form>
      </Content>
    </Root>
  )
}
