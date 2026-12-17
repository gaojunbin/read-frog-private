import type { GatewayBase, GatewayDevice } from "../types"
import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto"
import {
  DEFAULT_PROVIDER_CONFIG,
  getBuiltInAiProviderId,
  GOOGLE_TRANSLATE_PROVIDER_ID,
} from "@read-frog/providers"
import { Dexie } from "dexie"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fakeBrowser } from "wxt/testing/fake-browser"
import { storage } from "#imports"
import { forgetWindowConversations, sidePanelChatKey } from "@/utils/chat/current-conversation"
import {
  countWaitingConversations,
  createConversationRecord,
  deleteConversation,
  listConversations,
  onConversationChange,
  readConversation,
  writeConversation,
} from "@/utils/chat/store"
import { getLocalConfig, setLocalConfig } from "@/utils/config/storage"
import { CONFIG_SCHEMA_VERSION, DEFAULT_CONFIG } from "@/utils/constants/config"
import { db } from "@/utils/db/dexie/db"
import * as glossary from "@/utils/glossary/repository"
import { storeHostedAiModels } from "@/utils/hosted-ai/models"
import { saveAvatar, sessionWithAvatar } from "../avatar"
import { download, gatewayOrigin } from "../client"
import { emptySnapshot } from "../documents"
import { deriveKey, importSyncKey, seal, unseal } from "../encryption"
import { readGatewayStatus, recordTranslation } from "../local"
import { mergeSnapshots } from "../merge"
import { guestTranslators, isGatewayModel } from "../providers"
import { replaceAccount, syncDevice } from "../sync"
import { CHAT_REVISION_KEY } from "../types"

const gateway = vi.hoisted(() => ({ enabled: false }))
vi.mock("@/env/private", async (original) => ({
  ...(await original<typeof import("@/env/private")>()),
  get PRIVATE_GATEWAY() {
    return gateway.enabled
  },
}))

// Dexie captures its IndexedDB dependencies when the module first loads.
await vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb")
  Object.assign(globalThis, { indexedDB, IDBKeyRange })
})

describe("gateway addresses", () => {
  it("defaults to HTTPS and permits loopback for local deployments", () => {
    expect(gatewayOrigin(" sync.example.org/ ")).toBe("https://sync.example.org")
    expect(gatewayOrigin("http://127.0.0.1:8787/")).toBe("http://127.0.0.1:8787")
    expect(gatewayOrigin("http://[::1]:8787")).toBe("http://[::1]:8787")
  })

  it.each([
    "http://example.org",
    "https://user@example.org",
    "https://example.org/v1",
    "file:///etc",
    "",
    "https://example.org/?id=x",
    "https://api.readfrog.app",
  ])("rejects %s", (address) => {
    expect(() => gatewayOrigin(address)).toThrow("address")
  })
})

it("unwraps the original sync key with a changed password and rejects a bad envelope", async () => {
  const id = crypto.randomUUID()
  const password = crypto.randomUUID()
  const original = await deriveKey(password, id)
  const document = await seal(original, id, "history", 4, ["hello"])
  const context = "readfrog-password-v1:" + id
  const iv = randomBytes(12)
  const secret = pbkdf2Sync("文", context, 600_000, 32, "sha256")
  const cipher = createCipheriv("aes-256-gcm", secret, iv)
  cipher.setAAD(Buffer.from(context))
  const key = pbkdf2Sync(password, "readfrog-sync-v1:" + id, 600_000, 32, "sha256")
  const wrapped = Buffer.concat([
    iv,
    cipher.update(key),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64")
  const restored = await deriveKey("文", id, wrapped)
  expect(restored.extractable).toBe(false)
  expect(await unseal(restored, id, "history", document)).toEqual(["hello"])
  await expect(deriveKey("文", id, wrapped.slice(1))).rejects.toThrow("unreadable")
  await expect(deriveKey("文", "another", wrapped)).rejects.toThrow("unreadable")
})

it("binds each ciphertext to one account, collection and revision", async () => {
  const key = await deriveKey(crypto.randomUUID(), "alice")
  expect(key.extractable).toBe(false)
  const data = { title: "中文", text: "chapter".repeat(100000) }
  const first = await seal(key, "alice", "chat", 1, data)
  const second = await seal(key, "alice", "chat", 1, data)
  expect(first.payload).not.toBe(second.payload)
  expect(await unseal(key, "alice", "chat", first)).toEqual(data)
  await expect(unseal(key, "bob", "chat", first)).rejects.toThrow("unreadable")
  await expect(unseal(key, "alice", "config", first)).rejects.toThrow("unreadable")
  await expect(unseal(key, "alice", "chat", { ...first, revision: 2 })).rejects.toThrow(
    "unreadable",
  )
})

it("opens pre-link snapshots with the gateway key and keeps new writes readable by password", async () => {
  const id = crypto.randomUUID()
  const password = crypto.randomUUID()
  const original = await deriveKey(password, id)
  const encoded = pbkdf2Sync(password, `readfrog-sync-v1:${id}`, 600_000, 32, "sha256").toString(
    "base64",
  )
  const google = await importSyncKey(encoded)
  expect(google.extractable).toBe(false)
  for (const name of ["history", "chat", "config", "glossary"] as const) {
    const snapshot = await seal(original, id, name, 1, ["旧数据"])
    expect(await unseal(google, id, name, snapshot)).toEqual(["旧数据"])
    const updated = await seal(google, id, name, 2, ["新数据"])
    expect(await unseal(original, id, name, updated)).toEqual(["新数据"])
  }
  await expect(importSyncKey(undefined)).rejects.toThrow("googleKey")
})

it("keeps independent changes, asks on genuine conflicts and propagates history deletions", () => {
  const base = structuredClone(emptySnapshot())
  base.history = [
    {
      id: "deleted",
      createdAt: 1,
      source: "hello",
      translation: "你好",
      kind: "page",
      target: "zh",
    },
  ]
  const local = structuredClone(base)
  const remote = structuredClone(base)
  local.config.uiLanguage = "ja"
  remote.config.betaExperience.sidePanel = !base.config.betaExperience.sidePanel
  remote.history.push({ ...base.history[0]!, id: "new" })
  local.history = []
  const merged = mergeSnapshots(base, local, remote, false)
  expect(merged.config.uiLanguage).toBe("ja")
  expect(merged.config.betaExperience.sidePanel).toBe(remote.config.betaExperience.sidePanel)
  expect(merged.history.map((row) => row.id)).toEqual(["new"])
  remote.config.uiLanguage = "ko"
  expect(() => mergeSnapshots(base, local, remote, false)).toThrow("conflict")
  expect(mergeSnapshots(base, local, remote, false, "local").config.uiLanguage).toBe("ja")
  expect(mergeSnapshots(base, local, remote, false, "remote").config.uiLanguage).toBe("ko")
})

it("moves a signed-in v13 device's sync key out of the request path", async () => {
  const previous = new Dexie(db.name)
  previous.version(13).stores({ gatewayDevice: "id" })
  await previous.open()
  const accountId = crypto.randomUUID()
  const origin = "https://sync.example.org"
  const key = await deriveKey(crypto.randomUUID(), accountId)
  const document = await seal(key, accountId, "history", 1, ["before upgrade"])
  const session = { token: crypto.randomUUID(), expiresAt: Date.now() + 60_000 }
  await previous.table("gatewayDevice").put({
    id: "device",
    accountId,
    origin,
    session: { ...session, key },
  })
  previous.close()
  try {
    await db.open()
    expect((await db.gatewayDevice.get("device"))?.session).toEqual(session)
    const saved = await db.gatewaySyncKey.get("sync")
    expect(saved).toMatchObject({ accountId, origin })
    expect(saved?.key.extractable).toBe(false)
    expect(await unseal(saved!.key, accountId, "history", document)).toEqual(["before upgrade"])
  } finally {
    await db.delete()
  }
})

describe("device sync", () => {
  let device: GatewayDevice
  let cloud: GatewayBase
  let writes: number
  let key: CryptoKey

  beforeEach(async () => {
    fakeBrowser.reset()
    await db.open()
    await setLocalConfig(structuredClone(DEFAULT_CONFIG))
    const accountId = crypto.randomUUID()
    key = await deriveKey(crypto.randomUUID(), accountId)
    device = {
      id: "device",
      origin: "https://sync.example.org",
      accountId,
      email: "reader@example.org",
      session: { token: crypto.randomUUID(), expiresAt: Date.now() + 60000 },
    }
    await db.gatewayDevice.put(device)
    await db.gatewaySyncKey.put({ id: "sync", accountId, origin: device.origin, key })
    cloud = { id: "base", accountId, revision: 0, documents: {} }
    writes = 0
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        const since = Number(
          new URL(url instanceof Request ? url.url : url).searchParams.get("since"),
        )
        if (init?.method === "PUT") {
          const { baseRevision, documents } = JSON.parse(init.body as string)
          if (baseRevision !== cloud.revision) return Response.json({}, { status: 409 })
          writes++
          cloud.revision++
          for (const [name, payload] of Object.entries(documents)) {
            cloud.documents[name as keyof GatewayBase["documents"]] = {
              revision: cloud.revision,
              payload: String(payload),
            }
          }
          return Response.json({ revision: cloud.revision })
        }
        return Response.json({
          revision: cloud.revision,
          documents: Object.fromEntries(
            Object.entries(cloud.documents).filter(([, doc]) => doc.revision > since),
          ),
        })
      }),
    )
  })

  afterEach(async () => {
    gateway.enabled = false
    vi.unstubAllGlobals()
    await db.delete()
  })

  it.each([
    ["MacIntel", 5, "iPad"],
    ["iPad", 5, "iPad"],
    ["MacIntel", 0, null],
    ["iPhone", 5, null],
    ["Win32", 10, null],
  ] as const)(
    "reports the iPad hint on sync for %s with %i touch points",
    async (platform, maxTouchPoints, hint) => {
      vi.stubGlobal("navigator", { platform, maxTouchPoints })
      await download(device.origin, device.session!.token, 0)
      const [input] = vi.mocked(fetch).mock.calls[0]!
      const url = new URL(input instanceof Request ? input.url : input)
      expect(url.searchParams.get("device")).toBe(hint)
    },
  )

  it("sends only ciphertext for an avatar and restores it solely for the right user", async () => {
    const image = "data:image/jpeg;base64,/9j/QUJD"
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: true }))
    await saveAvatar(device, image)
    const [url, init] = vi.mocked(fetch).mock.calls[0]!
    expect(url).toBe(device.origin + "/api/identity/avatar")
    const { avatar } = JSON.parse(init!.body as string)
    expect(avatar).not.toContain(image)
    const session = (id: string, payload = avatar) =>
      Response.json({ user: { id, avatar: payload } })
    const data = await (await sessionWithAvatar(device, session(device.accountId))).json()
    expect(data.user).toEqual({ id: device.accountId, image })
    const damaged = await sessionWithAvatar(device, session(device.accountId, "bad"))
    expect((await damaged.json()).user.image).toBeNull()
    expect(await (await sessionWithAvatar(device, session("another"))).json()).toBeNull()
    await expect(saveAvatar({ ...device, origin: "https://other.test" }, image)).rejects.toThrow(
      "expired",
    )
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: true }))
    await saveAvatar(device, null)
    expect(JSON.parse(vi.mocked(fetch).mock.calls[1]![1]!.body as string)).toEqual({ avatar: null })
  })

  it("requires the matching device key before uploading to a new account or host", async () => {
    await expect(syncDevice({ ...device, accountId: crypto.randomUUID() })).rejects.toThrow(
      "expired",
    )
    await expect(syncDevice({ ...device, origin: "https://other.example.org" })).rejects.toThrow(
      "expired",
    )
    await db.gatewaySyncKey.clear()
    await expect(syncDevice(device)).rejects.toThrow("expired")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("returns only the account display fields and requested history to the options page", async () => {
    await recordTranslation({ kind: "hub", source: "boat", translation: "船", target: "zh" })
    const summary = await readGatewayStatus(false)
    expect(summary).toEqual({
      signedIn: true,
      email: device.email,
      origin: device.origin,
      historyCount: 1,
      history: [],
    })
    expect((await readGatewayStatus(true)).history).toMatchObject([{ source: "boat" }])

    await db.gatewayDevice.put({ ...device, replacing: true })
    expect(await readGatewayStatus(true)).toMatchObject({ historyCount: 0, history: [] })
    await db.gatewayDevice.put({ ...device, session: undefined })
    expect(await readGatewayStatus(true)).toMatchObject({
      signedIn: false,
      historyCount: 0,
      history: [],
    })
  })

  it("schedules sync for finished and deleted conversations, not each step of a turn", async () => {
    const schedule = vi.fn<() => void>()
    const unsubscribe = onConversationChange(schedule)
    try {
      const chat = createConversationRecord("active")
      chat.messages = [
        { id: "question", role: "user", parts: [{ type: "text", text: "Weather" }] },
        { id: "reply", role: "assistant", metadata: { turn: { status: "running" } }, parts: [] },
      ]
      await writeConversation(chat)
      expect(schedule).not.toHaveBeenCalled()
      chat.messages[1]!.metadata = { turn: { status: "done" } }
      await writeConversation(chat)
      expect(schedule).toHaveBeenCalledTimes(1)
      await syncDevice(device)
      expect(await unseal(key, device.accountId, "chat", cloud.documents.chat!)).toMatchObject({
        conversations: [{ id: "active", messages: chat.messages }],
      })
      await deleteConversation(chat.id)
      expect(schedule).toHaveBeenCalledTimes(2)
      await syncDevice(device)
      expect(await unseal(key, device.accountId, "chat", cloud.documents.chat!)).toEqual({
        conversations: [],
        images: [],
      })
    } finally {
      unsubscribe()
    }
  })

  it("notifies open chats only when applying a change from another device", async () => {
    const chat = createConversationRecord("synced")
    chat.messages = [{ id: "question", role: "user", parts: [{ type: "text", text: "Hello" }] }]
    await writeConversation(chat)
    await syncDevice(device)
    expect(await storage.getItem(CHAT_REVISION_KEY)).toBeNull()

    const reply = { id: "reply", role: "assistant", parts: [{ type: "text", text: "Hi" }] }
    const updated = { ...chat, updatedAt: chat.updatedAt + 1, messages: [...chat.messages, reply] }
    cloud.documents.chat = await seal(key, device.accountId, "chat", ++cloud.revision, {
      conversations: [updated],
      images: [],
    })
    await syncDevice(device)
    expect((await readConversation(chat.id))?.messages).toEqual(updated.messages)
    const marker = await storage.getItem(CHAT_REVISION_KEY)
    expect(marker).toEqual(expect.any(String))
    await syncDevice(device)
    expect(await storage.getItem(CHAT_REVISION_KEY)).toBe(marker)

    cloud.documents.chat = await seal(key, device.accountId, "chat", ++cloud.revision, {
      conversations: [],
      images: [],
    })
    await syncDevice(device)
    expect(await readConversation(chat.id)).toBeUndefined()
    expect(await storage.getItem(CHAT_REVISION_KEY)).not.toBe(marker)
  })

  it("restores history, glossary, chat and images while keeping credentials on each device", async () => {
    const config = structuredClone(DEFAULT_CONFIG)
    const apiKey = crypto.randomUUID()
    const token = crypto.randomUUID()
    config.providersConfig.push({
      ...DEFAULT_PROVIDER_CONFIG["openai-compatible"],
      id: "custom",
      name: "Private",
      baseURL: "https://model.example/v1",
      apiKey,
      headers: { Authorization: "Bearer " + token },
    })
    await setLocalConfig(config)
    await recordTranslation({
      kind: "selection",
      source: "hello",
      translation: "你好",
      target: "zh",
    })
    await db.glossary.add({
      id: "book",
      name: "Biology",
      description: "",
      matchPatterns: [],
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await db.chatConversation.add({
      id: "room",
      title: "hello",
      createdAt: 1,
      updatedAt: 2,
      messages: [
        {
          id: "start",
          role: "user",
          parts: [
            {
              type: "data-image",
              data: { id: "pic", mediaType: "image/png", width: 1, height: 1, bytes: 3 },
            },
          ],
        },
      ],
    })
    await db.chatImage.add({
      id: "pic",
      conversationId: "room",
      mediaType: "image/png",
      createdAt: 1,
      data: new Uint8Array([1, 2, 3]),
    })
    await syncDevice(device)
    expect(JSON.stringify(cloud)).not.toContain(apiKey)
    expect(JSON.stringify(cloud)).not.toContain(token)
    expect(JSON.stringify(cloud)).not.toContain("你好")
    const decoded = await unseal(key, device.accountId, "config", cloud.documents.config!)
    expect(JSON.stringify(decoded)).not.toContain(apiKey)
    expect(JSON.stringify(decoded)).not.toContain(token)
    expect((await getLocalConfig())?.providersConfig.at(-1)).toMatchObject({ apiKey })

    await db.delete()
    await db.open()
    fakeBrowser.reset()
    await setLocalConfig(structuredClone(DEFAULT_CONFIG))
    await db.gatewayDevice.put(device)
    await db.gatewaySyncKey.put({
      id: "sync",
      accountId: device.accountId,
      origin: device.origin,
      key,
    })
    await syncDevice((await db.gatewayDevice.get("device"))!)
    const restored = (await getLocalConfig())?.providersConfig.at(-1)
    expect(restored).toMatchObject({ baseURL: "https://model.example/v1" })
    expect(restored).not.toHaveProperty("apiKey")
    expect(restored).not.toHaveProperty("headers")
    expect((await db.translationHistory.toArray())[0]?.translation).toBe("你好")
    expect((await db.glossary.get("book"))?.createdAt).toBeInstanceOf(Date)
    expect((await db.chatConversation.get("room"))?.title).toBe("hello")
    expect((await db.chatImage.get("pic"))?.data).toEqual(new Uint8Array([1, 2, 3]))
    await syncDevice(device)
    expect(writes).toBe(1)
  })

  it("keeps per-feature choices through reordering, logout and a fresh device, falling back only when unavailable", async () => {
    const model = (tier: "normal" | "advance", name: string) => ({
      tier,
      name,
      id: "private-" + (tier === "normal" ? "standard-" : "advanced-") + name.repeat(24),
      vendor: "test",
      available: true,
      reasoning: { levels: [], default: null },
      inputs: ["text" as const],
      modelRevision: name,
    })
    const one = model("normal", "a")
    const two = model("normal", "b")
    const three = model("advance", "c")
    const first = getBuiltInAiProviderId(one.id)
    const second = getBuiltInAiProviderId(two.id)
    const third = getBuiltInAiProviderId(three.id)
    expect(isGatewayModel(second)).toBe(true)
    expect(isGatewayModel(third)).toBe(true)
    expect(isGatewayModel(getBuiltInAiProviderId("other"))).toBe(false)
    device.managed = true
    device.advanced = true
    await storeHostedAiModels([one, two, three])
    await syncDevice(device)
    const current = (await getLocalConfig())!
    expect(current.pageTranslation.providerId).toBe(first)
    current.pageTranslation.providerId = second
    current.chat.providerId = third
    await setLocalConfig(current)
    await syncDevice(device)
    await storeHostedAiModels([two, one, three])
    await setLocalConfig(guestTranslators(current))
    await syncDevice({ ...device, afterLogout: true })
    expect((await getLocalConfig())?.selectionToolbar.features.translate.providerId).toBe(first)
    expect((await getLocalConfig())?.pageTranslation.providerId).toBe(second)
    await db.gatewayBase.clear()
    await setLocalConfig(structuredClone(DEFAULT_CONFIG))
    await syncDevice(device)
    expect((await getLocalConfig())?.pageTranslation.providerId).toBe(second)
    expect((await getLocalConfig())?.chat.providerId).toBe(third)
    expect(writes).toBe(2)
    await storeHostedAiModels([one, three])
    await syncDevice(device)
    expect((await getLocalConfig())?.pageTranslation.providerId).toBe(first)
    expect((await getLocalConfig())?.chat.providerId).toBe(third)
    await syncDevice({ ...device, advanced: false })
    expect((await getLocalConfig())?.chat.providerId).toBe(first)
  })

  it("upgrades old encrypted settings, removing credentials and migrating feature choices only once", async () => {
    await syncDevice(device)
    const oldConfig = structuredClone(DEFAULT_CONFIG)
    const credential = crypto.randomUUID()
    const oldProvider = {
      ...DEFAULT_PROVIDER_CONFIG.openai,
      id: "test-custom",
      apiKey: credential,
      providerOptions: { token: credential },
      headers: { "x-api-key": credential },
      baseURL: "https://model.example/v1?token=" + credential,
    }
    oldConfig.providersConfig.push(oldProvider)
    oldConfig.chat.providerId = oldProvider.id
    oldConfig.betaExperience.cloudSync = true
    await setLocalConfig(oldConfig)
    cloud.documents.config = await seal(key, device.accountId, "config", ++cloud.revision, {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      config: oldConfig,
    })
    await db.gatewayBase.put(cloud)
    device.managed = true
    await syncDevice(device)
    const clean = await unseal(key, device.accountId, "config", cloud.documents.config)
    expect(JSON.stringify(clean)).not.toContain(credential)
    expect(clean).toMatchObject({ managed: true })
    const current = (await getLocalConfig())!
    expect(current.providersConfig.at(-1)).toMatchObject(oldProvider)
    expect(current.betaExperience.cloudSync).toBe(false)
    const standard = getBuiltInAiProviderId("private-standard")
    expect(current.chat.providerId).toBe(standard)
    expect(current.pageTranslation.providerId).toBe(standard)
    expect(current.selectionToolbar.features.translate.providerId).toBe(standard)
    expect(current.inputTranslation.providerId).toBe(standard)
    expect(current.videoSubtitles.providerId).toBe(standard)
    expect(current.selectionToolbar.noteSuggestion.providerId).toBe(standard)
    expect(current.selectionToolbar.builtInActions.dictionary.providerId).toBe(standard)
    await setLocalConfig(guestTranslators(current))
    await syncDevice({ ...device, afterLogout: true })
    expect((await getLocalConfig())?.pageTranslation.providerId).toBe(standard)
    expect(writes).toBe(2)
    current.pageTranslation.providerId = GOOGLE_TRANSLATE_PROVIDER_ID
    await setLocalConfig(current)
    await syncDevice(device)
    await syncDevice(device)
    expect((await getLocalConfig())?.pageTranslation.providerId).toBe(GOOGLE_TRANSLATE_PROVIDER_ID)
    expect(writes).toBe(3)
  })

  it("retries a stale revision, avoids overwriting an offline edit and uploads only changes", async () => {
    await syncDevice(device)
    const first = cloud.documents.config
    await recordTranslation({ kind: "hub", source: "book", translation: "书", target: "zh" })
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"))
    await expect(syncDevice(device)).rejects.toThrow("offline")
    expect((await db.gatewayBase.get("base"))?.revision).toBe(1)
    const original = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch)
      .mockImplementationOnce(original)
      .mockResolvedValueOnce(Response.json({}, { status: 409 }))
    await syncDevice(device)
    expect(writes).toBe(2)
    expect(cloud.documents.config).toEqual(first)
    expect(cloud.documents.history?.revision).toBe(2)
    expect(await db.translationHistory.count()).toBe(1)
  })

  it("keeps signed-out chats for recovery while hiding them from a guest", async () => {
    gateway.enabled = true
    const chat = createConversationRecord("mine")
    chat.messages = [
      { id: "reply", role: "assistant", metadata: { turn: { status: "waiting" } }, parts: [] },
    ]
    await writeConversation(chat)
    await storage.setItem(sidePanelChatKey(1), chat.id)
    await storage.setItem(sidePanelChatKey(2), chat.id)
    await storage.setItem("session:other", 123)
    await db.gatewayDevice.put({ ...device, session: undefined, signedOutChatIds: [chat.id] })
    await forgetWindowConversations()
    expect(await storage.getItem(sidePanelChatKey(1))).toBeNull()
    expect(await storage.getItem(sidePanelChatKey(2))).toBeNull()
    expect(await storage.getItem("session:other")).toBe(123)
    expect(await readConversation(chat.id)).toBeUndefined()
    expect(await listConversations()).toEqual([])
    expect(await countWaitingConversations()).toBe(0)
    await expect(writeConversation(chat)).rejects.toThrow("signed out")
    await deleteConversation(chat.id)
    await writeConversation({ ...chat, id: "guest" })
    expect(await listConversations()).toMatchObject([{ id: "guest" }])
    await db.gatewayDevice.put(device)
    expect(await readConversation(chat.id)).toMatchObject(chat)
    expect(await countWaitingConversations()).toBe(2)
  })

  it.each([
    { concurrent: false, expected: "ja" },
    { concurrent: true, expected: "ko" },
  ])(
    "rolls back only the failed account's config write (concurrent edit: $concurrent)",
    async ({ concurrent, expected }) => {
      const previous = { ...device, session: undefined }
      await setLocalConfig({ ...DEFAULT_CONFIG, uiLanguage: "ja" })
      const saved = await getLocalConfig()
      await db.gatewayDevice.put(previous)
      await db.gatewaySyncKey.clear()
      const next = { ...device, replacing: true, accountId: crypto.randomUUID() }
      const newKey = await deriveKey(crypto.randomUUID(), next.accountId)
      const write = vi.spyOn(db.gatewayDevice, "put").mockImplementationOnce(() => {
        const edit = concurrent
          ? setLocalConfig({ ...DEFAULT_CONFIG, uiLanguage: "ko" })
          : undefined
        return Dexie.Promise.resolve(Dexie.waitFor(edit)).then(() => {
          throw new Error("storage full")
        })
      })
      try {
        await expect(replaceAccount(next, newKey)).rejects.toThrow("storage full")
        expect(await db.gatewayDevice.get("device")).toEqual(previous)
        expect(await db.gatewaySyncKey.count()).toBe(0)
        expect(await getLocalConfig()).toEqual({ ...saved, uiLanguage: expected })
      } finally {
        write.mockRestore()
      }
    },
  )

  it("keeps a committed new session if notifying glossary readers fails", async () => {
    await db.glossary.add({
      id: "old",
      name: "Travel",
      description: "",
      matchPatterns: [],
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const next = { ...device, replacing: true, accountId: crypto.randomUUID() }
    const newKey = await deriveKey(crypto.randomUUID(), next.accountId)
    const notify = vi
      .spyOn(glossary, "bumpGlossaryRevision")
      .mockRejectedValueOnce(new Error("storage full"))
    try {
      const connected = await replaceAccount(next, newKey)
      expect(notify).toHaveBeenCalledOnce()
      expect(await db.gatewayDevice.get("device")).toEqual(connected)
      expect(await db.glossary.count()).toBe(0)
    } finally {
      notify.mockRestore()
    }
  })

  it("publishes the new account only after its download succeeds, including draft cleanup", async () => {
    await recordTranslation({ kind: "page", source: "private", translation: "隐私", target: "zh" })
    await db.chatImage.put({
      id: "draft",
      conversationId: "draft",
      createdAt: 1,
      mediaType: "image/png",
      data: new Uint8Array([1]),
    })
    const previous = { ...device, session: undefined }
    await db.gatewayDevice.put(previous)
    await db.gatewaySyncKey.clear()
    const next = { ...device, replacing: true, accountId: crypto.randomUUID() }
    const replacementKey = await deriveKey(crypto.randomUUID(), next.accountId)
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"))
    await expect(replaceAccount(next, replacementKey)).rejects.toThrow("offline")
    expect(await db.gatewayDevice.get("device")).toEqual(previous)
    expect(await db.gatewaySyncKey.count()).toBe(0)
    expect(await db.translationHistory.count()).toBe(1)
    expect(await db.chatImage.count()).toBe(1)
    const connected = await replaceAccount(next, replacementKey)
    expect(connected.replacing).toBe(false)
    expect(await db.gatewayDevice.get("device")).toEqual(connected)
    expect((await db.gatewaySyncKey.get("sync"))?.accountId).toBe(next.accountId)
    expect(await db.translationHistory.count()).toBe(0)
    expect(await db.chatImage.count()).toBe(0)
    expect(writes).toBe(0)
  })

  it("does not transfer the previous user's data when switching accounts", async () => {
    await recordTranslation({ kind: "page", source: "private", translation: "隐私", target: "zh" })
    await setLocalConfig({ ...DEFAULT_CONFIG, uiLanguage: "ja" })
    await syncDevice({ ...device, replacing: true })
    expect((await getLocalConfig())?.uiLanguage).toBe(DEFAULT_CONFIG.uiLanguage)
    expect(await db.translationHistory.count()).toBe(0)
    await db.gatewayDevice.clear()
    expect(
      await recordTranslation({ kind: "page", source: "test", translation: "测试", target: "zh" }),
    ).toBe(false)
  })

  it("stops on incomplete remote state, a revoked session and a rolled back revision", async () => {
    await syncDevice(device)
    const stats = { revision: 2, documents: {} }
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(stats))
    await expect(syncDevice(device)).rejects.toThrow("unreadable")
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({}, { status: 401 }))
    await expect(syncDevice(device)).rejects.toThrow("expired")
    await expect(download(device.origin, device.session!.token, 2)).rejects.toThrow("unreadable")
    expect(writes).toBe(1)
  })
})
