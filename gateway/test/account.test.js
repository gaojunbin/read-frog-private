import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { settings } from "../src/settings.js"
import { startGateway } from "../test-utils/server.js"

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
