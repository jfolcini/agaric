/** MicrophoneLevel — how loud the microphone hears the room: an empty bar is a dead microphone. */

import type React from 'react'
import { useEffect, useRef } from 'react'

import { logger } from '@/lib/logger'

/** The loudness, in dB below full scale, of an empty and of a full bar. */
const QUIET_DB = -60
const LOUD_DB = -10

/** How much of the bar `samples` fill, from 0 to 1. */
export function levelOf(samples: Float32Array): number {
  const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length
  const db = 10 * Math.log10(power)
  return Math.min(1, Math.max(0, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)))
}

export function MicrophoneLevel({ stream }: { stream: MediaStream }): React.ReactElement {
  const trackRef = useRef<HTMLSpanElement>(null)
  const barRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let context: AudioContext | undefined
    let frame = 0
    const close = () => {
      cancelAnimationFrame(frame)
      context?.close().catch((err: unknown) => {
        logger.warn('MicrophoneLevel', 'closing the audio context failed', undefined, err)
      })
    }
    try {
      context = new AudioContext()
      const analyser = context.createAnalyser()
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      const draw = () => {
        analyser.getFloatTimeDomainData(samples)
        if (barRef.current) barRef.current.style.transform = `scaleX(${levelOf(samples)})`
        frame = requestAnimationFrame(draw)
      }
      draw()
    } catch (err) {
      // The recording does without.
      logger.warn('MicrophoneLevel', 'the level cannot be read', undefined, err)
      close()
      if (trackRef.current) trackRef.current.hidden = true
      return
    }
    return close
  }, [stream])
  return (
    <span
      ref={trackRef}
      aria-hidden="true"
      className="h-1.5 w-24 overflow-hidden rounded-full bg-muted"
      data-testid="microphone-level"
    >
      <span
        ref={barRef}
        className="block h-full origin-left rounded-full bg-primary"
        style={{ transform: 'scaleX(0)' }}
      />
    </span>
  )
}
