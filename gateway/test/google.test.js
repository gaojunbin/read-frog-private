import assert from "node:assert/strict"
import { createHash, generateKeyPairSync, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { SignJWT } from "jose"
import { settings } from "../src/settings.js"
import { startGateway } from "../test-utils/server.js"

const prefix = "/api/identity/google/"
const origin = "https://frog.example.com"
const environment = {
  GOOGLE_ORIGIN: origin, GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: randomUUID(), GOOGLE_SYNC_KEY: randomBytes(32).toString("hex"),
}
const email = "reader@example.com"
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test" }

async function gateway(t, options = {}) {
  const codes = new Map()
  async function googleFetch(url, { body }) {
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [jwk] })
    assert.equal(url, "https://oauth2.googleapis.com/token")
    assert.equal(body.get("client_id"), environment.GOOGLE_CLIENT_ID)
    assert.ok(body.get("client_secret") === environment.GOOGLE_CLIENT_SECRET)
    assert.equal(body.get("redirect_uri"), origin + prefix + "callback")
    assert.equal(body.get("grant_type"), "authorization_code")
    const code = body.get("code")
    const { claims, verifier, signingKey } = codes.get(code)
    codes.delete(code)
    assert.ok(body.get("code_verifier") === verifier)
    const token = await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "test" }).sign(signingKey)
    return Response.json({ id_token: token })
  }
  const api = await startGateway(t, { config: settings(environment), googleFetch, ...options })
  async function authorize(mode = "login") {
    const verifier = randomBytes(32).toString("base64url")
    const challenge = createHash("sha256").update(verifier).digest("base64url")
    const first = await fetch(api.base + prefix + "authorize?" + new URLSearchParams({ mode, challenge }),
      { redirect: "manual" })
    assert.equal(first.status, 303)
    const redirect = new URL(first.headers.get("location"))
    assert.equal(redirect.origin + redirect.pathname, "https://accounts.google.com/o/oauth2/v2/auth")
    const params = redirect.searchParams
    assert.equal(params.get("scope"), "openid email")
    assert.equal(params.get("redirect_uri"), origin + prefix + "callback")
    assert.equal(params.get("code_challenge"), challenge)
    assert.equal(params.get("code_challenge_method"), "S256")
    assert.ok(!redirect.href.includes(environment.GOOGLE_CLIENT_SECRET))
    const setCookie = first.headers.get("set-cookie")
    assert.match(setCookie, /^__Host-.*HttpOnly; SameSite=Lax;.*Secure$/)
    const cookie = setCookie.split(";")[0]
    const state = params.get("state")
    const nonce = params.get("nonce")
    assert.ok(state && nonce && state !== nonce)
    async function callback(values, browser = cookie) {
      const query = new URLSearchParams({ state, ...values })
      const response = await fetch(api.base + prefix + "callback?" + query, {
        redirect: "manual", headers: { cookie: browser },
      })
      assert.equal(response.status, 303)
      assert.equal(response.headers.get("referrer-policy"), "no-referrer")
      const location = new URL(response.headers.get("location"))
      assert.equal(location.origin + location.pathname, origin + prefix + "complete")
      assert.equal(location.search, "")
      return location.hash.slice(1)
    }
    return { callback, nonce, verifier }
  }
  async function proof(overrides = {}, mode = "login", signingKey = privateKey) {
    const { callback, nonce, verifier } = await authorize(mode)
    const code = randomUUID()
    const now = Math.floor(Date.now() / 1000)
    const claims = {
      sub: "123456789", email, email_verified: true, nonce, iss: "https://accounts.google.com",
      aud: environment.GOOGLE_CLIENT_ID, iat: now, exp: now + 300, ...overrides,
    }
    codes.set(code, { claims, signingKey, verifier })
    const ticket = await callback({ code })
    assert.match(ticket, /^[\w-]{43}$/)
    assert.notEqual(ticket, code)
    return { ticket, verifier }
  }
  const verify = async (claims, mode) => {
    const response = await api.call(prefix + "verify", null, await proof(claims, mode))
    assert.equal(response.status, 200)
    return response.json()
  }
  const login = async claims => {
    const verified = await verify(claims)
    const response = await api.call(prefix + "login", null, verified)
    assert.equal(response.status, 200)
    return response.json()
  }
  return { ...api, authorize, proof, verify, login }
}

test("Google is opt-in and requires a consistent public origin and independent wrapping key", async t => {
  const { call } = await startGateway(t)
  assert.deepEqual(await (await call(prefix + "status")).json(), { enabled: false })
  assert.equal((await call(prefix + "login", null, {})).status, 404)
  assert.throws(() => settings({ GOOGLE_CLIENT_ID: "partial" }), /together/)
  assert.throws(() => settings({ ...environment, GOOGLE_SYNC_KEY: "bad" }), /32 bytes/)
  for (const address of ["http://frog.example.com", origin + "/path", origin + "?debug=1"]) {
    assert.throws(() => settings({ ...environment, GOOGLE_ORIGIN: address }))
  }
  const enabled = await gateway(t)
  assert.deepEqual(await (await enabled.call(prefix + "status")).json(), { enabled: true, origin })
})

test("Google registration follows the first-account and email policies and uses a stable subject", async t => {
  const api = await gateway(t, { allowRegistration: "first", registrationEmails: new Set([email]) })
  const unknown = await api.proof({ email: "other@example.com" })
  assert.equal((await api.call(prefix + "verify", null, unknown)).status, 403)
  const first = await api.login({ email: email.toUpperCase() })
  assert.equal(first.email, email)
  assert.equal(Buffer.from(first.syncKey, "base64").length, 32)
  const again = await api.login({ email: "renamed@example.com" })
  assert.equal(again.id, first.id)
  assert.equal(again.email, email)
  assert.ok(again.syncKey === first.syncKey)
  assert.notEqual(again.sessionId, first.sessionId)
  const session = await (await api.call("/api/identity/get-session", first.token)).json()
  assert.equal(session.user.google.email, email)
  assert.equal(session.user.hasPassword, false)
  assert.equal((await api.call("/api/identity/change-password", first.token,
    { password: "x", newPassword: "y" })).status, 401)
  assert.ok(!JSON.stringify(session).includes(first.syncKey))
  const password = await api.call("/api/identity/sign-in/email", null, { email, password: randomUUID() })
  assert.equal(password.status, 401)
  const sameEmail = await api.call(prefix + "verify", null, await api.proof({ sub: "different" }))
  assert.equal(sameEmail.status, 409)
  const other = await gateway(t, { allowRegistration: "first" })
  await other.register()
  const denied = await other.verify()
  assert.equal((await other.call(prefix + "login", null, denied)).status, 403)
  const closed = await gateway(t, { allowRegistration: false })
  assert.equal((await closed.call(prefix + "verify", null, await closed.proof())).status, 403)
})

test("linking needs a signed-in account, its password and explicit consent even for matching emails", async t => {
  const dir = await mkdtemp(join(tmpdir(), "google-link-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, "gateway.sqlite")
  const api = await gateway(t, { path })
  const user = await api.register(email)
  const other = await api.register("second@example.com")
  const existing = await api.call(prefix + "verify", null, await api.proof())
  assert.equal((await existing.json()).error, "google_existing")
  const link = () => api.verify({}, "link")
  const { password } = user.credentials
  assert.equal((await api.call(prefix + "link", null, { ...await link(), password })).status, 401)
  assert.equal((await api.call(prefix + "link", user.token, { ...await link(), password: randomUUID() })).status, 401)
  const conflict = { ...await link(), password: other.credentials.password }
  assert.equal((await api.call(prefix + "link", other.token, conflict)).status, 409)
  const proof = await link()
  assert.equal((await api.call(prefix + "login", null, proof)).status, 400)
  const result = await api.call(prefix + "link", user.token, { ...proof, password })
  assert.deepEqual(await result.json(), { email })
  assert.equal((await api.call(prefix + "link", user.token, { ...proof, password })).status, 400)
  assert.equal((await api.call(prefix + "verify", null, await api.proof({}, "link"))).status, 409)
  const signedIn = await api.login()
  assert.equal(signedIn.id, user.id)
  const expected = pbkdf2Sync(password, "readfrog-sync-v1:" + user.id, 600_000, 32, "sha256")
  assert.ok(expected.equals(Buffer.from(signedIn.syncKey, "base64")))
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  const wrapped = db.prepare("SELECT wrapped_key FROM google_identities").get().wrapped_key
  assert.ok(!Buffer.from(wrapped).includes(expected))
  const restored = await gateway(t, { path, allowRegistration: false })
  assert.ok((await restored.login()).syncKey === signedIn.syncKey)
  const badKey = await gateway(t, { path, config: settings({ ...environment, GOOGLE_SYNC_KEY: randomBytes(32).toString("hex") }) })
  const count = () => db.prepare("SELECT count(*) AS count FROM sessions").get().count
  const before = count()
  const denied = await badKey.call(prefix + "login", null, await badKey.verify())
  assert.equal((await denied.json()).error, "google_key")
  assert.equal(count(), before)
  assert.equal((await api.call("/api/identity/sign-in/email", null, user.credentials)).status, 200)
})

test("linking Google before or after a password change preserves the original snapshot key", async t => {
  const api = await gateway(t)
  const user = await api.register(email)
  const { password } = user.credentials
  const change = (password, newPassword) =>
    api.call("/api/identity/change-password", user.token, { password, newPassword })
  const expected = pbkdf2Sync(password, "readfrog-sync-v1:" + user.id, 600_000, 32, "sha256")
  assert.equal((await change(password, "a")).status, 200)
  const proof = await api.verify({}, "link")
  assert.equal((await api.call(prefix + "link", user.token, { ...proof, password: "a" })).status, 200)
  assert.ok(expected.equals(Buffer.from((await api.login()).syncKey, "base64")))
  assert.equal((await change("a", "b")).status, 200)
  assert.ok(expected.equals(Buffer.from((await api.login()).syncKey, "base64")))
})

test("cancelled, expired, cross-browser and replayed Google handoffs cannot start a session", async t => {
  const api = await gateway(t)
  const { callback } = await api.authorize()
  assert.equal(await callback({ state: "unknown", code: randomUUID() }), "failed")
  assert.equal(await callback({ error: "access_denied" }), "cancelled")
  assert.equal(await callback({ code: randomUUID() }), "failed")
  assert.equal(await (await api.authorize()).callback({ code: randomUUID() }, ""), "failed")
  const proof = await api.proof()
  const invalid = { ...proof, verifier: randomBytes(32).toString("base64url") }
  assert.equal((await api.call(prefix + "verify", null, invalid)).status, 400)
  assert.equal((await api.call(prefix + "verify", null, proof)).status, 400)
  const grant = await api.verify()
  assert.equal((await api.call(prefix + "login", null, grant)).status, 200)
  assert.equal((await api.call(prefix + "login", null, grant)).status, 400)
  const pending = await api.authorize()
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  t.mock.timers.tick(301_000)
  assert.equal(await pending.callback({ code: randomUUID() }), "failed")
})

test("Google checks the signed ID token, nonce, issuer, audience, time and verified email", async t => {
  const api = await gateway(t)
  for (const claims of [
    { nonce: randomUUID() }, { iss: "https://example.org" }, { aud: "other" }, { azp: "other" },
    { email_verified: false }, { email: "" }, { sub: "" }, { exp: 1 }, { iat: 1 },
  ]) {
    const response = await api.call(prefix + "verify", null, await api.proof(claims))
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: "google_failed" })
  }
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const proof = await api.proof({}, "login", other.privateKey)
  assert.equal((await api.call(prefix + "verify", null, proof)).status, 400)
})
