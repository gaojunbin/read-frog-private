import type {
  TTSPlaybackStartRequest,
  TTSPlaybackStartResponse,
  TTSPlaybackStopRequest,
} from "@/types/tts-playback"

export const PLAYBACK_BLOCKED_MESSAGE = "[PLAYBACK_BLOCKED] The browser blocked audio playback"
export const PLAYBACK_STALLED_MESSAGE = "[PLAYBACK_STALLED] Audio output stopped responding"

const START_TIMEOUT_MS = 15_000
const CLOCK_CHECK_MS = 5_000

interface PlaybackRun {
  requestId: string
  resolve: (response: TTSPlaybackStartResponse) => void
  reject: (error: unknown) => void
  timer?: ReturnType<typeof setTimeout>
  // Set once its audio has started.
  source?: AudioBufferSourceNode
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return buffer
}

/**
 * Plays synthesized speech in the document that asked for it, through Web Audio.
 *
 * For Safari, which has no offscreen document and whose extension background
 * cannot play audio. Safari starts an AudioContext only within a few seconds
 * of the user's click (navigator.userActivation.isActive). Once started, it
 * resumes without a click, so the later chunks of a long text play too.
 * A running context keeps the Mac from sleeping even when it is silent, so the
 * context runs only while a chunk plays.
 * Decoded audio has no URL, so a page's CSP cannot block it the way it blocks
 * a blob: <audio>.
 *
 * One chunk plays at a time: a new play() stops the one before.
 */
export class WebAudioPlaybackController {
  private context: AudioContext | null = null
  // The resume() a click started. Safari never settles one it refused.
  private unlocking: Promise<void> | undefined
  // Whether that resume() has settled, so the context resumes without a click.
  private unlocked = false
  private run: PlaybackRun | null = null

  /**
   * Starts the context the first time the user clicks, which is when Safari
   * allows it (navigator.userActivation.isActive). Call it from the click
   * handler, before anything is awaited.
   */
  prepare(): AudioContext {
    const context = (this.context ??= new AudioContext())
    if (!this.unlocked && navigator.userActivation.isActive) {
      this.unlocking = context.resume().then(
        () => {
          if (context !== this.context) return
          this.unlocked = true
          this.suspendIfIdle()
        },
        () => {},
      )
    }
    return context
  }

  play(request: TTSPlaybackStartRequest): Promise<TTSPlaybackStartResponse> {
    this.stop({ reason: "interrupted" })
    const context = this.prepare()
    return new Promise<TTSPlaybackStartResponse>((resolve, reject) => {
      const run: PlaybackRun = { requestId: request.requestId, resolve, reject }
      this.run = run
      this.watchPlayback(run, context)
      void this.start(run, context, request.audioBase64)
    })
  }

  stop({ requestId, reason = "stopped" }: TTSPlaybackStopRequest = {}): void {
    const run = this.run
    if (!run || (requestId && requestId !== run.requestId)) {
      return
    }
    this.release(run)
    run.source?.stop()
    run.resolve({ ok: false, reason })
    this.suspendIfIdle()
  }

  private release(run: PlaybackRun) {
    clearTimeout(run.timer)
    this.run = null
    if (run.source) {
      run.source.onended = null
      run.source.disconnect()
    }
  }

  // Without an output device Safari can report "running" while the audio clock
  // stays frozen. Check progress instead of imposing a length limit on speech.
  private watchPlayback(run: PlaybackRun, context: AudioContext, endTime?: number) {
    clearTimeout(run.timer)
    const previous = context.currentTime
    run.timer = setTimeout(
      () => {
        if (this.run !== run) return
        const now = context.currentTime
        if (endTime !== undefined && now > previous && now <= endTime + 1) {
          this.watchPlayback(run, context, endTime)
          return
        }
        this.release(run)
        this.context = null
        this.unlocking = undefined
        this.unlocked = false
        run.reject(new Error(PLAYBACK_STALLED_MESSAGE))
        void context.close().catch(() => {})
      },
      endTime === undefined ? START_TIMEOUT_MS : CLOCK_CHECK_MS,
    )
  }

  private async start(run: PlaybackRun, context: AudioContext, audioBase64: string) {
    try {
      const buffer = await context.decodeAudioData(base64ToArrayBuffer(audioBase64))
      if (this.run !== run) return
      await this.unlocking
      // Stopped or replaced meanwhile: stop() has answered for it, and
      // resuming for it would leave the context running.
      if (this.run !== run) {
        return
      }
      if (!this.unlocked) throw new Error(PLAYBACK_BLOCKED_MESSAGE)
      // Safari runs suspend() and resume() in the order they are called, so a
      // stop() from here on still leaves the context suspended.
      await context.resume()
      if (this.run !== run) {
        return
      }

      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      source.onended = () => {
        if (this.run !== run) return
        this.release(run)
        run.resolve({ ok: true })
        this.suspendIfIdle()
      }
      run.source = source
      source.start()
      this.watchPlayback(run, context, context.currentTime + buffer.duration)
    } catch (error) {
      if (this.run !== run) return
      this.release(run)
      run.reject(error)
      this.suspendIfIdle()
    }
  }

  private suspendIfIdle() {
    if (this.unlocked && !this.run) {
      void this.context?.suspend().catch(() => {})
    }
  }
}
