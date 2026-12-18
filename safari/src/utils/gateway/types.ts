export const DOCUMENT_NAMES = ["config", "history", "chat", "glossary"] as const
export type DocumentName = (typeof DOCUMENT_NAMES)[number]

export const CHAT_REVISION_KEY = "local:gatewayChatRevision"

export interface EncryptedDocument {
  revision: number
  payload: string
}

export interface GatewayBase {
  id: "base"
  accountId: string
  revision: number
  documents: Partial<Record<DocumentName, EncryptedDocument>>
}

export type GatewayIssue =
  | "address"
  | "credentials"
  | "currentPassword"
  | "googleDisabled"
  | "googleExisting"
  | "googleConflict"
  | "googleFailed"
  | "googlePassword"
  | "googleKey"
  | "registered"
  | "closed"
  | "limited"
  | "offline"
  | "expired"
  | "large"
  | "unreadable"
  | "conflict"
  | "switch"
  | "busy"
  | "failed"

export type GatewayAction =
  | {
      type: "login" | "register"
      origin: string
      email: string
      password: string
      replace?: boolean
    }
  | {
      type: "google"
      origin: string
      grant: string
      email: string
      accountId: string | null
      replace?: boolean
    }
  | { type: "linkGoogle"; origin: string; accountId: string; grant: string; password: string }
  | { type: "avatar"; origin: string; accountId: string; image: string | null }
  | {
      type: "changePassword"
      origin: string
      accountId: string
      password: string
      newPassword: string
    }
  | { type: "sync"; prefer?: "local" | "remote"; refresh?: boolean }
  | { type: "logout" }
  | { type: "clearHistory" }

export interface GatewaySession {
  token: string
  expiresAt: number
}

export interface GatewaySyncKey {
  id: "sync"
  accountId: string
  origin: string
  key: CryptoKey
}

export interface GatewayDevice {
  id: "device"
  origin: string
  email: string
  accountId: string
  session?: GatewaySession
  syncedAt?: number
  issue?: GatewayIssue
  replacing?: boolean
  managed?: boolean
  advanced?: boolean
  afterLogout?: boolean
  signedOutChatIds?: string[]
}

export interface TranslationEntry {
  id: string
  createdAt: number
  source: string
  translation: string
  target: string
  kind: "page" | "selection" | "hub"
}

export interface GatewayStatus {
  signedIn: boolean
  origin?: string
  email?: string
  syncedAt?: number
  issue?: GatewayIssue
  historyCount: number
  history: TranslationEntry[]
}

export type TranslationResult = Omit<TranslationEntry, "id" | "createdAt">

export class GatewayError extends Error {
  constructor(readonly issue: GatewayIssue) {
    super(issue)
  }
}

export class RevisionChanged extends Error {}
