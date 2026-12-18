import { createCipheriv, createDecipheriv, pbkdf2, randomBytes } from "node:crypto"
import { promisify } from "node:util"
import { HttpError } from "./errors.js"

const derive = promisify(pbkdf2)
const passwordContext = id => "readfrog-password-v1:" + id

export function wrapKey(secret, key, context) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", secret, iv)
  cipher.setAAD(Buffer.from(context))
  return Buffer.concat([iv, cipher.update(key), cipher.final(), cipher.getAuthTag()])
}

export function unwrapKey(secret, wrappedKey, context, error) {
  try {
    const cipher = createDecipheriv("aes-256-gcm", secret, wrappedKey.subarray(0, 12))
    cipher.setAAD(Buffer.from(context))
    cipher.setAuthTag(wrappedKey.subarray(-16))
    return Buffer.concat([cipher.update(wrappedKey.subarray(12, -16)), cipher.final()])
  } catch {
    throw new HttpError(409, error)
  }
}

// Only the envelope changes. Old snapshots, Google sign-in and the active
// device continue to use the very first sync key.
export async function passwordSyncKey(password, { id, passwordKey }) {
  if (!passwordKey) return derive(password, "readfrog-sync-v1:" + id, 600_000, 32, "sha256")
  const context = passwordContext(id)
  const secret = await derive(password, context, 600_000, 32, "sha256")
  try {
    return unwrapKey(secret, passwordKey, context, "password_key")
  } finally {
    secret.fill(0)
  }
}

export async function rewrapKey(password, newPassword, account) {
  const key = await passwordSyncKey(password, account)
  const context = passwordContext(account.id)
  try {
    const secret = await derive(newPassword, context, 600_000, 32, "sha256")
    try {
      return wrapKey(secret, key, context)
    } finally {
      secret.fill(0)
    }
  } finally {
    key.fill(0)
  }
}
