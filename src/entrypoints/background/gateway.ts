import type {
  GatewayAction,
  GatewayDevice,
  GatewayIssue,
  TranslationResult,
} from "@/utils/gateway/types"
import { browser, storage } from "#imports"
import { CONFIG_STORAGE_KEY } from "@/utils/constants/config"
import { db } from "@/utils/db/dexie/db"
import { authenticate, gatewayOrigin, revoke } from "@/utils/gateway/client"
import { deriveKey } from "@/utils/gateway/encryption"
import { readGatewayStatus, recordTranslation } from "@/utils/gateway/local"
import { syncDevice } from "@/utils/gateway/sync"
import { GatewayError } from "@/utils/gateway/types"
import { onMessage, sendMessage } from "@/utils/message"
import { refreshChatBadge } from "./chat/badge"

const ALARM = "read-frog-self-hosted-sync"

function isOptionsPage(sender: { url?: string; tab?: { url?: string } }) {
  const page = (sender.url ?? sender.tab?.url)?.split(/[?#]/)[0]
  return page === browser.runtime.getURL("/options.html")
}

async function connect(
  action: Extract<GatewayAction, { email: string }>,
  previous?: GatewayDevice,
): Promise<GatewayDevice> {
  const origin = gatewayOrigin(action.origin)
  const email = action.email.trim().toLowerCase()
  if (previous?.session) throw new GatewayError("busy")
  const different = !!previous && (previous.origin !== origin || previous.email !== email)
  if (different && !action.replace) throw new GatewayError("switch")
  const { id, token, expiresAt } = await authenticate(action)
  try {
    const replacing = different || (!!previous && previous.accountId !== id) || previous?.replacing
    if (replacing && !action.replace && !previous?.replacing) throw new GatewayError("switch")
    const key = await deriveKey(action.password, id)
    const device: GatewayDevice = {
      id: "device",
      origin,
      accountId: id,
      email,
      replacing,
      syncedAt: replacing ? undefined : previous?.syncedAt,
      session: { token, key, expiresAt },
    }
    await db.transaction("rw", db.gatewayBase, db.gatewayDevice, async () => {
      if (replacing) await db.gatewayBase.clear()
      await db.gatewayDevice.put(device)
    })
    return device
  } catch (error) {
    await revoke(origin, token).catch(() => {})
    throw error
  }
}

async function run(action: GatewayAction): Promise<GatewayIssue | null> {
  let device = await db.gatewayDevice.get("device")
  if (action.type === "logout") {
    if (!device?.session) return null
    const { origin, session } = device
    await db.gatewayDevice.put({ ...device, session: undefined, issue: undefined })
    await browser.alarms.clear(ALARM)
    await revoke(origin, session.token)
    return null
  }
  if (action.type === "login" || action.type === "register") {
    device = await connect(action, device)
  }
  if (!device?.session) return null
  if (action.type === "clearHistory") await db.translationHistory.clear()
  try {
    if (!(await browser.alarms.get(ALARM))) {
      await browser.alarms.create(ALARM, { periodInMinutes: 3 })
    }
    await syncDevice(device, action.type === "sync" ? action.prefer : undefined)
    void refreshChatBadge().catch(() => {})
    return null
  } catch (error) {
    const issue = error instanceof GatewayError ? error.issue : "failed"
    await db.gatewayDevice.update("device", {
      issue,
      ...(issue === "expired" && { session: undefined }),
    })
    if (issue === "expired") await browser.alarms.clear(ALARM)
    return issue
  }
}

export function setupGateway(ready: Promise<void>) {
  let queue: Promise<unknown> = ready
  function submit(action: GatewayAction): Promise<GatewayIssue | null> {
    const task = queue
      .then(() => run(action))
      .catch((error): GatewayIssue => (error instanceof GatewayError ? error.issue : "failed"))
    queue = task
    void task.then(() => sendMessage("gatewayChanged")).catch(() => {})
    return task
  }
  const sync = () => {
    void submit({ type: "sync" })
  }
  let debounce: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    clearTimeout(debounce)
    debounce = setTimeout(sync, 2500)
  }
  function rememberTranslation(result: TranslationResult, incognito?: boolean) {
    if (incognito) return
    void recordTranslation(result)
      .then((saved) => {
        if (saved) schedule()
      })
      .catch(() => {})
  }
  onMessage("gatewayAction", ({ data, sender }) => {
    if (!isOptionsPage(sender)) return "failed" as const
    return submit(data)
  })
  onMessage("gatewayStatus", ({ data, sender }) => {
    if (!isOptionsPage(sender)) throw new GatewayError("failed")
    return readGatewayStatus(data.includeHistory)
  })
  onMessage("recordTranslation", ({ data, sender }) =>
    rememberTranslation(data, sender.tab?.incognito),
  )
  storage.watch(`local:${CONFIG_STORAGE_KEY}`, schedule)
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) sync()
  })
  void ready
    .then(async () => {
      const device = await db.gatewayDevice.get("device")
      if (
        device?.session &&
        (!device.syncedAt ||
          Date.now() - device.syncedAt > 60_000 ||
          !(await browser.alarms.get(ALARM)))
      )
        sync()
    })
    .catch(() => {})
  return rememberTranslation
}
