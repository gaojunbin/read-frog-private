import { randomBytes, scrypt, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"
import { promisify } from "node:util"
import { requireValue } from "./errors.js"
import { rewrapKey } from "./sync-key.js"

const derive = promisify(scrypt)
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const fallbackSalt = randomBytes(16)
export const loginBodyLimit = 1024 * 1024

function charge(buckets, key, limit) {
  const now = Date.now()
  const current = buckets.get(key)
  if (current && current.until > now) {
    requireValue(++current.count <= limit, 429, "rate_limited")
    return
  }
  if (buckets.size >= 10_000) {
    for (const [name, entry] of buckets) {
      if (entry.until <= now) buckets.delete(name)
    }
    requireValue(buckets.size < 10_000, 429, "rate_limited")
  }
  buckets.set(key, { count: 1, until: now + 60_000 })
}

export function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : ""
  requireValue(email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email), 400, "invalid_email")
  return email
}

export function createAuth(store, { allowRegistration, trustProxy, registrationEmails }) {
  const buckets = new Map()
  let pending = 0

  function rateLimit(req) {
    const forwarded = req.headers["x-real-ip"]
    const address = trustProxy && typeof forwarded === "string" && isIP(forwarded)
      ? forwarded
      : req.socket.remoteAddress
    charge(buckets, "ip:" + address, 60)
  }

  function registrationPolicy(email) {
    requireValue(allowRegistration && (!registrationEmails?.size || registrationEmails.has(email)),
      403, "registration_closed")
    return { firstOnly: allowRegistration === "first" }
  }

  async function credentials(email, password, createVerifier = false) {
    requireValue(typeof password === "string" && password.length > 0, 400, "invalid_password")
    charge(buckets, "user:" + email, 12)
    requireValue(pending < 4, 429, "rate_limited")

    // Use the same cost for unknown accounts. Each replacement gets a fresh salt.
    const account = createVerifier ? undefined : store.lookup(email)
    const salt = createVerifier ? randomBytes(16) : account?.salt.length ? account.salt : fallbackSalt
    pending++
    try {
      const verifier = await derive(password, salt, 64, options)
      if (createVerifier) return { salt, verifier }
      requireValue(account?.verifier.length === verifier.length && timingSafeEqual(verifier, account.verifier),
        401, "invalid_credentials")
      return account
    } finally {
      pending--
    }
  }

  async function signIn(req, body, register) {
    rateLimit(req)
    const email = normalizeEmail(body.email)
    const policy = register ? registrationPolicy(email) : undefined
    const verified = await credentials(email, body.password, register)
    // Older clients would derive a different sync key after the first change.
    if (verified.passwordKey) requireValue(body.passwordKeyVersion === 1, 426, "upgrade_required")
    const session = store.signIn(email, verified.id, register ? { ...verified, ...policy } : undefined,
      req.headers["user-agent"]?.slice(0, 512), verified.salt)
    if (verified.passwordKey) session.passwordKey = Buffer.from(verified.passwordKey).toString("base64")
    return session
  }

  async function changePassword(req, token, { password, newPassword }) {
    rateLimit(req)
    const { email, id } = store.authenticate(token)
    requireValue(typeof newPassword === "string" && newPassword.length > 0, 400, "invalid_password")
    // This endpoint accepts two passwords. The next sign-in must still fit in one request.
    const login = JSON.stringify({ email, password: newPassword, passwordKeyVersion: 1 })
    requireValue(Buffer.byteLength(login) <= loginBodyLimit, 413, "too_large")
    const account = await credentials(email, password)
    requireValue(account.id === id, 401, "invalid_credentials")
    const next = await credentials(email, newPassword, true)
    const passwordKey = await rewrapKey(password, newPassword, account)
    return store.changePassword(token, account, next, passwordKey)
  }

  return { signIn, changePassword, rateLimit, registrationPolicy, credentials }
}
