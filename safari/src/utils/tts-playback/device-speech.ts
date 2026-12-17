import type { TTSConfig } from "@/types/config/tts"
import type { TTSPlaybackStartResponse, TTSPlaybackStopRequest } from "@/types/tts-playback"
import { PLAYBACK_BLOCKED_MESSAGE } from "./web-audio-controller"

export function deviceVoiceName(voice: SpeechSynthesisVoice) {
  return `${voice.lang} · ${voice.name}`
}

export function resolveDeviceVoice(value: string, voices: SpeechSynthesisVoice[]) {
  // A voice saved on another device or by the Edge reader may not be installed here.
  const locale = value.includes(" · ")
    ? value.split(" · ")[0]
    : value.match(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?-(?:[A-Z]{2}|\d{3})/)?.[0]
  const language = locale?.split("-")[0]
  const voice =
    voices.find((item) => deviceVoiceName(item) === value) ??
    voices.find((item) => item.lang === locale) ??
    voices.find((item) => item.lang.split("-")[0] === language)
  return { voice, locale: voice?.lang ?? locale }
}

let active:
  | {
      requestId: string
      utterance: SpeechSynthesisUtterance
      resolve: (result: TTSPlaybackStartResponse) => void
    }
  | undefined

export function stopDeviceSpeech({ requestId, reason = "stopped" }: TTSPlaybackStopRequest) {
  if (!active || (requestId && requestId !== active.requestId)) return
  const run = active
  active = undefined
  // On Safari cancel() can emit an error, an end event, or neither.
  run.utterance.onend = run.utterance.onerror = null
  run.resolve({ ok: false, reason })
  speechSynthesis.cancel()
}

export function playDeviceSpeech(
  requestId: string,
  text: string,
  selectedVoice: string,
  config: TTSConfig,
) {
  stopDeviceSpeech({ reason: "interrupted" })
  if (!globalThis.speechSynthesis || !globalThis.SpeechSynthesisUtterance) {
    throw new Error(PLAYBACK_BLOCKED_MESSAGE)
  }
  const utterance = new SpeechSynthesisUtterance(text)
  const { voice, locale } = resolveDeviceVoice(selectedVoice, speechSynthesis.getVoices())
  if (locale) utterance.lang = locale
  if (voice) utterance.voice = voice
  utterance.rate = Math.max(0.1, 1 + config.rate / 100)
  utterance.pitch = 1 + config.pitch / 100
  utterance.volume = Math.min(1, 1 + config.volume / 100)
  return new Promise<TTSPlaybackStartResponse>((resolve, reject) => {
    active = { requestId, utterance, resolve }
    utterance.onend = () => {
      if (active?.utterance !== utterance) return
      active = undefined
      resolve({ ok: true })
    }
    utterance.onerror = (event) => {
      if (active?.utterance !== utterance) return
      active = undefined
      reject(new Error(event.error === "not-allowed" ? PLAYBACK_BLOCKED_MESSAGE : event.error))
    }
    try {
      speechSynthesis.speak(utterance)
    } catch (error) {
      active = undefined
      reject(error)
    }
  })
}
