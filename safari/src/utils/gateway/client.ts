import type { DocumentName, GatewayAction } from "./types"
import { z } from "zod"
import { DOCUMENT_NAMES, GatewayError, RevisionChanged } from "./types"

export function gatewayOrigin(input: string): string {
  const address = input.trim()
  let url: URL
  try {
    url = new URL(address.includes("://") ? address : `https://${address}`)
  } catch {
    throw new GatewayError("address")
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    /(^|\.)readfrog\.app\.?$/i.test(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new GatewayError("address")
  }
  return url.origin
}

const loginResponse = z.object({
  id: z.uuid(),
  email: z.string().min(1).max(254),
  token: z.string().regex(/^[\w-]{43}$/),
  expiresAt: z.number().int().positive(),
  syncKey: z.string().optional(),
  passwordKey: z.string().optional(),
})

const snapshot = z.object({
  revision: z.number().int().nonnegative(),
  documents: z.partialRecord(
    z.enum(DOCUMENT_NAMES),
    z.object({
      revision: z.number().int().positive(),
      payload: z.string().min(40),
    }),
  ),
})

export async function request(
  origin: string,
  path: string,
  method: string,
  { token, data, signal }: { token?: string; data?: unknown; signal?: AbortSignal } = {},
): Promise<unknown> {
  const timeout = AbortSignal.timeout(25_000)
  let response
  try {
    response = await fetch(`${gatewayOrigin(origin)}/api/${path}`, {
      method,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(data !== undefined && { "Content-Type": "application/json" }),
      },
      body: data ? JSON.stringify(data) : undefined,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    throw new GatewayError("offline")
  }
  if (!response.ok && path.startsWith("identity/google/")) {
    const body = await response.json().catch(() => null)
    switch (body?.error) {
      case "invalid_credentials":
        throw new GatewayError("googlePassword")
      case "email_in_use":
      case "google_existing":
        throw new GatewayError("googleExisting")
      case "google_conflict":
        throw new GatewayError("googleConflict")
      case "google_key":
        throw new GatewayError("googleKey")
      case "registration_closed":
        throw new GatewayError("closed")
      default:
        break
    }
    if (response.status === 404) throw new GatewayError("googleDisabled")
    if (response.status === 400) throw new GatewayError("googleFailed")
  }
  if (response.status === 401 && path === "identity/change-password") {
    const body = await response.json().catch(() => null)
    if (body?.error === "invalid_credentials") throw new GatewayError("currentPassword")
  }
  if (response.status === 401) throw new GatewayError(token ? "expired" : "credentials")
  const registration = path === "identity/sign-up/email"
  if (response.status === 403 && registration) throw new GatewayError("closed")
  if (response.status === 409) {
    if (registration) throw new GatewayError("registered")
    if (method === "PUT") throw new RevisionChanged()
    throw new GatewayError("unreadable")
  }
  if (response.status === 413) throw new GatewayError("large")
  if (response.status === 429) throw new GatewayError("limited")
  if (!response.ok) throw new GatewayError(response.status >= 500 ? "offline" : "failed")
  return response.json()
}

export async function authenticate(action: Extract<GatewayAction, { email: string }>) {
  const email = action.email.trim().toLowerCase()
  const paths = {
    google: "identity/google/login",
    register: "identity/sign-up/email",
    login: "identity/sign-in/email",
  }
  const body =
    action.type === "google"
      ? { grant: action.grant, accountId: action.accountId }
      : { email, password: action.password, passwordKeyVersion: 1 }
  const result = loginResponse.parse(
    await request(action.origin, paths[action.type], "POST", { data: body }),
  )
  if (
    result.email !== email ||
    (action.type === "google" && action.accountId && action.accountId !== result.id)
  ) {
    await revoke(action.origin, result.token).catch(() => {})
    throw new GatewayError("failed")
  }
  return result
}

export async function linkGoogle(
  action: Extract<GatewayAction, { type: "linkGoogle" }>,
  token: string,
) {
  await request(action.origin, "identity/google/link", "POST", {
    token,
    data: { grant: action.grant, password: action.password },
  })
}

export async function changePassword(
  action: Extract<GatewayAction, { type: "changePassword" }>,
  token: string,
) {
  const result = await request(action.origin, "identity/change-password", "POST", {
    token,
    data: { password: action.password, newPassword: action.newPassword },
  })
  z.object({ success: z.literal(true) }).parse(result)
}

export function revoke(origin: string, token: string) {
  return request(origin, "identity/sign-out", "POST", { token })
}

export async function download(origin: string, token: string, since: number) {
  // Desktop-mode iPad Safari sends the Mac user agent. Sync also reaches sessions
  // created before the extension could report the device.
  const ipad =
    navigator.platform === "iPad" ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  const path = `account/snapshot?since=${since}${ipad ? "&device=iPad" : ""}`
  const data = snapshot.parse(await request(origin, path, "GET", { token }))
  const changes = Object.values(data.documents)
  if (
    data.revision < since ||
    (data.revision > since && !changes.some((doc) => doc.revision === data.revision)) ||
    changes.some((doc) => doc.revision <= since || doc.revision > data.revision)
  )
    throw new GatewayError("unreadable")
  return data
}

export async function upload(
  origin: string,
  token: string,
  baseRevision: number,
  documents: Partial<Record<DocumentName, string>>,
) {
  const response = await request(origin, "account/snapshot", "PUT", {
    token,
    data: { baseRevision, documents },
  })
  z.object({ revision: z.literal(baseRevision + 1) }).parse(response)
}
