import { randomBytes, randomUUID } from "node:crypto"
import { requireValue } from "./errors.js"
import { createGoogleOAuth } from "./google-oauth.js"
import { passwordSyncKey, wrapKey, unwrapKey } from "./sync-key.js"

const context = (id, subject) => "readfrog-google-v1:" + id + ":" + subject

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
    const key = account
      ? unwrapKey(config.syncKey, account.wrappedKey, context(id, subject), "google_key")
      : randomBytes(32)
    try {
      // Empty blobs disable password login on Google-only accounts in the existing NOT NULL schema.
      const registration = account ? undefined : {
        ...auth.registrationPolicy(email),
        salt: Buffer.alloc(0), verifier: Buffer.alloc(0),
        google: { ...identity, wrappedKey: wrapKey(config.syncKey, key, context(id, subject)) },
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
    const key = await passwordSyncKey(password, verified)
    try {
      store.authenticate(token)
      store.bindGoogle(id, { ...identity, wrappedKey: wrapKey(config.syncKey, key, context(id, identity.subject)) },
        verified.salt)
      return { email: identity.email }
    } finally {
      key.fill(0)
    }
  }

  return { navigate: oauth.navigate, verify, login, link }
}
