import type { GatewayDevice } from "./types"
import { AUTH_BASE_PATH, ORPC_PREFIX } from "@read-frog/definitions"
import { PRIVATE_API } from "@/env/private"
import { db } from "@/utils/db/dexie/db"
import { sessionWithAvatar } from "./avatar"
import { gatewayOrigin } from "./client"

const identityRoutes = new Set([
  "GET /get-session",
  "GET /signed-in-browsers/list",
  "POST /signed-in-browsers/sign-out",
  "POST /revoke-other-sessions",
])

export function privateRoute(request: Request) {
  const url = new URL(request.url)
  if (url.origin !== PRIVATE_API) throw new TypeError("Unexpected account origin")
  return url.pathname
}

async function currentDevice(): Promise<GatewayDevice | undefined> {
  const device = await db.gatewayDevice.get("device")
  return device?.session && device.session.expiresAt > Date.now() ? device : undefined
}

export async function currentAccount() {
  const device = await currentDevice()
  return device ? device.origin + "/" + device.accountId : null
}

export async function gatewayFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init)
  const path = privateRoute(request)
  const rpc = path.startsWith(ORPC_PREFIX + "/")
  const identity =
    path.startsWith(AUTH_BASE_PATH + "/") &&
    identityRoutes.has(request.method + " " + path.slice(AUTH_BASE_PATH.length))
  if (!rpc && !identity) throw new TypeError("Unknown account request")
  const device = await currentDevice()
  const readSession = path === AUTH_BASE_PATH + "/get-session"
  const signedOut = () =>
    readSession ? Response.json(null) : Response.json({ error: "unauthorized" }, { status: 401 })
  if (!device?.session) return signedOut()
  const headers = new Headers()
  headers.set("Authorization", "Bearer " + device.session.token)
  for (const name of ["accept", "content-type", "last-event-id", "x-orpc-source"]) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  const url = new URL(request.url)
  const target = gatewayOrigin(device.origin) + path + url.search
  let response = await fetch(target, {
    method: request.method,
    headers,
    body: request.body ? await request.arrayBuffer() : undefined,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(rpc ? 185000 : 12000)]),
  })
  if (readSession && response.ok) response = await sessionWithAvatar(device, response)
  if (response.status === 401 || (await currentDevice())?.session?.token !== device.session.token) {
    await response.body?.cancel()
    return signedOut()
  }
  return response
}
