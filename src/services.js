import { ORPCError } from "@orpc/server"
import { z } from "zod"

const maxBytes = 8 * 1024 * 1024

export async function providerRequest(url, options, signal, timeout, binary = false) {
  const deadline = AbortSignal.timeout(timeout)
  try {
    const response = await fetch(url, {
      ...options, redirect: "error", signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    })
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
      await response.body?.cancel()
      throw new Error()
    }
    const buffers = []
    let size = 0
    for await (const part of response.body) {
      size += part.length
      if (size > maxBytes) throw new Error()
      buffers.push(part)
    }
    if (!size) throw new Error()
    const bytes = Buffer.concat(buffers)
    return binary ? bytes : JSON.parse(bytes.toString())
  } catch {
    throw new ORPCError("BAD_GATEWAY", { message: "Service unavailable" })
  }
}

export function requireService(account, service) {
  if (account.plan === "free") throw new ORPCError("FORBIDDEN")
  if (!service) throw new ORPCError("SERVICE_UNAVAILABLE")
}

const searchResults = z.object({
  results: z.array(z.object({
    title: z.string(), url: z.url({ protocol: /^https?$/ }), content: z.string().nullish(),
    publishedDate: z.string().nullish(),
  }).catch(null)),
})

async function search(baseURL, input, signal) {
  const batches = await Promise.all(input.queries.map(async q => {
    const url = new URL(baseURL + "/search")
    url.searchParams.set("q", q)
    url.searchParams.set("format", "json")
    if (input.recency) url.searchParams.set("time_range", input.recency === "week" ? "month" : input.recency)
    const response = searchResults.safeParse(await providerRequest(url, {}, signal, 20000))
    if (!response.success) throw new ORPCError("BAD_GATEWAY")
    return response.data.results
  }))
  const unique = new Map()
  for (let i = 0; i < 10; i++) {
    for (const batch of batches) {
      const item = batch[i]
      if (!item || unique.has(item.url)) continue
      const timestamp = Date.parse(item.publishedDate)
      if (input.recency === "week" && timestamp < Date.now() - 7 * 86400000) continue
      unique.set(item.url, {
        title: item.title.slice(0, 500), url: item.url, snippet: item.content?.slice(0, 1800) ?? "",
        date: Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : null,
        lastUpdated: null,
      })
    }
  }
  return { results: [...unique.values()].slice(0, 15) }
}

async function speech(config, input, signal) {
  const headers = { "content-type": "application/json" }
  if (config.apiKey) headers.authorization = "Bearer " + config.apiKey
  const speed = Math.max(0.25, Math.min(4, 1 + (input.rate ?? 0) / 100))
  const audio = await providerRequest(config.baseURL + "/audio/speech", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model, voice: config.voice, input: input.text, response_format: "mp3", speed,
    }),
  }, signal, 60000, true)
  // A data URL keeps the audio inside the authenticated RPC response.
  return { url: "data:audio/mpeg;base64," + audio.toString("base64"), expiresAt: new Date(Date.now() + 60000) }
}

export function services(api, store, config) {
  const handler = (service, operation) => async ({ context, input, signal }) => {
    const account = context.account()
    requireService(account, service)
    const day = Math.floor(Date.now() / 86400000)
    if (config.dailyLimit && !store.reserve(account.id, day, config.dailyLimit)) throw new ORPCError("TOO_MANY_REQUESTS")
    try {
      return await operation(service, input, signal)
    } catch (error) {
      if (config.dailyLimit) store.refund(account.id, day)
      throw error
    }
  }
  return {
    speech: { synthesize: api.speech.synthesize.handler(handler(config.services.speech, speech)) },
    webSearch: { search: api.webSearch.search.handler(handler(config.services.search, search)) },
  }
}
