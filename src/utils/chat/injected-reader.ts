import type { ExtractedPage } from "./read-page"
import type { VideoRead } from "./read-transcript"
import { getRandomUUID } from "@/utils/crypto-polyfill"

type ChatReader = () => Promise<ExtractedPage | VideoRead>

declare global {
  interface Window {
    __READ_FROG_CHAT_READERS__?: Map<string, ChatReader>
  }
}

// WebKit awaits an injected function, but rejects a Promise returned by an
// injected file. Hand the function a one-use ID in this document's isolated
// world. If the tab or background goes away before the second call, expire it.
export function runChatReader(read: ChatReader) {
  if (import.meta.env.BROWSER !== "safari") return read()

  const id = getRandomUUID()
  const readers = (window.__READ_FROG_CHAT_READERS__ ??= new Map<string, ChatReader>())
  const expiry = setTimeout(() => readers.delete(id), 30_000)
  readers.set(id, () => {
    clearTimeout(expiry)
    readers.delete(id)
    return read()
  })
  return id
}
