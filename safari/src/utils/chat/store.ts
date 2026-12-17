import type { ChatConversationSummary } from "./types"
import type ChatConversation from "@/utils/db/dexie/tables/chat-conversation"
import { PRIVATE_GATEWAY } from "@/env/private"
import { db } from "@/utils/db/dexie/db"
import { deleteChatImages } from "./image-store"
import { lastTurnOf } from "./types"

/** The most conversations kept; the oldest go when a new one is saved past it. */
export const KEPT_CONVERSATIONS = 100

// Chat writes and the private sync scheduler share the extension background.
// Remote snapshots bypass this store so restoring a conversation won't echo it.
const conversationChanges = new EventTarget()

export function onConversationChange(listener: () => void) {
  conversationChanges.addEventListener("change", listener)
  return () => conversationChanges.removeEventListener("change", listener)
}

export type ChatConversationRecord = Pick<
  ChatConversation,
  "id" | "title" | "createdAt" | "updatedAt" | "messages"
>

export function createConversationRecord(id: string, now = Date.now()): ChatConversationRecord {
  return { id, title: "", createdAt: now, updatedAt: now, messages: [] }
}

// Keep unsynced conversations for the owner to recover on re-login. A guest
// can still start new conversations without opening one of the owner's.
async function hiddenConversations() {
  if (!PRIVATE_GATEWAY) return undefined
  const device = await db.gatewayDevice.get("device")
  if (!device || (device.session && !device.replacing && device.session.expiresAt > Date.now()))
    return undefined
  return new Set(
    device.signedOutChatIds ?? (await db.chatConversation.toCollection().primaryKeys()),
  )
}

export async function readConversation(id: string): Promise<ChatConversationRecord | undefined> {
  if ((await hiddenConversations())?.has(id)) return undefined
  return await db.chatConversation.get(id)
}

export async function writeConversation(record: ChatConversationRecord): Promise<void> {
  const { id, title, createdAt, updatedAt, messages } = record
  if ((await hiddenConversations())?.has(id)) throw new Error("Conversation is signed out")
  const status = lastTurnOf(messages)?.status
  await db.chatConversation.put({
    id,
    title,
    createdAt,
    updatedAt,
    messages,
    ...(status === "waiting" && { waitingSince: updatedAt }),
  })
  if (status !== "running") conversationChanges.dispatchEvent(new Event("change"))
}

/** Lets go of a conversation, and of the images attached in it. */
export async function deleteConversation(id: string): Promise<void> {
  if ((await hiddenConversations())?.has(id)) return
  await db.chatConversation.delete(id)
  conversationChanges.dispatchEvent(new Event("change"))
  await deleteChatImages([id])
}

async function newestConversations() {
  const hidden = await hiddenConversations()
  const query = db.chatConversation.orderBy("updatedAt").reverse()
  return hidden ? query.filter((row) => !hidden.has(row.id)) : query
}

/** The conversations that have a message, newest first. */
export async function listConversations(limit = 50): Promise<ChatConversationSummary[]> {
  const records = await (await newestConversations()).limit(limit).toArray()
  return records
    .filter((record) => record.messages.length > 0)
    .map(({ id, title, updatedAt, waitingSince }) => ({
      id,
      title,
      updatedAt,
      waiting: waitingSince !== undefined,
    }))
}

/** How many conversations have calls that wait for the user. */
export async function countWaitingConversations(): Promise<number> {
  const hidden = await hiddenConversations()
  const query = db.chatConversation.where("waitingSince").above(0)
  if (hidden) query.filter((row) => !hidden.has(row.id))
  return await query.count()
}

export async function pruneConversations(): Promise<void> {
  const stale = await (await newestConversations()).offset(KEPT_CONVERSATIONS).primaryKeys()
  if (stale.length === 0) return
  await db.chatConversation.bulkDelete(stale)
  await deleteChatImages(stale)
}
