import { createServer } from "node:http"
import { createAuth } from "./auth.js"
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
  path, sessionDays = 30, allowRegistration = true, trustProxy = false,
}) {
  if (!Number.isInteger(sessionDays) || sessionDays < 1 || sessionDays > 365) {
    throw new Error("SESSION_DAYS must be an integer between 1 and 365")
  }
  const store = openStore(path, sessionDays)
  const signIn = createAuth(store, { allowRegistration, trustProxy })

  async function route(req) {
    const url = new URL(req.url, "http://localhost")
    const action = req.method + " " + url.pathname
    switch (action) {
      case "GET /healthz":
        store.health()
        return { status: "ok", protocol: 1 }
      case "POST /v1/register":
      case "POST /v1/login":
        return signIn(req, await readJson(req, 4096), url.pathname === "/v1/register")
      case "GET /v1/session":
        return store.authenticate(bearer(req))
      case "DELETE /v1/session":
        store.signOut(bearer(req))
        return { signedOut: true }
      case "GET /v1/sync": {
        const { id } = store.authenticate(bearer(req))
        const since = url.searchParams.get("since") ?? "0"
        requireValue(/^\d+$/.test(since), 400, "invalid_revision")
        return store.read(id, revision(Number(since)))
      }
      case "PUT /v1/sync": {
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
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type")
      res.setHeader("Access-Control-Allow-Methods", "POST, GET, DELETE, PUT, OPTIONS")
      if (req.method === "OPTIONS") {
        res.writeHead(204).end()
        return
      }
    }
    try {
      res.end(JSON.stringify(await route(req)))
    } catch (error) {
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
