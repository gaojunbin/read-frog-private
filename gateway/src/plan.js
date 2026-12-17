import { join } from "node:path"
import { openStore } from "./store.js"
import { planSchema } from "./settings.js"

const [email, plan, expiry] = process.argv.slice(2)
const until = expiry ? Date.parse(expiry) : null
if (!email || (plan !== "default" && !planSchema.safeParse(plan).success)
    || (expiry && (!Number.isFinite(until) || until <= Date.now() || plan === "default"))) {
  console.error("Usage: node src/plan.js EMAIL free|pro|ultra|default [FUTURE_ISO_DATE]")
  process.exit(1)
}
const store = openStore(join(process.env.DATA_DIR ?? "./data", "gateway.sqlite"))
try {
  const account = store.lookup(email.trim().toLowerCase())
  if (!account) throw new Error("Account not found")
  if (plan === "default") {
    store.db.prepare("DELETE FROM plans WHERE account_id = ?").run(account.id)
  } else {
    store.db.prepare(`INSERT INTO plans(account_id,plan,until_ms) VALUES(?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET plan=excluded.plan, until_ms=excluded.until_ms`)
      .run(account.id, plan, until)
  }
  console.log("Plan updated")
} finally {
  store.close()
}
