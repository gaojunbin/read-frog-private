import type { Snapshot } from "./documents"
import type { Config } from "@/types/config/config"
import { dequal } from "dequal"
import { imageIdsOf } from "@/utils/chat/image-store"
import { KEPT_CONVERSATIONS } from "@/utils/chat/store"
import { mergeGlossaryDocuments } from "@/utils/glossary/sync/merge-document"
import { applyResolutions, detectConflicts } from "@/utils/google-drive/conflict-merge"
import { HISTORY_LIMIT } from "./documents"
import { GatewayError } from "./types"

function mergeConfig(base: Config, local: Config, remote: Config, prefer?: "local" | "remote") {
  if (dequal(base, remote) || dequal(local, remote)) return local
  if (dequal(base, local)) return remote
  const diff = detectConflicts(base, local, remote)
  const resolutions: Record<string, "local" | "remote"> = {}
  for (const field of diff.conflicts) {
    const localChanged = !dequal(field.baseValue, field.localValue)
    const remoteChanged = !dequal(field.baseValue, field.remoteValue)
    if (localChanged && remoteChanged && !prefer) throw new GatewayError("conflict")
    resolutions[field.path.join(".")] =
      localChanged && remoteChanged ? prefer! : localChanged ? "local" : "remote"
  }
  const { config, validationError } = applyResolutions(diff, resolutions)
  if (!config || validationError) throw new GatewayError("unreadable")
  return config
}

function mergeRows<T extends { id: string }>(
  base: T[],
  local: T[],
  remote: T[],
  time: (row: T) => number,
  limit: number,
): T[] {
  const before = new Map(base.map((row) => [row.id, row]))
  const here = new Map(local.map((row) => [row.id, row]))
  const there = new Map(remote.map((row) => [row.id, row]))
  const rows: T[] = []
  for (const id of new Set([...here.keys(), ...there.keys()])) {
    const a = here.get(id)
    const b = there.get(id)
    if (a && b) {
      rows.push(time(a) > time(b) ? a : b)
    } else {
      // A missing row is a deletion only if both devices previously had it.
      const survivor = (a ?? b)!
      if (!dequal(before.get(id), survivor)) rows.push(survivor)
    }
  }
  return rows.sort((a, b) => time(b) - time(a) || a.id.localeCompare(b.id)).slice(0, limit)
}

export function mergeSnapshots(
  base: Snapshot,
  local: Snapshot,
  remote: Snapshot,
  first: boolean,
  prefer?: "local" | "remote",
): Snapshot {
  const config = first
    ? remote.config
    : mergeConfig(base.config, local.config, remote.config, prefer)
  const history = mergeRows(
    base.history,
    local.history,
    remote.history,
    (row) => row.createdAt,
    HISTORY_LIMIT,
  )
  const conversations = mergeRows(
    base.chat.conversations,
    local.chat.conversations,
    remote.chat.conversations,
    (row) => row.updatedAt,
    KEPT_CONVERSATIONS,
  )
  const referenced = new Set(conversations.flatMap((row) => imageIdsOf(row.messages)))
  const byId = new Map([...local.chat.images, ...remote.chat.images].map((row) => [row.id, row]))
  const images = [...byId.values()]
    .filter((row) => referenced.has(row.id))
    .sort((a, b) => a.id.localeCompare(b.id))
  const result = mergeGlossaryDocuments({
    base: base.glossary,
    local: local.glossary,
    remote: remote.glossary,
  })
  if (!result.ok) throw new GatewayError("large")
  const { glossaries, terms } = result.merge
  return { config, history, chat: { conversations, images }, glossary: { glossaries, terms } }
}
