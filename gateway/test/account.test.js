import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { settings } from "../src/settings.js"
import { startGateway } from "../test-utils/server.js"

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
