import type {
  GatewayAction,
  GatewayDevice,
  GatewayIssue,
  TranslationResult,
} from "@/utils/gateway/types"
import { AUTH_BASE_PATH } from "@read-frog/definitions"
import { getHostedAiModelsFromStatus } from "@read-frog/providers"
import { browser, storage } from "#imports"
import { forgetWindowConversations } from "@/utils/chat/current-conversation"
import { onConversationChange } from "@/utils/chat/store"
import { getLocalConfig, setLocalConfig } from "@/utils/config/storage"
import { CONFIG_STORAGE_KEY } from "@/utils/constants/config"
import { GLOSSARY_REVISION_KEY } from "@/utils/constants/glossary"
import { db } from "@/utils/db/dexie/db"
import { saveAvatar } from "@/utils/gateway/avatar"
import {
  authenticate,
  changePassword,
  gatewayOrigin,
  linkGoogle,
  revoke,
} from "@/utils/gateway/client"
import { deriveKey, importSyncKey } from "@/utils/gateway/encryption"
import { readGatewayStatus, recordTranslation } from "@/utils/gateway/local"
import { guestTranslators } from "@/utils/gateway/providers"
import { replaceAccount, syncDevice } from "@/utils/gateway/sync"
import { gatewayFetch, privateRoute } from "@/utils/gateway/transport"
import { GatewayError } from "@/utils/gateway/types"
import { storeHostedAiModels } from "@/utils/hosted-ai/models"
import { onMessage, sendMessage } from "@/utils/message"
import { backgroundOrpcClient } from "@/utils/orpc/background-client"
import { refreshChatBadge } from "./chat/badge"
import { withChatPausedForAccountChange } from "./chat/runs"
import { clearDifficultWordsAccessCache, noteDifficultWordsAccount } from "./difficult-words"
import { clearHostedAiStatusCache } from "./hosted-ai-status"
import { clearTTSPlanCache } from "./tts-synthesize"

const ALARM = "read-frog-account"

async function accountChanged() {
  clearTTSPlanCache()
  await Promise.allSettled([
    clearHostedAiStatusCache(),
    clearDifficultWordsAccessCache(),
    forgetWindowConversations(),
  ])
  await storage.setItem("local:accountChange", Date.now())
  void refreshChatBadge().catch(() => {})
  void noteDifficultWordsAccount().catch(() => {})
}

async function loadModels(device: GatewayDevice) {
  const status = await backgroundOrpcClient.hostedAi.status(
    {},
    { signal: AbortSignal.timeout(12000) },
  )
  const models = getHostedAiModelsFromStatus(status)
  await storeHostedAiModels(models ?? [])
  const managed =
    !!models?.length && status.featureStatus.pageTranslation?.normal.accessAllowed === true
  const advanced =
    managed &&
    models.some((model) => model.tier === "advance") &&
    status.featureStatus.pageTranslation?.advance.accessAllowed === true
  if (managed !== device.managed || advanced !== device.advanced) {
    await db.gatewayDevice.update("device", { managed, advanced })
    device.managed = managed
    device.advanced = advanced
  }
}

async function disconnect(device: GatewayDevice, expired: boolean) {
  await withChatPausedForAccountChange(async () => {
    await db.transaction(
      "rw",
      db.gatewayDevice,
      db.gatewaySyncKey,
      db.chatConversation,
      async () => {
        const signedOutChatIds = await db.chatConversation.toCollection().primaryKeys()
        await db.gatewaySyncKey.clear()
        await db.gatewayDevice.put({
          ...device,
          session: undefined,
          signedOutChatIds,
          afterLogout: true,
          issue: expired ? "expired" : undefined,
        })
      },
    )
  })
  try {
    await browser.alarms.clear(ALARM)
    await storeHostedAiModels([])
    const config = await getLocalConfig()
    if (config) await setLocalConfig(guestTranslators(config), { ownWrite: true })
  } finally {
    await accountChanged()
  }
}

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
  const different =
    !!previous &&
    (previous.origin !== origin ||
      previous.email !== email ||
      (action.type === "google" && previous.accountId !== action.accountId))
  if (different && !action.replace) throw new GatewayError("switch")
  const { id, token, expiresAt, syncKey, passwordKey } = await authenticate(action)
  try {
    const replacing = different || (!!previous && previous.accountId !== id) || previous?.replacing
    if (replacing && !action.replace && !previous?.replacing) throw new GatewayError("switch")
    const key =
      action.type === "google"
        ? await importSyncKey(syncKey)
        : await deriveKey(action.password, id, passwordKey)
    const device: GatewayDevice = {
      id: "device",
      origin,
      accountId: id,
      email,
      replacing,
      afterLogout: !replacing && previous?.afterLogout,
      syncedAt: replacing ? undefined : previous?.syncedAt,
      session: { token, expiresAt },
    }
    return await withChatPausedForAccountChange(async () => {
      if (replacing) return replaceAccount(device, key)
      await db.transaction("rw", db.gatewayDevice, db.gatewaySyncKey, async () => {
        await db.gatewaySyncKey.put({ id: "sync", accountId: id, origin, key })
        await db.gatewayDevice.put(device)
      })
      return device
    })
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
    await disconnect(device, false)
    await revoke(origin, session.token)
    return null
  }
  const editingAccount =
    action.type === "linkGoogle" || action.type === "changePassword" || action.type === "avatar"
  if (
    editingAccount &&
    (!device?.session || device.accountId !== action.accountId || device.origin !== action.origin)
  )
    throw new GatewayError("expired")
  const signingIn = "email" in action
  if (signingIn) device = await connect(action, device)
  if (!device?.session) return null
  if (action.type === "clearHistory") await db.translationHistory.clear()
  try {
    if (action.type === "avatar") {
      await saveAvatar(device, action.image)
      await storage.setItem("local:avatarChange", Date.now())
      return null
    }
    if (action.type === "changePassword") {
      await changePassword(action, device.session.token)
      return null
    }
    if (action.type === "linkGoogle") {
      await linkGoogle(action, device.session.token)
      return null
    }
    if (!(await browser.alarms.get(ALARM))) {
      await browser.alarms.create(ALARM, { periodInMinutes: 3 })
    }
    if (signingIn || !device.managed || (action.type === "sync" && action.refresh)) {
      await loadModels(device).catch(() => {})
    }
    await syncDevice(device, action.type === "sync" ? action.prefer : undefined)
    void refreshChatBadge().catch(() => {})
    return null
  } catch (error) {
    const issue = error instanceof GatewayError ? error.issue : "failed"
    if (issue === "expired") await disconnect(device, true)
    else if (!editingAccount) await db.gatewayDevice.update("device", { issue })
    return issue
  } finally {
    if (signingIn) await accountChanged()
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
  onMessage("gatewayFetch", async ({ data, sender }) => {
    const request = new Request(data.url, {
      method: data.method,
      headers: data.headers,
      body: data.body,
    })
    const path = privateRoute(request)
    const signingOut = path === AUTH_BASE_PATH + "/sign-out" && request.method === "POST"
    if (path.startsWith(AUTH_BASE_PATH + "/") && request.method === "POST") {
      const page = (sender.url ?? sender.tab?.url)?.split(/[?#]/)[0]
      const accountMenu =
        page === browser.runtime.getURL("/popup.html") ||
        page === browser.runtime.getURL("/sidepanel.html")
      if (!isOptionsPage(sender) && !(signingOut && accountMenu)) throw new GatewayError("failed")
    }
    const response = signingOut
      ? Response.json({ success: !(await submit({ type: "logout" })) })
      : await gatewayFetch(request)
    return {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers.entries()],
      body: await response.text(),
    }
  })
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
  storage.watch(GLOSSARY_REVISION_KEY, schedule)
  onConversationChange(schedule)
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void submit({ type: "sync", refresh: true })
  })
  void ready
    .then(async () => {
      await browser.alarms.clear("read-frog-self-hosted-sync")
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
