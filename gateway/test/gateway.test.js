import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { createGateway } from "../src/api.js"

const payload = () => randomBytes(48).toString("base64")
const credentials = (email = "reader@example.com") => ({ email, password: payload() })

async function start(t, options = {}) {
  const server = createGateway({ path: ":memory:", ...options })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const base = "http://127.0.0.1:" + server.address().port
  const stop = async () => {
    if (!server.listening) return
    server.close()
    await once(server, "close")
  }
  t.after(stop)

  async function call(method, path, { token, data, status = 200, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token && { Authorization: "Bearer " + token }),
        ...headers,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    assert.equal(response.status, status)
    assert.equal(response.headers.get("cache-control"), "no-store")
    return response.status === 204 ? null : response.json()
  }

  const register = async (account = credentials()) => call("POST", "/api/identity/sign-up/email", { data: account })
  const get = (token, since = 0, status = 200) => call("GET", "/api/account/snapshot?since=" + since, { token, status })
  const put = (token, baseRevision, documents, status = 200) =>
    call("PUT", "/api/account/snapshot", { token, data: { baseRevision, documents }, status })
  return { stop, call, register, get, put }
}

test("sync distinguishes desktop-mode iPad from Mac for existing sessions of the same account", async t => {
  const { call } = await start(t)
  const data = credentials()
  const agent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.5 Safari/605.1.15"
  const headers = { "User-Agent": agent }
  const mac = await call("POST", "/api/identity/sign-up/email", { data, headers })
  const ipad = await call("POST", "/api/identity/sign-in/email", { data, headers })
  const list = () => call("GET", "/api/identity/signed-in-browsers/list", { token: mac.token })
  assert.deepEqual((await list()).map(device => device.userAgent), [agent, agent])

  const path = "/api/account/snapshot?since=0"
  await call("GET", path + "&device=unknown", { token: mac.token })
  await call("GET", path + "&device=iPad", { token: ipad.token })
  await call("GET", path + "&device=iPad", { token: ipad.token })
  const devices = await list()
  assert.equal(devices.find(device => device.id === mac.sessionId).userAgent, agent)
  assert.equal(devices.find(device => device.id === ipad.sessionId).userAgent, agent.replace("Macintosh", "iPad"))
})

test("registration, login, per-device logout and per-user data isolation", async t => {
  const { call, register, get, put } = await start(t)
  const account = credentials("Reader@Example.com")
  const first = await register(account)
  assert.equal(first.email, "reader@example.com")
  await call("POST", "/api/identity/sign-up/email", { data: account, status: 409 })
  await call("POST", "/api/identity/sign-in/email", { data: credentials(), status: 401 })
  const second = await call("POST", "/api/identity/sign-in/email", { data: { ...account, email: first.email } })
  const other = await register(credentials("other@example.com"))
  assert.equal(first.id, second.id)
  assert.notEqual(first.token, second.token)
  const config = payload()
  assert.deepEqual(await put(first.token, 0, { config }), { revision: 1 })
  assert.deepEqual(await get(second.token), { revision: 1, documents: { config: { revision: 1, payload: config } } })
  assert.deepEqual(await get(other.token), { revision: 0, documents: {} })
  await call("POST", "/api/identity/sign-out", { token: first.token })
  await get(first.token, 0, 401)
  await put(first.token, 1, { config }, 401)
  assert.equal((await get(second.token)).revision, 1)
})

test("atomic revisions reject stale writes and send only changed documents", async t => {
  const { register, get, put } = await start(t)
  const { token } = await register()
  const config = payload()
  const history = payload()
  const chat = payload()
  await put(token, 0, { config, history })
  await put(token, 1, { chat })
  await put(token, 1, { history: payload(), config: payload() }, 409)
  assert.deepEqual(await get(token, 1), { revision: 2, documents: { chat: { revision: 2, payload: chat } } })
  assert.deepEqual(await get(token, 2), { revision: 2, documents: {} })
  await get(token, 3, 409)
  const result = await get(token)
  assert.equal(result.documents.history.payload, history)
  assert.equal(result.documents.config.payload, config)
})

test("SQLite survives restart with hashed credentials, expiry and closed registration", async t => {
  const dir = await mkdtemp(join(tmpdir(), "readfrog-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, "db.sqlite")
  const gateway = await start(t, { path })
  const account = credentials()
  const { token } = await gateway.register(account)
  const glossary = payload()
  await gateway.put(token, 0, { glossary })
  await gateway.stop()
  const disk = await readFile(path)
  assert.ok(!disk.includes(account.password))
  assert.ok(!disk.includes(token))
  const restarted = await start(t, { path, allowRegistration: false })
  assert.equal((await restarted.get(token)).documents.glossary.payload, glossary)
  await restarted.call("POST", "/api/identity/sign-up/email", { data: credentials("another@example.com"), status: 403 })
  await restarted.call("POST", "/api/identity/sign-in/email", { data: account })
  const db = new DatabaseSync(path)
  db.exec("UPDATE sessions SET expires_at=0")
  db.close()
  await restarted.get(token, 0, 401)
})

test("validates document limits, request format, and extension preflights", async t => {
  const { call, register, get, put } = await start(t)
  assert.equal((await call("GET", "/healthz")).protocol, 2)
  await call("PUT", "/v1/sync", { status: 404 })
  await call("OPTIONS", "/api/account/snapshot", { headers: { Origin: "safari-web-extension://1234-5678" }, status: 204 })
  await call("POST", "/api/identity/sign-in/email", { data: credentials(), headers: { "Content-Type": "text/plain" }, status: 415 })
  await call("POST", "/api/identity/sign-in/email", { data: "a".repeat(1024 * 1024), status: 413 })
  await call("POST", "/api/identity/sign-up/email", { data: credentials("broken"), status: 400 })
  for (const password of ["", null, 123, undefined]) {
    await call("POST", "/api/identity/sign-up/email", { data: { ...credentials(), password }, status: 400 })
  }
  await get(undefined, 0, 401)
  const { token } = await register()
  await get(token, "abc", 400)
  await put(token, 0, {}, 400)
  await put(token, -1, { config: payload() }, 400)
  await put(token, 0, { unknown: payload() }, 400)
  await put(token, 0, { chat: {} }, 400)
  await put(token, 0, { config: "!".repeat(80) }, 400)
  await put(token, 0, { config: "a".repeat(4 * 1024 * 1024 + 4) }, 413)
  assert.equal((await get(token)).revision, 0)
})
