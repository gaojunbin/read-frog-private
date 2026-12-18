import { createServer } from "node:http"
import { ORPCError } from "@orpc/server"
import { ORPC_PREFIX } from "@read-frog/definitions"
import { createRpc } from "./rpc.js"
import { settings } from "./settings.js"
import { createAuth, loginBodyLimit } from "./auth.js"
import { createGoogle } from "./google.js"
import { HttpError, requireValue } from "./errors.js"
import { openStore } from "./store.js"

const MiB = 1024 * 1024
const limits = new Map([
  ["config", 4 * MiB],
  ["history", 8 * MiB],
  ["chat", 32 * MiB],
  ["glossary", 12 * MiB],
])

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

async function readJson(req, maxBytes) {
  requireValue(req.headers["content-type"]?.split(";")[0].trim() === "application/json",
    415, "json_required")
  requireValue(Number(req.headers["content-length"] ?? 0) <= maxBytes, 413, "too_large")
  let size = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    requireValue(size <= maxBytes, 413, "too_large")
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    throw new HttpError(400, "invalid_json")
  }
  requireValue(isObject(body), 400, "invalid_json")
  return body
}

function revision(value) {
  requireValue(Number.isSafeInteger(value) && value >= 0, 400, "invalid_revision")
  return value
}

function validateDocuments(documents) {
  requireValue(isObject(documents) && Object.keys(documents).length, 400, "invalid_documents")
  for (const [name, payload] of Object.entries(documents)) {
    const limit = limits.get(name)
    requireValue(limit && typeof payload === "string" && payload.length >= 40, 400, "invalid_documents")
    requireValue(payload.length <= limit, 413, "too_large")
    requireValue(payload.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload),
      400, "invalid_documents")
  }
}

function bearer(req) {
  const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "")?.[1]
  requireValue(token, 401, "unauthorized")
  return token
}

export function createGateway({
  path, sessionDays = 30, allowRegistration = true, trustProxy = false, registrationEmails,
  config = settings({}), googleFetch,
}) {
  if (!Number.isInteger(sessionDays) || sessionDays < 1 || sessionDays > 365) {
    throw new Error("SESSION_DAYS must be an integer between 1 and 365")
  }
  const store = openStore(path, sessionDays, config.defaultPlan)
  const auth = createAuth(store, { allowRegistration, trustProxy, registrationEmails })
  const google = config.google && createGoogle(store, auth, config.google, googleFetch)
  const rpc = createRpc(store, config)

  async function route(req) {
    const url = new URL(req.url, "http://localhost")
    const action = req.method + " " + url.pathname
    switch (action) {
      case "GET /healthz":
        store.health()
        return { status: "ok", protocol: 2, version: 2 }
      case "POST /api/identity/sign-up/email":
      case "POST /api/identity/sign-in/email":
        return auth.signIn(req, await readJson(req, loginBodyLimit), url.pathname === "/api/identity/sign-up/email")
      case "POST /api/identity/change-password":
        return auth.changePassword(req, bearer(req), await readJson(req, 2 * loginBodyLimit))
      case "POST /api/identity/avatar": {
        const { avatar } = await readJson(req, 128 * 1024)
        const { id } = store.authenticate(bearer(req))
        requireValue(avatar === null || (typeof avatar === "string" && avatar.length >= 40 &&
          avatar.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(avatar)), 400, "invalid_avatar")
        return store.setAvatar(id, avatar)
      }
      case "GET /api/identity/google/status":
        return { enabled: !!google, origin: config.google?.origin }
      case "POST /api/identity/google/verify":
        requireValue(google, 404, "google_disabled")
        return google.verify(await readJson(req, 4096))
      case "POST /api/identity/google/login":
        requireValue(google, 404, "google_disabled")
        return google.login(req, await readJson(req, 4096))
      case "POST /api/identity/google/link":
        requireValue(google, 404, "google_disabled")
        return google.link(req, bearer(req), await readJson(req, MiB))
      case "GET /api/identity/get-session": {
        const account = store.authenticate(bearer(req))
        const { id, email, sessionId, expiresAt, createdAt, signedInAt, lastSeen } = account
        return {
          user: { id, email, name: email.split("@")[0], image: null, emailVerified: false,
            hasPassword: !!account.hasPassword, avatar: store.avatar(id),
            createdAt: new Date(createdAt), updatedAt: new Date(signedInAt),
            google: google ? { email: store.googleEmail(id) ?? null } : undefined,
            services: account.plan === "free" ? [] : Object.keys(config.services).filter(key => config.services[key]) },
          session: { id: sessionId, userId: id, expiresAt: new Date(expiresAt),
            createdAt: new Date(signedInAt), updatedAt: new Date(lastSeen) },
        }
      }
      case "GET /api/identity/signed-in-browsers/list":
        return store.devices(store.authenticate(bearer(req)).id)
      case "POST /api/identity/signed-in-browsers/sign-out": {
        const { id } = await readJson(req, 4096)
        requireValue(typeof id === "string", 400, "invalid_device")
        return store.revokeDevices(store.authenticate(bearer(req)), id)
      }
      case "POST /api/identity/revoke-other-sessions":
        return store.revokeDevices(store.authenticate(bearer(req)))
      case "POST /api/identity/sign-out":
        store.signOut(bearer(req))
        return { signedOut: true }
      case "GET /api/account/snapshot": {
        const { id, sessionId } = store.authenticate(bearer(req))
        const since = url.searchParams.get("since") ?? "0"
        requireValue(/^\d+$/.test(since), 400, "invalid_revision")
        const baseRevision = revision(Number(since))
        if (url.searchParams.get("device") === "iPad") store.identifyIPad(sessionId)
        return store.read(id, baseRevision)
      }
      case "PUT /api/account/snapshot": {
        const token = bearer(req)
        store.authenticate(token)
        const { baseRevision, documents } = await readJson(req, 57 * MiB)
        validateDocuments(documents)
        // A slow upload can outlive a session or a concurrent logout.
        const { id } = store.authenticate(token)
        return store.write(id, revision(baseRevision), documents)
      }
      default:
        throw new HttpError(404, "not_found")
    }
  }

  const server = createServer({ requestTimeout: 90_000, headersTimeout: 15_000 }, async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    const origin = req.headers.origin
    if (origin && /^(safari-web|chrome|moz)-extension:\/\/[a-zA-Z0-9-]+$/.test(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin)
      res.setHeader("Vary", "Origin")
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Orpc-Source, X-Read-Frog-Context")
      res.setHeader("Access-Control-Allow-Methods", "POST, GET, PUT, OPTIONS")
      if (req.method === "OPTIONS") {
        res.writeHead(204).end()
        return
      }
    }
    try {
      if (google && req.method === "GET" && req.url.startsWith("/api/identity/google/") &&
          google.navigate(req, res, auth.rateLimit)) return
      if (req.url.startsWith(ORPC_PREFIX + "/")) {
        const token = bearer(req)
        store.authenticate(token)
        const account = () => {
          try {
            return store.authenticate(token)
          } catch (error) {
            if (error.status === 401) throw new ORPCError("UNAUTHORIZED")
            throw error
          }
        }
        res.removeHeader("Content-Type")
        res.setHeader("X-Accel-Buffering", "no")
        const result = await rpc.handle(req, res, { prefix: ORPC_PREFIX, context: { account } })
        if (result.matched) return
        res.setHeader("Content-Type", "application/json; charset=utf-8")
        throw new HttpError(404, "not_found")
      }
      res.end(JSON.stringify(await route(req)))
    } catch (error) {
      if (res.headersSent) {
        res.destroy()
        return
      }
      const known = error instanceof HttpError
      if (!known) console.error("Request failed", error?.code ?? "internal_error")
      if (!req.complete) {
        res.setHeader("Connection", "close")
        req.resume()
      }
      if (error.status === 429) res.setHeader("Retry-After", "60")
      res.statusCode = known ? error.status : 500
      res.end(JSON.stringify({ error: known ? error.message : "internal_error" }))
    }
  })
  server.once("close", store.close)
  return server
}
