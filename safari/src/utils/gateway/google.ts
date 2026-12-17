import { z } from "zod"
import { browser } from "#imports"
import { bytesToBase64 } from "@/utils/base64"
import { gatewayOrigin, request } from "./client"
import { GatewayError } from "./types"

const path = "/api/identity/google/"
const proof = /^[\w-]{43}$/
const grant = z.object({
  grant: z.string().regex(proof),
  email: z.string().min(1).max(254),
})
const loginGrant = grant.extend({ accountId: z.uuid().nullable() })

function base64url(bytes: Uint8Array) {
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

// Safari has no identity.launchWebAuthFlow. Only accept a return in the tab
// we opened, and require the verifier kept by this options page for redemption.
function waitForReturn(id: number, origin: string, signal: AbortSignal) {
  const prefix = origin + path + "complete#"
  return new Promise<string | null>((resolve, reject) => {
    let finished = false
    const timer = setTimeout(() => finish("failed"), 300_000)
    function finish(result: string | null) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      browser.tabs.onUpdated.removeListener(onUpdate)
      browser.tabs.onRemoved.removeListener(onRemoved)
      document.removeEventListener("visibilitychange", checkTab)
      window.removeEventListener("pageshow", checkTab)
      signal.removeEventListener("abort", cancel)
      if (!result || result === "cancelled") resolve(null)
      else if (proof.test(result)) resolve(result)
      else reject(new GatewayError(result === "limited" ? "limited" : "googleFailed"))
    }
    function cancel() {
      finish(null)
    }
    function onRemoved(tabId: number) {
      if (tabId === id) cancel()
    }
    function receive(url?: string) {
      if (finished || !url?.startsWith(prefix)) return
      finish(url.slice(prefix.length))
      void browser.tabs.remove(id).catch(() => {})
    }
    function onUpdate(tabId: number, changes: { url?: string }, tab: { url?: string }) {
      if (tabId === id) receive(changes.url ?? tab.url)
    }
    function checkTab() {
      // iOS may suspend the settings tab while Google is in the foreground.
      void browser.tabs.get(id).then((tab) => receive(tab.url), cancel)
    }
    browser.tabs.onUpdated.addListener(onUpdate)
    browser.tabs.onRemoved.addListener(onRemoved)
    document.addEventListener("visibilitychange", checkTab)
    window.addEventListener("pageshow", checkTab)
    signal.addEventListener("abort", cancel, { once: true })
    if (signal.aborted) cancel()
    else checkTab()
  })
}

export async function authorizeGoogle(input: string, mode: "login" | "link", signal: AbortSignal) {
  const origin = gatewayOrigin(input)
  const status = z
    .object({ enabled: z.boolean(), origin: z.string().optional() })
    .parse(await request(origin, "identity/google/status", "GET", { signal }))
  if (!status.enabled) throw new GatewayError("googleDisabled")
  if (status.origin !== origin) throw new GatewayError("address")
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  const params = new URLSearchParams({ mode, challenge: base64url(new Uint8Array(digest)) })
  if (signal.aborted) return null
  const tab = await browser.tabs.create({ url: origin + path + "authorize?" + params.toString() })
  if (tab.id === undefined) throw new GatewayError("googleFailed")
  const ticket = await waitForReturn(tab.id, origin, signal)
  if (!ticket || signal.aborted) return null
  const result = await request(origin, "identity/google/verify", "POST", {
    data: { verifier, ticket },
    signal,
  })
  if (signal.aborted) return null
  if (mode === "link") return { type: "linkGoogle" as const, origin, ...grant.parse(result) }
  return { type: "google" as const, origin, ...loginGrant.parse(result) }
}
