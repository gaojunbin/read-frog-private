import type { GatewayBase, GatewayDevice, GatewaySyncKey, DocumentName } from "./types"
import { dequal } from "dequal"
import { db } from "@/utils/db/dexie/db"
import { download, upload } from "./client"
import { decryptSnapshot, serialize } from "./documents"
import { seal } from "./encryption"
import { applySnapshot, normalize, readSnapshot } from "./local"
import { mergeSnapshots } from "./merge"
import {
  portableConfig,
  restoreAfterLogout,
  selectGatewayModels,
  withDeviceCredentials,
} from "./providers"
import { DOCUMENT_NAMES, GatewayError, RevisionChanged } from "./types"

// A failed download must leave the old, signed-out device intact. The new
// session and key become available together with the new account's data.
export async function replaceAccount(device: GatewayDevice, key: CryptoKey) {
  if (!device.session || !device.replacing) throw new GatewayError("failed")
  const { origin, accountId, session } = device
  const incoming: GatewayBase = {
    id: "base",
    accountId,
    ...(await download(origin, session.token, 0)),
  }
  const remote = await decryptSnapshot(key, incoming)
  const saved: GatewaySyncKey = { id: "sync", accountId, origin, key }
  const before = await readSnapshot()
  return applySnapshot(
    device,
    before,
    { ...remote, config: portableConfig(remote.config) },
    incoming,
    saved,
  )
}

async function syncOnce(
  device: GatewayDevice,
  token: string,
  key: CryptoKey,
  prefer?: "local" | "remote",
) {
  const { accountId, origin } = device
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
  const prior = await decryptSnapshot(key, base)
  const received = changes.revision === base.revision ? prior : await decryptSnapshot(key, incoming)
  const before = await readSnapshot()
  const previous = { ...prior, config: portableConfig(prior.config) }
  const remote = { ...received, config: portableConfig(received.config) }
  const local = { ...before, config: portableConfig(before.config) }
  if (device.afterLogout && base.revision) {
    local.config = restoreAfterLogout(local.config, previous.config)
  }
  const next = device.replacing
    ? { ...remote }
    : !changes.revision
      ? local
      : normalize(mergeSnapshots(previous, local, remote, !base.revision, prefer))
  next.managed = received.managed || !!device.managed
  if (device.managed) {
    next.config = selectGatewayModels(next.config, !received.managed, !!device.advanced)
  }

  const documents: Partial<Record<DocumentName, string>> = {}
  for (const name of DOCUMENT_NAMES) {
    // Rewrite legacy documents even when the only change is removal of credentials.
    const migrated = name === "config" && next.managed !== received.managed
    if (!migrated && changes.revision && dequal(received[name], next[name])) continue
    const document = await seal(key, accountId, name, changes.revision + 1, serialize(next, name))
    incoming.documents[name] = document
    documents[name] = document.payload
  }
  if (Object.keys(documents).length) {
    await upload(origin, token, changes.revision, documents)
    incoming.revision++
  }
  if (!device.replacing) next.config = withDeviceCredentials(next.config, before.config)
  await applySnapshot(device, before, next, incoming)
}

export async function syncDevice(device: GatewayDevice, prefer?: "local" | "remote") {
  const { session } = device
  if (!session || session.expiresAt <= Date.now()) throw new GatewayError("expired")
  const saved = await db.gatewaySyncKey.get("sync")
  if (!saved || saved.accountId !== device.accountId || saved.origin !== device.origin) {
    throw new GatewayError("expired")
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await syncOnce(device, session.token, saved.key, prefer)
      return
    } catch (error) {
      if (!(error instanceof RevisionChanged)) throw error
    }
  }
  throw new GatewayError("busy")
}
