import type { GatewayBase, GatewayDevice, GatewaySession, DocumentName } from "./types"
import { dequal } from "dequal"
import { db } from "@/utils/db/dexie/db"
import { download, upload } from "./client"
import { decryptSnapshot, serialize } from "./documents"
import { seal } from "./encryption"
import { applySnapshot, normalize, readSnapshot } from "./local"
import { mergeSnapshots } from "./merge"
import { DOCUMENT_NAMES, GatewayError, RevisionChanged } from "./types"

async function syncOnce(
  device: GatewayDevice,
  session: GatewaySession,
  prefer?: "local" | "remote",
) {
  const { accountId, origin } = device
  const { key, token } = session
  const stored = await db.gatewayBase.get("base")
  const base: GatewayBase =
    stored?.accountId === accountId && !device.replacing
      ? stored
      : { id: "base", revision: 0, documents: {}, accountId }
  const changes = await download(origin, token, base.revision)
  const incoming: GatewayBase = {
    ...base,
    revision: changes.revision,
    documents: { ...base.documents, ...changes.documents },
  }
  const previous = await decryptSnapshot(key, base)
  const remote =
    changes.revision === base.revision ? previous : await decryptSnapshot(key, incoming)
  const local = await readSnapshot()
  const next = device.replacing
    ? remote
    : !changes.revision
      ? local
      : normalize(mergeSnapshots(previous, local, remote, !base.revision, prefer))

  const documents: Partial<Record<DocumentName, string>> = {}
  for (const name of DOCUMENT_NAMES) {
    if (changes.revision && dequal(remote[name], next[name])) continue
    const document = await seal(key, accountId, name, changes.revision + 1, serialize(next, name))
    incoming.documents[name] = document
    documents[name] = document.payload
  }
  if (Object.keys(documents).length) {
    await upload(origin, token, changes.revision, documents)
    incoming.revision++
  }
  await applySnapshot(device, local, next, incoming)
}

export async function syncDevice(device: GatewayDevice, prefer?: "local" | "remote") {
  const { session } = device
  if (!session || session.expiresAt <= Date.now()) throw new GatewayError("expired")
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await syncOnce(device, session, prefer)
      return
    } catch (error) {
      if (!(error instanceof RevisionChanged)) throw error
    }
  }
  throw new GatewayError("busy")
}
