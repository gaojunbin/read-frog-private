// @vitest-environment jsdom
import type { Browser } from "#imports"
import { createHash, randomBytes, webcrypto } from "node:crypto"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { fakeBrowser } from "wxt/testing/fake-browser"
import { browser } from "#imports"
import { authenticate, linkGoogle } from "../client"
import { authorizeGoogle } from "../google"

const origin = "https://frog.example.com"
const prefix = origin + "/api/identity/google/"
const grant = randomBytes(32).toString("base64url")
const email = "reader@example.com"
const id = crypto.randomUUID()
const tab = { id: 42, url: "https://accounts.google.com/" } as Browser.tabs.Tab
const ticket = randomBytes(32).toString("base64url")
const complete = prefix + "complete#" + ticket
const request = vi.fn<typeof fetch>()

beforeEach(() => {
  fakeBrowser.reset()
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("fetch", request)
  request.mockReset()
  vi.spyOn(browser.tabs, "create").mockImplementation(async () => tab)
  vi.spyOn(browser.tabs, "get").mockImplementation(async () => tab)
  vi.spyOn(browser.tabs, "remove").mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function begin(mode: "login" | "link", signal = new AbortController().signal) {
  request.mockResolvedValueOnce(Response.json({ enabled: true, origin }))
  return authorizeGoogle(origin, mode, signal)
}

it("checks the tab and gateway and keeps the verifier off the authorization URL", async () => {
  const result = begin("login")
  await vi.waitFor(() => expect(browser.tabs.get).toHaveBeenCalledWith(42))
  const url = new URL(vi.mocked(browser.tabs.create).mock.calls[0]![0].url as string)
  expect(url.origin + url.pathname).toBe(prefix + "authorize")
  expect([...url.searchParams.keys()]).toEqual(["mode", "challenge"])
  expect(url.searchParams.get("mode")).toBe("login")
  await fakeBrowser.tabs.onUpdated.trigger(43, { url: complete }, tab)
  await fakeBrowser.tabs.onUpdated.trigger(
    42,
    { url: complete.replace(origin, origin + ".invalid") },
    tab,
  )
  expect(request).toHaveBeenCalledTimes(1)
  expect(browser.tabs.remove).not.toHaveBeenCalled()
  request.mockResolvedValueOnce(Response.json({ grant, email, accountId: id }))
  await fakeBrowser.tabs.onUpdated.trigger(42, { url: complete }, tab)
  expect(await result).toEqual({ type: "google", grant, email, origin, accountId: id })
  const [endpoint, init] = request.mock.calls[1]!
  expect(endpoint).toBe(prefix + "verify")
  expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" })
  const body = JSON.parse(init?.body as string)
  expect(body.ticket).toBe(ticket)
  expect(createHash("sha256").update(body.verifier).digest("base64url")).toBe(
    url.searchParams.get("challenge"),
  )
  expect(browser.tabs.remove).toHaveBeenCalledWith(42)
})

it("handles a completed navigation when only the tab carries the updated URL", async () => {
  const result = begin("link")
  await vi.waitFor(() => expect(browser.tabs.get).toHaveBeenCalledWith(42))
  request.mockResolvedValueOnce(Response.json({ grant, email }))
  await fakeBrowser.tabs.onUpdated.trigger(42, { status: "complete" }, { ...tab, url: complete })
  expect(await result).toEqual({ type: "linkGoogle", origin, grant, email })
})

it("recovers a link from a completed tab when iOS resumes settings", async () => {
  const result = begin("link")
  await vi.waitFor(() => expect(browser.tabs.get).toHaveBeenCalledWith(42))
  vi.mocked(browser.tabs.get).mockImplementation(async () => ({ ...tab, url: complete }))
  request.mockResolvedValueOnce(Response.json({ grant, email }))
  window.dispatchEvent(new Event("pageshow"))
  expect(await result).toEqual({ type: "linkGoogle", origin, grant, email })
  expect(request).toHaveBeenCalledTimes(2)
})

it.each(["remove", "cancel", "abort"])("cleans up after %s without signing in", async (reason) => {
  const controller = new AbortController()
  const result = begin("login", controller.signal)
  await vi.waitFor(() => expect(browser.tabs.get).toHaveBeenCalledWith(42))
  if (reason === "abort") controller.abort()
  if (reason === "cancel")
    await fakeBrowser.tabs.onUpdated.trigger(42, { url: prefix + "complete#cancelled" }, tab)
  if (reason === "remove")
    await fakeBrowser.tabs.onRemoved.trigger(42, { windowId: 1, isWindowClosing: false })
  expect(await result).toBeNull()
  await fakeBrowser.tabs.onUpdated.trigger(42, { url: complete }, tab)
  expect(request).toHaveBeenCalledTimes(1)
})

it("stops before opening a tab when Google is off or belongs to a different gateway", async () => {
  const signal = new AbortController().signal
  request.mockResolvedValueOnce(Response.json({ enabled: false }))
  await expect(authorizeGoogle(origin, "login", signal)).rejects.toThrow("googleDisabled")
  request.mockResolvedValueOnce(
    Response.json({ enabled: true, origin: "https://other.example.com" }),
  )
  await expect(authorizeGoogle(origin, "login", signal)).rejects.toThrow("address")
  expect(browser.tabs.create).not.toHaveBeenCalled()
})

it("exchanges only a one-time grant for a session, and distinguishes a bad link password from expiry", async () => {
  const token = randomBytes(32).toString("base64url")
  const syncKey = randomBytes(32).toString("base64")
  request.mockResolvedValueOnce(
    Response.json({ id, email, token, syncKey, expiresAt: Date.now() + 1000 }),
  )
  const session = await authenticate({ type: "google", grant, email, origin, accountId: id })
  expect(session.id).toBe(id)
  expect(JSON.parse(request.mock.calls[0]![1]?.body as string)).toEqual({ grant, accountId: id })
  request.mockResolvedValueOnce(Response.json({ error: "invalid_credentials" }, { status: 401 }))
  const link = {
    type: "linkGoogle" as const,
    origin,
    accountId: id,
    grant,
    password: crypto.randomUUID(),
  }
  await expect(linkGoogle(link, token)).rejects.toThrow("googlePassword")
  request.mockResolvedValueOnce(Response.json({ error: "unauthorized" }, { status: 401 }))
  await expect(linkGoogle(link, token)).rejects.toThrow("expired")
})
