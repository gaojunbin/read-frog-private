import type { DocumentName, EncryptedDocument } from "./types"
import { base64ToBytes, bytesToBase64 } from "@/utils/base64"
import { GatewayError } from "./types"

const encoder = new TextEncoder()

export async function importSyncKey(encoded: string | undefined) {
  if (!encoded || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) throw new GatewayError("googleKey")
  const bytes = base64ToBytes(encoded)
  try {
    return await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"])
  } finally {
    bytes.fill(0)
  }
}

export async function deriveKey(password: string, accountId: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveKey",
  ])
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: 600_000,
      salt: encoder.encode(`readfrog-sync-v1:${accountId}`),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )
}

function algorithm(
  iv: Uint8Array<ArrayBuffer>,
  accountId: string,
  name: DocumentName,
  revision: number,
) {
  return {
    name: "AES-GCM",
    iv,
    additionalData: encoder.encode(`readfrog-sync-v1:${accountId}:${name}:${revision}`),
  }
}

export async function seal(
  key: CryptoKey,
  accountId: string,
  name: DocumentName,
  revision: number,
  value: unknown,
): Promise<EncryptedDocument> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const content = new Blob([JSON.stringify(value)])
    .stream()
    .pipeThrough(new CompressionStream("gzip"))
  const encrypted = await crypto.subtle.encrypt(
    algorithm(iv, accountId, name, revision),
    key,
    await new Response(content).arrayBuffer(),
  )
  const bytes = new Uint8Array(iv.byteLength + encrypted.byteLength)
  bytes.set(iv)
  bytes.set(new Uint8Array(encrypted), iv.byteLength)
  return { revision, payload: bytesToBase64(bytes) }
}

export async function unseal(
  key: CryptoKey,
  accountId: string,
  name: DocumentName,
  document: EncryptedDocument,
): Promise<unknown> {
  try {
    const bytes = base64ToBytes(document.payload)
    const compressed = await crypto.subtle.decrypt(
      algorithm(bytes.subarray(0, 12), accountId, name, document.revision),
      key,
      bytes.subarray(12),
    )
    const content = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"))
    return await new Response(content).json()
  } catch {
    throw new GatewayError("unreadable")
  }
}
