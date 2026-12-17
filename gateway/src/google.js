import { createCipheriv, createDecipheriv, pbkdf2, randomBytes, randomUUID } from "node:crypto"
import { promisify } from "node:util"
import { HttpError, requireValue } from "./errors.js"
import { createGoogleOAuth } from "./google-oauth.js"

const derive = promisify(pbkdf2)
const context = (id, subject) => Buffer.from("readfrog-google-v1:" + id + ":" + subject)

function wrap(secret, key, id, subject) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", secret, iv)
  cipher.setAAD(context(id, subject))
  return Buffer.concat([iv, cipher.update(key), cipher.final(), cipher.getAuthTag()])
}

function unwrap(secret, { id, wrappedKey }, subject) {
  try {
    const cipher = createDecipheriv("aes-256-gcm", secret, wrappedKey.subarray(0, 12))
    cipher.setAAD(context(id, subject))
    cipher.setAuthTag(wrappedKey.subarray(-16))
    return Buffer.concat([cipher.update(wrappedKey.subarray(12, -16)), cipher.final()])
  } catch {
    throw new HttpError(409, "google_key")
  }
}

export function createGoogle(store, auth, config, request) {
  const oauth = createGoogleOAuth(config, request)

  async function verify(body) {
    const { identity, mode, grant } = await oauth.verify(body)
    const account = store.googleAccount(identity.subject)
    if (mode === "link") {
      requireValue(!account, 409, "google_conflict")
      return { grant, email: identity.email }
    }
    if (!account) {
      requireValue(!store.lookup(identity.email), 409, "google_existing")
      auth.registrationPolicy(identity.email)
    }
    return { grant, email: account?.email ?? identity.email, accountId: account?.id ?? null }
  }

  function login(req, { grant, accountId }) {
    const identity = oauth.consume("login", grant)
    const { subject, email } = identity
    const account = store.googleAccount(subject)
    requireValue((account?.id ?? null) === accountId, 409, "google_conflict")
    const id = account?.id ?? randomUUID()
    const key = account ? unwrap(config.syncKey, account, subject) : randomBytes(32)
    try {
      // Empty blobs disable password login on Google-only accounts in the existing NOT NULL schema.
      const registration = account ? undefined : {
        ...auth.registrationPolicy(email),
        salt: Buffer.alloc(0), verifier: Buffer.alloc(0),
        google: { ...identity, wrappedKey: wrap(config.syncKey, key, id, subject) },
      }
      const session = store.signIn(account?.email ?? email, id, registration, req.headers["user-agent"]?.slice(0, 512))
      return { ...session, syncKey: key.toString("base64") }
    } finally {
      key.fill(0)
    }
  }

  async function link(req, token, { grant, password }) {
    const { id, email } = store.authenticate(token)
    const identity = oauth.consume("link", grant)
    auth.rateLimit(req)
    const verified = await auth.credentials(email, password)
    requireValue(verified.id === id, 401, "invalid_credentials")
    // Match Safari's v1 key exactly so existing ciphertext and other devices stay usable.
    const key = await derive(password, "readfrog-sync-v1:" + id, 600_000, 32, "sha256")
    try {
      store.authenticate(token)
      store.bindGoogle(id, { ...identity, wrappedKey: wrap(config.syncKey, key, id, identity.subject) })
      return { email: identity.email }
    } finally {
      key.fill(0)
    }
  }

  return { navigate: oauth.navigate, verify, login, link }
}
