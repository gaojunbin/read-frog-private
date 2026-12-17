import type { Snapshot } from "./documents"
import type {
  GatewayBase,
  GatewayDevice,
  GatewayStatus,
  GatewaySyncKey,
  TranslationResult,
} from "./types"
import { dequal } from "dequal"
import { storage } from "#imports"
import { addBackup } from "@/utils/backup/storage"
import { base64ToBytes, bytesToBase64 } from "@/utils/base64"
import { imageIdsOf } from "@/utils/chat/image-store"
import { getLocalConfig, setLocalConfig } from "@/utils/config/storage"
import { EXTENSION_VERSION } from "@/utils/constants/app"
import { getRandomUUID } from "@/utils/crypto-polyfill"
import { db } from "@/utils/db/dexie/db"
import { bumpGlossaryRevision } from "@/utils/glossary/repository"
import { readLocalGlossary, toStoredTerm } from "@/utils/glossary/sync/local-store"
import { createLogger } from "@/utils/logging/logger"
import { HISTORY_LIMIT } from "./documents"
import { CHAT_REVISION_KEY, GatewayError, RevisionChanged } from "./types"

const log = createLogger("gateway/local")

export async function readDeviceKey({ accountId, origin }: GatewayDevice) {
  const saved = await db.gatewaySyncKey.get("sync")
  if (!saved || saved.accountId !== accountId || saved.origin !== origin) {
    throw new GatewayError("expired")
  }
  return saved.key
}

export function readGatewayStatus(includeHistory: boolean): Promise<GatewayStatus> {
  return db.transaction("r", db.gatewayDevice, db.translationHistory, async () => {
    const device = await db.gatewayDevice.get("device")
    const signedIn = !!device?.session
    const canReadHistory = signedIn && !device?.replacing
    const history =
      canReadHistory && includeHistory
        ? await db.translationHistory.orderBy("createdAt").reverse().toArray()
        : []
    return {
      signedIn,
      origin: device?.origin,
      email: device?.email,
      issue: device?.issue,
      syncedAt: device?.syncedAt,
      historyCount:
        canReadHistory && !includeHistory ? await db.translationHistory.count() : history.length,
      history,
    }
  })
}

export async function recordTranslation(result: TranslationResult) {
  if (!result.source || !result.translation) return false
  return db.transaction("rw", db.gatewayDevice, db.translationHistory, async () => {
    const device = await db.gatewayDevice.get("device")
    if (!device?.session || device.replacing || device.session.expiresAt <= Date.now()) return false
    await db.translationHistory.add({
      id: getRandomUUID(),
      createdAt: Date.now(),
      kind: result.kind,
      target: result.target,
      source: result.source.slice(0, 2048),
      translation: result.translation.slice(0, 2048),
    })
    await db.translationHistory.orderBy("createdAt").reverse().offset(HISTORY_LIMIT).delete()
    return true
  })
}

function compareId(a: { id: string }, b: { id: string }) {
  return a.id.localeCompare(b.id, "en")
}

// IndexedDB returns primary-key order, while the merge orders by recency.
export function normalize(snapshot: Snapshot): Snapshot {
  const { history, chat, glossary } = snapshot
  return {
    config: snapshot.config,
    history: history.toSorted(compareId),
    chat: {
      conversations: chat.conversations.toSorted(compareId),
      images: chat.images.toSorted(compareId),
    },
    glossary: {
      glossaries: glossary.glossaries.map((row) => ({ ...row })).sort(compareId),
      terms: glossary.terms.map((row) => ({ ...row })).sort(compareId),
    },
  }
}

async function readChat(): Promise<Snapshot["chat"]> {
  const conversations = await db.chatConversation.toArray()
  const ids = conversations.flatMap((row) => imageIdsOf(row.messages))
  const images = await db.chatImage.bulkGet([...new Set(ids)])
  return {
    conversations: JSON.parse(JSON.stringify(conversations)),
    images: images.flatMap((row) => {
      if (!row) return []
      const { id, conversationId, createdAt, mediaType, data } = row
      return [{ id, conversationId, createdAt, mediaType, data: bytesToBase64(data) }]
    }),
  }
}

async function readData() {
  const [history, chat, glossary] = await Promise.all([
    db.translationHistory.toArray(),
    readChat(),
    readLocalGlossary(),
  ])
  return { history, chat, glossary }
}

function dataTables() {
  return [db.translationHistory, db.chatImage, db.chatConversation, db.glossary, db.glossaryTerm]
}

export async function readSnapshot(): Promise<Snapshot> {
  const config = await getLocalConfig()
  if (!config) throw new GatewayError("failed")
  const data = await db.transaction("r", dataTables(), readData)
  return normalize({ config, ...data })
}

export async function applySnapshot(
  device: GatewayDevice,
  before: Snapshot,
  after: Snapshot,
  base: GatewayBase,
  replacementKey?: GatewaySyncKey,
) {
  const configChanged = !dequal(before.config, after.config)
  const historyChanged = !dequal(before.history, after.history)
  const chatChanged = device.replacing || !dequal(before.chat, after.chat)
  const glossaryChanged = !dequal(before.glossary, after.glossary)

  const synced = {
    ...device,
    syncedAt: Date.now(),
    issue: undefined,
    replacing: false,
    afterLogout: false,
  }
  async function saveData() {
    if (historyChanged || chatChanged || glossaryChanged) {
      const current = normalize({ config: before.config, ...(await readData()) })
      if (
        (historyChanged && !dequal(current.history, before.history)) ||
        (chatChanged && !dequal(current.chat, before.chat)) ||
        (glossaryChanged && !dequal(current.glossary, before.glossary))
      ) {
        throw new RevisionChanged()
      }
    }
    if (historyChanged) {
      await db.translationHistory.clear()
      await db.translationHistory.bulkPut(after.history)
    }
    if (chatChanged) {
      await db.chatConversation.clear()
      await db.chatConversation.bulkPut(after.chat.conversations)
      // Draft images belong to the outgoing account as well.
      if (device.replacing) await db.chatImage.clear()
      else await db.chatImage.bulkDelete(before.chat.images.map((row) => row.id))
      await db.chatImage.bulkPut(
        after.chat.images.map((row) => ({ ...row, data: base64ToBytes(row.data) })),
      )
    }
    if (glossaryChanged) {
      await db.glossary.clear()
      await db.glossaryTerm.clear()
      await db.glossary.bulkPut([...after.glossary.glossaries])
      await db.glossaryTerm.bulkPut(after.glossary.terms.map(toStoredTerm))
    }
    await db.gatewayBase.put(base)
    if (replacementKey) await db.gatewaySyncKey.put(replacementKey)
    await db.gatewayDevice.put(synced)
  }

  if (configChanged) {
    if (!device.syncedAt) await addBackup(before.config, EXTENSION_VERSION)
    if (!dequal(before.config, await getLocalConfig())) throw new RevisionChanged()
  }
  const tables = [...dataTables(), db.gatewayBase, db.gatewayDevice]
  try {
    if (configChanged) await setLocalConfig(after.config, { ownWrite: true })
    await db.transaction("rw", replacementKey ? [...tables, db.gatewaySyncKey] : tables, saveData)
  } catch (error) {
    // Browser storage is outside IndexedDB. Undo only our write, never an
    // edit another settings page made while this transaction was running.
    if (configChanged && dequal(await getLocalConfig(), after.config)) {
      await setLocalConfig(before.config, { ownWrite: true })
    }
    throw error
  }

  // The account and key are committed. Failing a cache notification here
  // would make the login handler revoke that new session.
  if (glossaryChanged) {
    await bumpGlossaryRevision().catch((error) => log.warn("Glossary refresh failed", { error }))
  }
  if (chatChanged && !device.replacing) {
    await storage
      .setItem(CHAT_REVISION_KEY, getRandomUUID())
      .catch((error) => log.warn("Chat refresh failed", { error }))
  }
  return synced
}
