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

async function request(
  origin: string,
  path: string,
  method: string,
  token?: string,
  data?: unknown,
): Promise<unknown> {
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
      signal: AbortSignal.timeout(25_000),
    })
  } catch {
    throw new GatewayError("offline")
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
  const { origin, type, password } = action
  const email = action.email.trim().toLowerCase()
  const result = loginResponse.parse(
    await request(
      origin,
      type === "register" ? "identity/sign-up/email" : "identity/sign-in/email",
      "POST",
      undefined,
      { email, password },
    ),
  )
  if (result.email !== email) throw new GatewayError("failed")
  return result
}

export function revoke(origin: string, token: string) {
  return request(origin, "identity/sign-out", "POST", token)
}

export async function download(origin: string, token: string, since: number) {
  const data = snapshot.parse(
    await request(origin, `account/snapshot?since=${since}`, "GET", token),
  )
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
  const response = await request(origin, "account/snapshot", "PUT", token, {
    baseRevision,
    documents,
  })
  z.object({ revision: z.literal(baseRevision + 1) }).parse(response)
}
