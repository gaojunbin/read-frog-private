import { randomBytes, scrypt, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"
import { promisify } from "node:util"
import { requireValue } from "./errors.js"

const derive = promisify(scrypt)
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const fallbackSalt = randomBytes(16)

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

  async function credentials(email, password, register = false) {
    requireValue(typeof password === "string" && password.length > 0, 400, "invalid_password")
    charge(buckets, "user:" + email, 12)
    requireValue(pending < 4, 429, "rate_limited")

    // Use the same cost for unknown accounts. A new salt belongs to one registration only.
    const account = register ? undefined : store.lookup(email)
    const salt = register ? randomBytes(16) : account?.salt.length ? account.salt : fallbackSalt
    pending++
    try {
      const verifier = await derive(password, salt, 64, options)
      if (register) return { salt, verifier }
      requireValue(account?.verifier.length === verifier.length && timingSafeEqual(verifier, account.verifier),
        401, "invalid_credentials")
      return { id: account.id }
    } finally {
      pending--
    }
  }

  async function signIn(req, body, register) {
    rateLimit(req)
    const email = normalizeEmail(body.email)
    const policy = register ? registrationPolicy(email) : undefined
    const verified = await credentials(email, body.password, register)
    return store.signIn(email, verified.id, register ? { ...verified, ...policy } : undefined,
      req.headers["user-agent"]?.slice(0, 512))
  }

  return { signIn, rateLimit, registrationPolicy, credentials }
}
