import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { ORPCError } from "@orpc/server"
import {
  HOSTED_AI_CHAT_STEP_LIMITS,
  HostedAiNoteSuggestionObjectSchema,
  hostedAiChatStepLimitsExceeded,
  measureHostedAiChatStep,
} from "@read-frog/api-contract"
import { z } from "zod"

const legacyFeatures = [
  "pageTranslation", "customAction", "noteSuggestion", "selectionTranslation",
  "videoSubtitles", "inputTranslation", "languageDetection",
]
const features = [...legacyFeatures, "chat"]
const dayMs = 86400000
const utcDay = () => Math.floor(Date.now() / dayMs)
const resetTime = day => new Date((day + 1) * dayMs).toISOString()
const requiredPlan = tier => tier === "normal" ? "pro" : "ultra"
const canUse = (plan, tier) => plan === "ultra" || plan === requiredPlan(tier)

function status(store, config, account) {
  const day = utcDay()
  const limit = config.dailyLimit
  const used = limit ? store.usage(account.id, day) : 0
  const exhausted = limit > 0 && used >= limit
  const tiers = {}
  for (const tier of ["normal", "advance"]) {
    const model = config.models.find(item => item.tier === tier)
    const accessAllowed = canUse(account.plan, tier)
    let unavailableReason = null
    if (!model) unavailableReason = "service_unavailable"
    else if (!accessAllowed) unavailableReason = requiredPlan(tier) + "_required"
    else if (exhausted) unavailableReason = "quota_exhausted"
    tiers[tier] = {
      accessAllowed, available: unavailableReason === null, unavailableReason,
      upgradeTo: model && !accessAllowed ? requiredPlan(tier) : null,
      modelRevision: model?.revision ?? "unconfigured",
    }
  }
  const pools = limit && config.models.length && account.plan !== "free" ? [{
    periodKind: "daily", usedPercent: Math.min(100, 100 * used / limit),
    resetAt: resetTime(day), features,
  }] : []
  return {
    featureStatus: Object.fromEntries(features.map(name => [name, tiers])),
    features: Object.fromEntries(legacyFeatures.map(name => [name, tiers])),
    creditPools: pools,
    pools: pools.map(pool => ({ ...pool, features: legacyFeatures })),
    models: config.models.map(({ id, name, vendor, tier, revision }) => ({
      id, name, vendor, tier, modelRevision: revision,
      reasoning: { default: "none", levels: ["none"] },
      inputs: config.images ? ["text", "image"] : ["text"],
      creditRate: { multiple: 1, baseline: config.models[0].id },
      available: true,
    })),
  }
}

function chatOptions(config, input, plan, errors) {
  const limits = HOSTED_AI_CHAT_STEP_LIMITS[plan]
  const size = measureHostedAiChatStep(input)
  if (hostedAiChatStepLimitsExceeded(size, limits).length) {
    throw errors.HOSTED_AI_CHAT_STEP_TOO_LARGE({ data: { plan, limits } })
  }
  if (size.imageBytes && !config.images) throw new ORPCError("BAD_REQUEST", { message: "Images disabled" })
  const prompt = input.messages.map(({ role, content }) => ({
    role,
    content: typeof content === "string" ? content : content.map(({ providerOptions, ...part }) => part),
  }))
  return {
    prompt,
    tools: config.tools ? input.tools : undefined,
    toolChoice: config.tools ? input.toolChoice : undefined,
    maxOutputTokens: Math.min(input.maxOutputTokens ?? config.maxOutputTokens, config.maxOutputTokens),
  }
}

function textOptions(config, input, kind) {
  let system = Array.isArray(input.instructions) ? input.instructions.join("\n\n") : input.instructions
  let schema
  if (kind === "note") schema = z.toJSONSchema(HostedAiNoteSuggestionObjectSchema)
  if (kind === "action") {
    schema = {
      type: "object",
      properties: Object.fromEntries(input.outputSchema.map(({ name, type }) => [name, { type }])),
      required: input.outputSchema.map(field => field.name),
      additionalProperties: false,
    }
  }
  if (schema) system += "\nReturn only a JSON object matching this schema:\n" + JSON.stringify(schema)
  return {
    prompt: [
      { role: "system", content: system },
      { role: "user", content: [{ type: "text", text: input.prompt }] },
    ],
    temperature: input.temperature,
    responseFormat: schema ? {
      type: "json",
      schema: config.structuredOutputs ? schema : undefined,
      name: kind,
    } : undefined,
    maxOutputTokens: config.maxOutputTokens,
  }
}

function toWirePart(part, chat) {
  switch (part.type) {
    case "text-start":
    case "text-end":
    case "reasoning-start":
    case "reasoning-end":
      return { type: part.type, id: part.id }
    case "text-delta":
    case "reasoning-delta":
      return chat ? { type: part.type, id: part.id, delta: part.delta }
        : { type: part.type, text: part.delta }
    case "tool-call":
      if (!chat) throw new Error("Unexpected tool")
      return { type: part.type, toolCallId: part.toolCallId, toolName: part.toolName, input: part.input }
    case "finish":
      if (part.finishReason.unified === "error") throw new Error("Invalid provider response")
      return chat
        ? { type: "finish", finishReason: part.finishReason, usage: part.usage }
        : { type: "finish", finishReason: part.finishReason.unified }
    case "error":
      throw new Error("Invalid provider response")
  }
}

export function hostedAi(api, store, config) {
  const clients = new Map(config.models.map(model => {
    const provider = createOpenAICompatible({
      name: "gateway", baseURL: model.baseURL, apiKey: model.apiKey,
      supportsStructuredOutputs: config.structuredOutputs,
      fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
    })
    return [model.id, provider.chatModel(model.name)]
  }))

  function stream(procedure, kind = "text") {
    return procedure.handler(async function* ({ input, context, signal, errors }) {
      const account = context.account()
      // Pre-list clients send a fixed id for each tier, even after a gateway upgrade.
      const requested = input.model
      const model = config.models.find(item => {
        if (!requested) return item.tier === input.modelTier
        if (requested === "private-standard") return item.tier === "normal"
        if (requested === "private-advanced") return item.tier === "advance"
        return item.id === requested
      })
      if (!model) {
        throw errors.HOSTED_AI_MODEL_UNAVAILABLE({
          data: { model: input.model ?? "private-standard", alternatives: config.models.map(item => item.id) },
        })
      }
      if (!canUse(account.plan, model.tier)) {
        throw errors.HOSTED_AI_TIER_RESTRICTED({
          data: { modelTier: model.tier, upgradeTo: requiredPlan(model.tier) },
        })
      }
      const chat = kind === "chat"
      const options = chat ? chatOptions(config, input, account.plan, errors) : textOptions(config, input, kind)
      const day = utcDay()
      if (config.dailyLimit && !store.reserve(account.id, day, config.dailyLimit)) {
        throw errors.HOSTED_AI_QUOTA_EXHAUSTED({ data: {
          modelTier: model.tier, policyId: "custom-action-user-daily-v1",
          usedPercent: 100, resetAt: resetTime(day),
        } })
      }

      const cancel = new AbortController()
      const signals = [cancel.signal, AbortSignal.timeout(180_000)]
      if (signal) signals.push(signal)
      let generated = false
      try {
        const result = await clients.get(model.id).doStream({ ...options, abortSignal: AbortSignal.any(signals) })
        for await (const part of result.stream) {
          const output = toWirePart(part, chat)
          if (!output) continue
          if (part.type.endsWith("-delta") || part.type === "tool-call" || part.type === "finish") generated = true
          yield output
        }
      } catch {
        // Provider errors can include the raw upstream body or request headers.
        throw new ORPCError("BAD_GATEWAY", { message: "AI provider request failed" })
      } finally {
        cancel.abort()
        if (!generated && config.dailyLimit) store.refund(account.id, day)
      }
    })
  }

  return {
    status: api.status.handler(({ context }) => status(store, config, context.account())),
    pools: api.pools.handler(({ context, input }) => ({
      pools: status(store, config, context.account()).creditPools.filter(pool => pool.features.includes(input.feature)),
    })),
    translate: { streamText: stream(api.translate.streamText) },
    selectionTranslation: { streamText: stream(api.selectionTranslation.streamText) },
    inputTranslation: { streamText: stream(api.inputTranslation.streamText) },
    languageDetection: { streamText: stream(api.languageDetection.streamText) },
    videoSubtitles: {
      streamText: stream(api.videoSubtitles.streamText),
      streamSegmentation: stream(api.videoSubtitles.streamSegmentation),
    },
    customAction: { streamStructuredObject: stream(api.customAction.streamStructuredObject, "action") },
    noteSuggestion: { streamStructuredObject: stream(api.noteSuggestion.streamStructuredObject, "note") },
    chat: { streamStep: stream(api.chat.streamStep, "chat") },
  }
}
