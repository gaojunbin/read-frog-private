import type { DocumentName, GatewayBase, TranslationEntry } from "./types"
import type { Config } from "@/types/config/config"
import type { ChatUIMessage } from "@/utils/chat/types"
import type { GlossarySnapshot } from "@/utils/glossary/sync/merge-document"
import { z } from "zod"
import { migrateConfigWithRepairs } from "@/utils/config/migration"
import { CONFIG_SCHEMA_VERSION, DEFAULT_CONFIG } from "@/utils/constants/config"
import { buildGlossaryDocument, readGlossaryDocument } from "@/utils/glossary/sync/document"
import { checkGlossaryCaps } from "@/utils/glossary/sync/local-store"
import { unseal } from "./encryption"
import { portableConfig } from "./providers"
import { GatewayError } from "./types"

export const HISTORY_LIMIT = 500

const historySchema = z
  .array(
    z.object({
      id: z.string(),
      createdAt: z.number(),
      source: z.string(),
      translation: z.string(),
      target: z.string(),
      kind: z.enum(["page", "selection", "hub"]),
    }),
  )
  .max(HISTORY_LIMIT)

const chatSchema = z.object({
  conversations: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      createdAt: z.number(),
      updatedAt: z.number(),
      waitingSince: z.number().optional(),
      messages: z.array(
        z.custom<ChatUIMessage>(
          (message) =>
            !!message &&
            typeof message === "object" &&
            "parts" in message &&
            Array.isArray(message.parts),
        ),
      ),
    }),
  ),
  images: z.array(
    z.object({
      id: z.string(),
      conversationId: z.string(),
      mediaType: z.string(),
      createdAt: z.number(),
      data: z.string(),
    }),
  ),
})

export interface Snapshot {
  config: Config
  managed?: boolean
  history: TranslationEntry[]
  chat: z.infer<typeof chatSchema>
  glossary: GlossarySnapshot
}

export function emptySnapshot(): Snapshot {
  return {
    config: DEFAULT_CONFIG,
    history: [],
    chat: { conversations: [], images: [] },
    glossary: { glossaries: [], terms: [] },
  }
}

export function serialize(snapshot: Snapshot, name: DocumentName) {
  if (name === "config")
    return {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      config: portableConfig(snapshot.config),
      managed: !!snapshot.managed,
    }
  if (name === "glossary") return buildGlossaryDocument(snapshot.glossary)
  return snapshot[name]
}

export async function decryptSnapshot(key: CryptoKey, base: GatewayBase): Promise<Snapshot> {
  if (!base.revision) return emptySnapshot()
  async function read(name: DocumentName) {
    const document = base.documents[name]
    if (!document) throw new GatewayError("unreadable")
    return unseal(key, base.accountId, name, document)
  }

  try {
    const config = z
      .object({
        schemaVersion: z.number().int().positive(),
        config: z.unknown(),
        managed: z.boolean().optional(),
      })
      .parse(await read("config"))
    const migrated = await migrateConfigWithRepairs(config.config, config.schemaVersion)
    const glossary = readGlossaryDocument(await read("glossary"))
    if (!glossary.ok || migrated.repairs.length) throw new GatewayError("unreadable")
    if (checkGlossaryCaps(glossary.document)) throw new GatewayError("large")
    return {
      config: migrated.config,
      managed: config.managed,
      history: historySchema.parse(await read("history")),
      chat: chatSchema.parse(await read("chat")),
      glossary: { glossaries: glossary.document.glossaries, terms: glossary.document.terms },
    }
  } catch (error) {
    if (error instanceof GatewayError) throw error
    throw new GatewayError("unreadable")
  }
}
