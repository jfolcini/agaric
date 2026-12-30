import { Download, Pause, Play } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { downloadAttachment } from '@/components/attachments/recording-section'
import { formatClock } from '@/components/attachments/transcript'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Slider } from '@/components/ui/slider'
import { useEnteredViewport } from '@/hooks/useEnteredViewport'
import { bytesToBlob } from '@/lib/attachment-utils'
import type { AttachmentRow } from '@/lib/bindings'
import { readAttachment } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'

/** A block's recording player, shared by the player and the transcript that seeks it. */
export interface RecordingPlayer {
  /** The mounted `<audio>`, or null until its bytes have loaded. */
  audio: HTMLAudioElement | null
  /** Seeks now if the player knows its length, or as soon as it does. */
  seek: (seconds: number) => void
  attach: (audio: HTMLAudioElement | null) => void
  heldSeek: React.RefObject<number | null>
}

export function useRecordingPlayer(): RecordingPlayer {
  // State, so the transcript subscribes once the player mounts; the ref keeps `seek` stable.
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const heldSeek = useRef<number | null>(null)
  const attach = useCallback((element: HTMLAudioElement | null) => {
    audioRef.current = element
    setAudio(element)
  }, [])
  const seek = useCallback((seconds: number) => {
    const element = audioRef.current
    if (element && Number.isFinite(element.duration)) element.currentTime = seconds
    else heldSeek.current = seconds
  }, [])
  return { audio, seek, attach, heldSeek }
}

/**
 * Chromium's `MediaRecorder` (Android, Windows) writes WebM with no Duration
 * element, so `duration` stays `Infinity` and the controls show no length
 * until the note has played to the end. A seek past the end makes the element
 * scan for the last frame and report the real duration; the playhead then goes
 * back to the start, or to a seek the transcript asked for meanwhile
 * (`heldSeek`). A seek plays nothing.
 */
function resolveUnknownDuration(
  audio: HTMLAudioElement,
  heldSeek: React.RefObject<number | null> | undefined,
): () => void {
  const controller = new AbortController()
  const { signal } = controller
  const startAt = (otherwise: number | null) => {
    const time = heldSeek?.current ?? otherwise
    if (heldSeek) heldSeek.current = null
    if (time !== null) audio.currentTime = time
  }
  const rewindOnceKnown = () => {
    if (!Number.isFinite(audio.duration)) return
    audio.removeEventListener('durationchange', rewindOnceKnown)
    startAt(0)
  }
  audio.addEventListener(
    'loadedmetadata',
    () => {
      if (Number.isFinite(audio.duration)) {
        startAt(null)
        return
      }
      audio.addEventListener('durationchange', rewindOnceKnown, { signal })
      audio.currentTime = Number.MAX_SAFE_INTEGER
    },
    { signal },
  )
  return () => controller.abort()
}

const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const

/**
 * Inline player for an `audio/*` attachment: play, a seek bar, the
 * time, a playback speed and a download, drawn with the app's own controls so
 * it looks the same in every webview and theme; the `<audio>` element plays
 * and has no controls of its own. One plays at a time: a second pauses the
 * first. The byte read waits for the player to near
 * the viewport, and the blob URL is revoked on unmount. When the bytes cannot
 * be read, or the webview cannot play them (a Mac M4A on Linux), it
 * shows `fallback` so the recording stays downloadable.
 */
export function AttachmentAudio({
  att,
  player,
  fallback,
}: {
  att: Pick<AttachmentRow, 'id' | 'filename' | 'mime_type'>
  /** Set when a transcript on the block seeks this player. */
  player?: RecordingPlayer | undefined
  fallback: React.ReactNode
}): React.ReactNode {
  const { t, i18n } = useTranslation()
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [inView, viewGateRef] = useEnteredViewport<HTMLDivElement>()
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(Number.NaN)
  const [rate, setRate] = useState<(typeof PLAYBACK_RATES)[number]>(1)

  useEffect(() => {
    if (!inView) return
    let cancelled = false
    let objectUrl: string | null = null
    readAttachment(att.id)
      .then((bytes) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(bytesToBlob(bytes, att.mime_type))
        setUrl(objectUrl)
      })
      .catch((err) => {
        if (cancelled) return
        logger.warn('AttachmentAudio', 'read audio bytes failed', { id: att.id }, err)
        setError(true)
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [att.id, att.mime_type, inView])

  const attach = player?.attach
  const heldSeek = player?.heldSeek
  // Stable, so React attaches it once per element and runs the cleanup on unmount.
  const bindPlayer = useCallback(
    (audio: HTMLAudioElement) => {
      const stopResolving = resolveUnknownDuration(audio, heldSeek)
      const listening = new AbortController()
      const on = (type: string, handle: () => void) =>
        audio.addEventListener(type, handle, { signal: listening.signal })
      on('play', () => {
        setPlaying(true)
        for (const other of document.querySelectorAll('audio')) if (other !== audio) other.pause()
      })
      on('pause', () => setPlaying(false))
      on('timeupdate', () => setTime(audio.currentTime))
      on('durationchange', () => setDuration(audio.duration))
      audioRef.current = audio
      attach?.(audio)
      return () => {
        stopResolving()
        listening.abort()
        audioRef.current = null
        attach?.(null)
      }
    },
    [attach, heldSeek],
  )

  if (error) return fallback

  const loaded = url !== null
  // Until the length is known (a WebM note scans for it, `resolveUnknownDuration`)
  // the playhead jumps to the end and back, so the bar and clock wait for it.
  const known = Number.isFinite(duration) && duration > 0
  const at = known ? Math.min(time, duration) : 0
  const clock = known ? `${formatClock(at)} / ${formatClock(duration)}` : null
  const rateLabel = `${rate.toLocaleString(i18n.language)}×`

  const togglePlay = () => {
    const audio = audioRef.current
    if (audio === null) return
    if (!audio.paused) {
      audio.pause()
      return
    }
    audio.play().catch((err: unknown) => {
      logger.warn('AttachmentAudio', 'play refused', { id: att.id }, err)
    })
  }
  const cycleRate = () => {
    const next = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(rate) + 1) % PLAYBACK_RATES.length] ?? 1
    setRate(next)
    if (audioRef.current) audioRef.current.playbackRate = next
  }

  return (
    <div
      ref={loaded ? undefined : viewGateRef}
      className="group flex w-full min-w-0 items-center gap-3 px-3 py-2"
      data-testid={loaded ? 'attachment-audio' : 'attachment-audio-loading'}
      aria-busy={loaded ? undefined : true}
    >
      {loaded && (
        // `auto`, not `metadata`: the bytes are already in memory, and under
        // `metadata` WebKitGTK reports an Ogg Opus note's duration from however much
        // it happened to read, often a fraction of it.
        // oxlint-disable-next-line jsx-a11y/media-has-caption -- the transcript is an attachment beside the player, not a caption track
        <audio
          ref={bindPlayer}
          preload="auto"
          src={url}
          aria-label={t('attachment.audioLabel', { filename: att.filename })}
          onError={(e) => {
            logger.warn(
              'AttachmentAudio',
              'player cannot play the audio',
              { id: att.id, mimeType: att.mime_type },
              e.currentTarget.error,
            )
            setError(true)
          }}
        />
      )}
      <IconButton
        variant="outline"
        tooltip={playing ? t('attachment.pause') : t('attachment.play')}
        ariaLabel={t(playing ? 'attachment.pauseFile' : 'attachment.playFile', {
          filename: att.filename,
        })}
        disabled={!loaded}
        onClick={(e) => {
          e.stopPropagation()
          togglePlay()
        }}
      >
        {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
      </IconButton>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-sm font-medium">{att.filename}</span>
          <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">
            {loaded ? clock : t('attachment.loadingAudio')}
          </span>
        </div>
        <Slider
          aria-label={t('attachment.seekBar', { filename: att.filename })}
          aria-valuetext={
            clock === null
              ? undefined
              : t('attachment.seekPosition', {
                  time: formatClock(at),
                  duration: formatClock(duration),
                })
          }
          value={[at]}
          max={known ? duration : 1}
          disabled={!known}
          onClick={(e) => e.stopPropagation()}
          onValueChange={([seconds]) => {
            const audio = audioRef.current
            if (audio === null || seconds === undefined) return
            audio.currentTime = seconds
            setTime(seconds)
          }}
        />
      </div>
      <Button
        variant="ghost"
        size="xs"
        className="shrink-0 tabular-nums text-muted-foreground"
        aria-label={t('attachment.playbackRate', { rate: rateLabel })}
        disabled={!loaded}
        onClick={(e) => {
          e.stopPropagation()
          cycleRate()
        }}
      >
        {rateLabel}
      </Button>
      <IconButton
        variant="ghost"
        size="icon-sm"
        className="hover-reveal"
        tooltip={t('attachment.downloadFile', { filename: att.filename })}
        ariaLabel={t('attachment.downloadFile', { filename: att.filename })}
        onClick={(e) => {
          e.stopPropagation()
          void downloadAttachment(att, 'AttachmentAudio')
        }}
      >
        <Download />
      </IconButton>
    </div>
  )
}
