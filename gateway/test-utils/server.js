import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { createORPCClient } from "@orpc/client"
import { RPCLink } from "@orpc/client/fetch"
import { createGateway } from "../src/api.js"

export async function startGateway(t, options = {}) {
  const server = createGateway({ path: ":memory:", ...options })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = "http://127.0.0.1:" + server.address().port
  const call = (path, token, body) => fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: "Bearer " + token }),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const client = token => createORPCClient(new RPCLink({
    url: base + "/api/rpc",
    headers: { authorization: "Bearer " + token },
  }))
  const register = async (email = "test@example.com") => {
    const credentials = { email, password: randomBytes(16).toString("hex") }
    const session = await (await call("/api/identity/sign-up/email", null, credentials)).json()
    assert.ok(session.token)
    return { ...session, credentials, rpc: client(session.token) }
  }
  return { base, call, client, register }
}
