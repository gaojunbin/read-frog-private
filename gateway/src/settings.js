import { createHash } from "node:crypto"
import { z } from "zod"

export const planSchema = z.enum(["free", "pro", "ultra"])

const environment = z.object({
  DEFAULT_PLAN: planSchema.default("ultra"),
  AI_DAILY_LIMIT: z.coerce.number().int().min(0).max(10000000).default(0),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1).max(32000).default(4096),
  AI_SUPPORTS_IMAGES: z.enum(["true", "false"]).default("false"),
  AI_SUPPORTS_TOOLS: z.enum(["true", "false"]).default("true"),
  AI_SUPPORTS_JSON_SCHEMA: z.enum(["true", "false"]).default("false"),
})

function serviceURL(value, name) {
  if (!value?.trim()) return undefined
  const address = value.trim().replace(/\/+$/, "")
  if (!URL.canParse(address)) throw new Error(name + " is invalid")
  const url = new URL(address)
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(name + " must be an HTTP(S) API base without credentials")
  }
  if (/(^|\.)readfrog\.app\.?$/i.test(url.hostname)) {
    throw new Error(name + " must point at your own provider")
  }
  return address
}

function googleSettings(env) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim()
  const origin = serviceURL(env.GOOGLE_ORIGIN, "GOOGLE_ORIGIN")
  const syncKey = env.GOOGLE_SYNC_KEY?.trim()
  if (!clientId && !clientSecret && !origin && !syncKey) return undefined
  if (!clientId || !clientSecret || !origin || !syncKey) {
    throw new Error("Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_ORIGIN and GOOGLE_SYNC_KEY together")
  }
  const url = new URL(origin)
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.origin !== origin || (!local && url.protocol !== "https:")) {
    throw new Error("GOOGLE_ORIGIN must be the public HTTPS origin of the gateway")
  }
  if (!/^[a-f0-9]{64}$/i.test(syncKey)) throw new Error("GOOGLE_SYNC_KEY must be 32 bytes in hex")
  return { clientId, clientSecret, origin, syncKey: Buffer.from(syncKey, "hex") }
}

function optionalServices(env, standard) {
  let speech
  if (env.SPEECH_MODEL?.trim()) {
    const baseURL = serviceURL(env.SPEECH_BASE_URL, "SPEECH_BASE_URL") ?? standard?.baseURL ?? "https://api.openai.com/v1"
    const apiKey = env.SPEECH_API_KEY || (standard?.baseURL === baseURL ? standard.apiKey : undefined)
    if (!apiKey && new URL(baseURL).hostname === "api.openai.com") throw new Error("SPEECH_API_KEY is required for OpenAI")
    speech = { baseURL, apiKey, model: env.SPEECH_MODEL.trim(), voice: env.SPEECH_VOICE?.trim() || "alloy" }
  }
  const transcriptURL = serviceURL(env.TRANSCRIPT_BASE_URL, "TRANSCRIPT_BASE_URL")
  const transcript = env.TRANSCRIPT_API_KEY || transcriptURL ? {
    baseURL: transcriptURL ?? "https://api.supadata.ai/v1",
    apiKey: env.TRANSCRIPT_API_KEY,
    dailyMinutes: z.coerce.number().int().min(1).max(1000000).parse(env.TRANSCRIPT_DAILY_MINUTES || 60),
  } : undefined
  return { speech, search: serviceURL(env.SEARXNG_URL, "SEARXNG_URL"), transcript }
}

function modelsForTier(env, tier, standard) {
  const advanced = tier === "advance"
  const prefix = advanced ? "AI_ADVANCED_" : "AI_"
  const list = env[prefix + "MODELS"]?.trim()
  const single = env[prefix + "MODEL"]?.trim()
  if (!list && !single) return []
  const names = list ? list.split(",").map(name => name.trim()) : [single]
  if (names.some(name => !name) || new Set(names).size !== names.length) {
    throw new Error(prefix + "MODELS must contain unique, non-empty model names")
  }
  const baseURL = serviceURL(env[prefix + "BASE_URL"], prefix + "BASE_URL") ?? standard?.baseURL ?? "https://api.openai.com/v1"
  const url = new URL(baseURL)
  const sameBase = standard?.baseURL === baseURL
  const vendor = env[prefix + "PROVIDER"]?.trim() || (sameBase ? standard.vendor : url.hostname)
  const apiKey = env[prefix + "API_KEY"] || (sameBase ? standard.apiKey : undefined)
  if (!apiKey && url.hostname === "api.openai.com") throw new Error(prefix + "API_KEY is required for OpenAI")
  const legacyId = advanced ? "private-advanced" : "private-standard"
  return names.map(name => {
    // List order sets defaults only. Persisted choices must survive reordering,
    // and upstream names can exceed the 64-character public model id limit.
    const id = list ? legacyId + "-" + createHash("sha256").update(name).digest("hex").slice(0, 24) : legacyId
    const revision = createHash("sha256").update(JSON.stringify([baseURL, name, vendor])).digest("hex")
    return { id, tier, baseURL, apiKey, vendor, name, revision }
  })
}

export function settings(env) {
  const values = environment.parse(env)
  const standard = modelsForTier(env, "normal")
  const advanced = modelsForTier(env, "advance", standard[0])
  if (advanced.length && !standard.length) throw new Error("Set AI_MODEL or AI_MODELS before advanced models")
  return {
    defaultPlan: values.DEFAULT_PLAN,
    google: googleSettings(env),
    services: optionalServices(env, standard[0]),
    dailyLimit: values.AI_DAILY_LIMIT,
    maxOutputTokens: values.AI_MAX_OUTPUT_TOKENS,
    images: values.AI_SUPPORTS_IMAGES === "true",
    tools: values.AI_SUPPORTS_TOOLS === "true",
    structuredOutputs: values.AI_SUPPORTS_JSON_SCHEMA === "true",
    models: [...standard, ...advanced],
  }
}
