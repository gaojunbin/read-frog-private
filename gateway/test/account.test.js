import assert from "node:assert/strict"
import { pbkdf2Sync } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { settings } from "../src/settings.js"
import { passwordSyncKey } from "../src/sync-key.js"
import { startGateway } from "../test-utils/server.js"

test("password changes preserve the original key, require proof and expire other sessions", async t => {
  const { register, call } = await startGateway(t)
  const { credentials, id, token, email } = await register()
  const { password } = credentials
  const session = "/api/identity/get-session"
  const login = (password, passwordKeyVersion = 1) =>
    call("/api/identity/sign-in/email", null, { email, password, passwordKeyVersion })
  const change = (password, newPassword) => call("/api/identity/change-password", token, { password, newPassword })
  const second = await (await login(password)).json()
  assert.equal((await (await call(session, token)).json()).user.hasPassword, true)
  assert.equal((await change(password, "")).status, 400)
  assert.equal((await change(password, "文".repeat(350000))).status, 413)
  assert.equal((await change("incorrect", "a")).status, 401)
  assert.equal((await call(session, second.token)).status, 200)
  const expected = pbkdf2Sync(password, "readfrog-sync-v1:" + id, 600_000, 32, "sha256")
  const check = async password => {
    const signedIn = await (await login(password)).json()
    const passwordKey = Buffer.from(signedIn.passwordKey, "base64")
    assert.equal(passwordKey.length, 60)
    assert.ok(!passwordKey.includes(expected))
    assert.ok(expected.equals(await passwordSyncKey(password, { id, passwordKey })))
  }
  assert.equal((await change(password, "a")).status, 200)
  assert.equal((await login(password)).status, 401)
  assert.equal((await login("a", 0)).status, 426)
  assert.equal((await call(session, token)).status, 200)
  assert.equal((await call(session, second.token)).status, 401)
  await check("a")
  const long = " 文".repeat(5000)
  assert.equal((await change("a", long)).status, 200)
  await check(long)
})

test("concurrent changes with the same password cannot both win", async t => {
  const { register, call } = await startGateway(t)
  const { credentials, token, email } = await register()
  const results = await Promise.all(["one", "two"].map(newPassword =>
    call("/api/identity/change-password", token, { password: credentials.password, newPassword })))
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401])
  const password = results[0].ok ? "one" : "two"
  assert.equal((await call("/api/identity/sign-in/email", null, { email, password, passwordKeyVersion: 1 })).status, 200)
})

test("encrypted avatars can be replaced and removed only for the authenticated account", async t => {
  const { call, register } = await startGateway(t)
  const first = await register()
  const other = await register("other@example.com")
  const second = await (await call("/api/identity/sign-in/email", null, first.credentials)).json()
  const session = async token => (await (await call("/api/identity/get-session", token)).json()).user
  const avatar = "abcd".repeat(40)
  const path = "/api/identity/avatar"
  assert.equal((await call(path, null, { avatar })).status, 401)
  assert.equal((await call(path, first.token, { avatar: "https://example.com/img" })).status, 400)
  assert.equal((await call(path, first.token, { avatar: avatar.repeat(900) })).status, 413)
  assert.equal((await call(path, first.token, { avatar, id: other.id })).status, 200)
  assert.equal((await session(other.token)).avatar, null)
  assert.equal((await session(second.token)).avatar, avatar)
  assert.equal((await call(path, second.token, { avatar: avatar + "abcd" })).status, 200)
  assert.equal((await session(first.token)).avatar, avatar + "abcd")
  assert.equal((await call(path, first.token, { avatar: null })).status, 200)
  assert.equal((await session(second.token)).avatar, null)
})

test("ten simultaneous sessions remain valid until explicitly revoked", async t => {
  const { call, register } = await startGateway(t)
  const first = await register()
  const sessions = [first]
  for (let i = 1; i < 10; i++) {
    const response = await call("/api/identity/sign-in/email", null, first.credentials)
    assert.equal(response.status, 200)
    sessions.push(await response.json())
  }
  const list = await (await call("/api/identity/signed-in-browsers/list", first.token)).json()
  assert.deepEqual(new Set(list.map(row => row.id)), new Set(sessions.map(row => row.sessionId)))
  for (const { token } of sessions) {
    assert.equal((await call("/api/identity/get-session", token)).status, 200)
  }
  assert.equal((await call("/api/identity/revoke-other-sessions", first.token, {})).status, 200)
  assert.equal((await call("/api/identity/get-session", sessions.at(-1).token)).status, 401)
  assert.equal((await call("/api/identity/get-session", first.token)).status, 200)
})

test("passwords may be one character or exceed the former request limit without truncation", async t => {
  const { call } = await startGateway(t)
  for (const password of ["a", " 蛙".repeat(5000)]) {
    const email = `reader-${password.length}@example.com`
    const response = await call("/api/identity/sign-up/email", null, { email, password })
    assert.equal(response.status, 200)
    const login = await call("/api/identity/sign-in/email", null, { email, password })
    assert.equal(login.status, 200)
    assert.equal((await login.json()).id, (await response.json()).id)
    const wrong = await call("/api/identity/sign-in/email", null, { email, password: password + " " })
    assert.equal(wrong.status, 401)
  }
})

test("device ids are public, session tokens stay private and revocation is scoped", async t => {
  const { call, register } = await startGateway(t)
  const primary = await register()
  const second = await (await call("/api/identity/sign-in/email", null, primary.credentials)).json()
  const other = await register("another@example.com")
  const session = "/api/identity/get-session"
  const devices = "/api/identity/signed-in-browsers/"
  const data = await (await call(session, primary.token)).json()
  assert.equal(data.user.email, primary.email)
  assert.equal(data.session.id, primary.sessionId)
  assert.ok(!JSON.stringify(data).includes(primary.token))
  const list = await (await call(devices + "list", primary.token)).json()
  assert.equal(list.length, 2)
  assert.equal((await call(devices + "sign-out", primary.token, { id: other.sessionId })).status, 404)
  assert.equal((await call(devices + "sign-out", primary.token, { id: primary.sessionId })).status, 400)
  assert.equal((await call(devices + "sign-out", primary.token, { id: second.sessionId })).status, 200)
  assert.equal((await call(session, second.token)).status, 401)
  assert.equal((await call(session, other.token)).status, 200)
  assert.equal((await call(session, primary.token)).status, 200)
})

test("first-only registration, deployment plan, overrides and expiry use the current account", async t => {
  const dir = await mkdtemp(join(tmpdir(), "account-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, "gateway.sqlite")
  const { call, register } = await startGateway(t, {
    path, allowRegistration: "first", config: settings({ DEFAULT_PLAN: "pro" }),
  })
  const { rpc, id, credentials } = await register()
  assert.equal((await call("/api/identity/sign-up/email", null, { ...credentials, email: "closed@example.com" })).status, 403)
  assert.equal((await call("/api/rpc/billing/status", null, {})).status, 401)
  assert.equal((await rpc.billing.status()).plan, "pro")
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  db.prepare("INSERT INTO plans VALUES (?, 'ultra', ?)").run(id, Date.now() + 60000)
  assert.equal((await rpc.billing.status()).plan, "ultra")
  assert.equal((await rpc.featureAccess.status({ featureKey: "difficult_words" })).allowed, true)
  db.prepare("UPDATE plans SET until_ms = 1").run()
  assert.equal((await rpc.billing.status()).plan, "free")
  assert.equal((await rpc.featureAccess.status({ featureKey: "difficult_words" })).allowed, false)
})
