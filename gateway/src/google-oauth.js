import { createHash, randomBytes } from "node:crypto"
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose"
import { normalizeEmail } from "./auth.js"
import { HttpError, requireValue } from "./errors.js"

const prefix = "/api/identity/google/"
const random = () => randomBytes(32).toString("base64url")
const validProof = value => typeof value === "string" && /^[\w-]{43}$/.test(value)
const lifetime = 5 * 60_000

// Each handoff is single-use. A restart only interrupts unfinished sign-ins.
function handoffs() {
  const entries = new Map()
  return {
    put(stage, data) {
      const now = Date.now()
      for (const [id, entry] of entries) {
        if (entry.until <= now) entries.delete(id)
      }
      requireValue(entries.size < 1024, 429, "rate_limited")
      const id = random()
      entries.set(id, { stage, data, until: now + lifetime })
      return id
    },
    take(stage, id) {
      const entry = entries.get(id)
      requireValue(entry?.stage === stage && entry.until > Date.now(), 400, "google_expired")
      entries.delete(id)
      return entry.data
    },
  }
}

export function createGoogleOAuth({ origin, clientId, clientSecret }, request = fetch) {
  const keys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"), {
    [customFetch]: request,
  })
  const redirectUri = origin + prefix + "callback"
  const secure = origin.startsWith("https:")
  const flows = handoffs()

  function cookie(state, value, seconds) {
    return (secure ? "__Host-" : "") + "rf-" + state + "=" + value +
      "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + seconds + (secure ? "; Secure" : "")
  }

  function authorize(params, res) {
    const challenge = params.get("challenge")
    const mode = params.get("mode")
    requireValue(validProof(challenge) && (mode === "login" || mode === "link"), 400, "invalid_request")
    const nonce = random()
    const browser = random()
    const state = flows.put("state", { challenge, mode, nonce, browser })
    const query = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: "code",
      scope: "openid email", prompt: "select_account", nonce, state,
      code_challenge: challenge, code_challenge_method: "S256",
    })
    res.setHeader("Set-Cookie", cookie(state, browser, lifetime / 1000))
    return "https://accounts.google.com/o/oauth2/v2/auth?" + query
  }

  function callback(params, req, res) {
    const state = params.get("state")
    const { browser, challenge, mode, nonce } = flows.take("state", state)
    const expected = cookie(state, browser, 0).split(";")[0]
    requireValue(req.headers.cookie?.split(/;\s*/).includes(expected), 400, "google_expired")
    res.setHeader("Set-Cookie", cookie(state, "", 0))
    if (params.has("error")) return params.get("error") === "access_denied" ? "cancelled" : "failed"
    const code = params.get("code")
    requireValue(code && code.length <= 4096, 400, "invalid_request")
    return flows.put("ticket", { challenge, mode, nonce, code })
  }

  function navigate(req, res, rateLimit) {
    const { pathname, searchParams } = new URL(req.url, origin)
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
    if (pathname === prefix + "complete") {
      res.setHeader("Content-Type", "text/plain; charset=utf-8")
      res.end("请返回 ReadFrog 的「账号与用量」继续。\nReturn to ReadFrog’s account page to continue.")
      return true
    }
    if (pathname !== prefix + "authorize" && pathname !== prefix + "callback") return false
    const complete = origin + prefix + "complete#"
    let location
    try {
      if (pathname === prefix + "authorize") {
        rateLimit(req)
        location = authorize(searchParams, res)
      } else {
        location = complete + callback(searchParams, req, res)
      }
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      location = complete + (error.status === 429 ? "limited" : "failed")
    }
    res.writeHead(303, { Location: location }).end()
    return true
  }

  async function exchange(code, verifier, nonce) {
    try {
      const response = await request("https://oauth2.googleapis.com/token", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(12_000),
        body: new URLSearchParams({
          code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectUri,
          client_id: clientId, client_secret: clientSecret,
        }),
      })
      if (!response.ok) throw new Error()
      const { id_token: token } = await response.json()
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ["RS256"], issuer: ["accounts.google.com", "https://accounts.google.com"],
        audience: clientId, requiredClaims: ["sub", "exp", "iat"], maxTokenAge: "5m", clockTolerance: 5,
      })
      requireValue(payload.nonce === nonce && payload.email_verified === true &&
        typeof payload.sub === "string" && payload.sub.length > 0 && payload.sub.length <= 255 &&
        (payload.azp === undefined || payload.azp === clientId) &&
        (!Array.isArray(payload.aud) || payload.aud.length === 1 || payload.azp === clientId),
      400, "google_failed")
      return { subject: payload.sub, email: normalizeEmail(payload.email) }
    } catch {
      // Provider errors and token validation errors can include sensitive data.
      throw new HttpError(400, "google_failed")
    }
  }

  async function verify({ ticket, verifier }) {
    const { challenge, mode, nonce, code } = flows.take("ticket", ticket)
    requireValue(validProof(verifier) && createHash("sha256").update(verifier).digest("base64url") === challenge,
      400, "google_failed")
    const identity = await exchange(code, verifier, nonce)
    return { identity, mode, grant: flows.put(mode, identity) }
  }

  return { navigate, verify, consume: (mode, grant) => flows.take(mode, grant) }
}
