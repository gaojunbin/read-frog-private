import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { createGateway } from "./api.js"

function flag(name, fallback) {
  const value = process.env[name]
  if (value === undefined) return fallback
  if (value !== "true" && value !== "false") throw new Error(name + " must be true or false")
  return value === "true"
}

process.umask(0o077)
const dir = process.env.DATA_DIR ?? "./data"
mkdirSync(dir, { recursive: true })
const server = createGateway({
  path: join(dir, "gateway.sqlite"),
  sessionDays: Number(process.env.SESSION_DAYS ?? 30),
  allowRegistration: flag("ALLOW_REGISTRATION", true),
  trustProxy: flag("TRUST_PROXY", false),
})

server.listen(8787, "0.0.0.0", () => console.log("ReadFrog gateway listening on :8787"))

function shutdown() {
  server.close()
}
process.once("SIGTERM", shutdown)
process.once("SIGINT", shutdown)
