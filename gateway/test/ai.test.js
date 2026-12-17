import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { HostedAiStatusOutputSchema } from "@read-frog/api-contract"
import { settings } from "../src/settings.js"
import { startGateway } from "../test-utils/server.js"

const input = { instructions: ["Translate", "Chinese"], prompt: "A little frog." }
const collect = async stream => Array.fromAsync(await stream)

async function fixture(t, env) {
  const key = randomUUID()
  const requests = []
  const upstream = createServer(async (req, res) => {
    const buffers = []
    for await (const chunk of req) buffers.push(chunk)
    const data = JSON.parse(Buffer.concat(buffers).toString())
    requests.push({ data, authorized: req.headers.authorization === "Bearer " + key })
    if (data.messages.at(-1).content === "fail") {
      res.writeHead(403).end(key)
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    const send = (delta, finish_reason = null) => {
      const obj = { choices: [{ index: 0, delta, finish_reason }] }
      res.write("data: " + JSON.stringify(obj) + "\n\n")
    }
    if (data.tools) {
      send({ tool_calls: [{ type: "function", index: 0, id: "step1", function: { name: "lookup", arguments: "{}" } }] })
      send({}, "tool_calls")
    } else {
      send({ content: data.response_format ? '{"word":"' : "小" })
      send({ content: data.response_format ? '青蛙"}' : "青蛙" })
      send({}, "stop")
    }
    res.end("data: [DONE]\n\n")
  })
  upstream.listen(0, "127.0.0.1")
  await once(upstream, "listening")
  t.after(() => new Promise(resolve => upstream.close(resolve)))
  const config = settings({
    AI_PROVIDER: "Local", AI_BASE_URL: "http://127.0.0.1:" + upstream.address().port + "/v1",
    AI_API_KEY: key, AI_MODEL: "demo", AI_ADVANCED_MODEL: "deep", ...env,
  })
  const { register } = await startGateway(t, { config })
  const { rpc } = await register()
  return { api: rpc.hostedAi, requests, key, register }
}

test("all hosted translation paths, JSON actions and Chat use the server's own credentials and models", async t => {
  const { api, requests, key } = await fixture(t)
  const status = HostedAiStatusOutputSchema.parse(await api.status({}))
  assert.equal(status.models.length, 2)
  assert.ok(!JSON.stringify(status).includes(key))
  assert.ok(!JSON.stringify(status).includes("127.0.0.1"))
  for (const route of [api.translate.streamText, api.selectionTranslation.streamText,
      api.inputTranslation.streamText, api.videoSubtitles.streamText,
      api.videoSubtitles.streamSegmentation, api.languageDetection.streamText]) {
    const stream = await collect(route(input))
    assert.equal(stream.map(part => part.text).join(""), "小青蛙")
    assert.equal(stream.at(-1).finishReason, "stop")
    assert.equal(requests.at(-1).data.messages[0].content, "Translate\n\nChinese")
  }
  await collect(api.customAction.streamStructuredObject({
    ...input, outputSchema: [{ name: "word", type: "string" }],
  }))
  assert.match(requests.at(-1).data.messages[0].content, /"word"/)
  await collect(api.noteSuggestion.streamStructuredObject(input))
  assert.match(requests.at(-1).data.messages[0].content, /targetActionId/)
  assert.equal(requests.at(-1).data.response_format.type, "json_object")
  const chat = {
    model: "private-advanced", conversationId: "t1",
    messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
  }
  const result = await collect(api.chat.streamStep(chat))
  assert.equal(result.map(part => part.delta).join(""), "小青蛙")
  assert.equal(result.at(-1).finishReason.unified, "stop")
  assert.equal(requests.at(-1).data.model, "deep")
  const tools = await collect(api.chat.streamStep({
    ...chat, tools: [{ name: "lookup", inputSchema: { type: "object", properties: {} } }],
  }))
  assert.equal(tools.find(part => part.type === "tool-call")?.toolName, "lookup")
  assert.ok(requests.every(req => req.authorized))
})

test("one provider serves ordered model lists, including legacy defaults, without exposing credentials", async t => {
  const longName = "custom/" + "m".repeat(80)
  const { api, requests, key } = await fixture(t, {
    AI_MODELS: " fast , vendor/second:v1, " + longName, AI_ADVANCED_MODELS: "reason,expert",
  })
  const status = HostedAiStatusOutputSchema.parse(await api.status({}))
  const { models } = status
  assert.deepEqual(models.map(item => item.name), ["fast", "vendor/second:v1", longName, "reason", "expert"])
  assert.equal(new Set(models.map(item => item.id)).size, 5)
  assert.ok(!JSON.stringify(status).includes(key))
  assert.ok(!JSON.stringify(status).includes("127.0.0.1"))
  for (const model of models) {
    await collect(api.translate.streamText({ ...input, model: model.id }))
    assert.equal(requests.at(-1).data.model, model.name)
    assert.ok(requests.at(-1).authorized)
  }
  await collect(api.translate.streamText({ ...input, model: "private-standard" }))
  await collect(api.translate.streamText({ ...input, model: "private-advanced" }))
  await collect(api.translate.streamText({ ...input, modelTier: "normal" }))
  assert.deepEqual(requests.slice(-3).map(item => item.data.model), ["fast", "reason", "fast"])
  const reordered = settings({ AI_MODELS: "vendor/second:v1,fast", AI_BASE_URL: "http://localhost/v1" })
  assert.equal(reordered.models[0].id, models[1].id)
  assert.notEqual(reordered.models[0].revision, models[1].modelRevision)
})

test("list entries keep their tier restrictions and never inherit credentials across destinations", async t => {
  const { api, requests } = await fixture(t, {
    DEFAULT_PLAN: "pro", AI_MODELS: "one,two", AI_ADVANCED_MODELS: "three,four",
  })
  const { models } = await api.status({})
  await assert.rejects(collect(api.translate.streamText({ ...input, model: models[3].id, modelTier: "normal" })),
    { code: "HOSTED_AI_TIER_RESTRICTED" })
  assert.equal(requests.length, 0)
  const config = settings({
    AI_MODELS: "one,two", AI_API_KEY: randomUUID(),
    AI_ADVANCED_MODELS: "three,four", AI_ADVANCED_BASE_URL: "https://other.example/v1",
  })
  assert.ok(config.models.slice(2).every(item => item.apiKey === undefined))
  for (const list of ["one,,two", "one, one", ","]) {
    assert.throws(() => settings({ AI_MODELS: list }), /AI_MODELS/)
  }
})

test("structured providers receive strict schemas for notes and custom actions only", async t => {
  const { api, requests } = await fixture(t, { AI_SUPPORTS_JSON_SCHEMA: "true" })
  await collect(api.noteSuggestion.streamStructuredObject(input))
  const format = requests.at(-1).data.response_format
  assert.equal(format.type, "json_schema")
  assert.equal(format.json_schema.strict, true)
  assert.deepEqual(format.json_schema.schema.required, ["action", "notes"])
  await collect(api.customAction.streamStructuredObject({
    ...input, outputSchema: [{ name: "word", type: "string" }],
  }))
  assert.deepEqual(requests.at(-1).data.response_format.json_schema.schema.required, ["word"])
  await collect(api.translate.streamText(input))
  assert.equal(requests.at(-1).data.response_format, undefined)
})

test("only configured models run, plan is enforced by model id, provider errors are redacted and refunded", async t => {
  const { api, requests, key } = await fixture(t, { DEFAULT_PLAN: "pro", AI_DAILY_LIMIT: "1" })
  await assert.rejects(collect(api.translate.streamText({ ...input, model: "unknown" })),
    { code: "HOSTED_AI_MODEL_UNAVAILABLE" })
  await assert.rejects(collect(api.translate.streamText({ ...input, model: "private-advanced", modelTier: "normal" })),
    { code: "HOSTED_AI_TIER_RESTRICTED" })
  assert.equal(requests.length, 0)
  await assert.rejects(collect(api.translate.streamText({ ...input, prompt: "fail" })), error =>
    error.code === "BAD_GATEWAY" && !JSON.stringify(error).includes(key) && !error.message.includes(key))
  assert.equal((await api.status({})).creditPools[0].usedPercent, 0)
  await collect(api.translate.streamText(input))
})

test("atomic shared limit even for parallel requests, isolated by account", async t => {
  const { api, requests, register } = await fixture(t, { AI_DAILY_LIMIT: "1" })
  const attempts = await Promise.allSettled([
    collect(api.translate.streamText(input)), collect(api.selectionTranslation.streamText(input)),
  ])
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1)
  assert.equal(attempts.find(result => result.status === "rejected").reason.code, "HOSTED_AI_QUOTA_EXHAUSTED")
  assert.equal((await api.pools({ feature: "chat" })).pools[0].usedPercent, 100)
  assert.equal((await api.status({})).featureStatus.pageTranslation.normal.available, false)
  assert.equal(requests.length, 1)
  const other = await register("second@example.com")
  await collect(other.rpc.hostedAi.translate.streamText(input))
  assert.equal(requests.length, 2)
})

test("an advanced provider has to supply its own key when the destination changes", () => {
  const config = settings({
    AI_API_KEY: randomUUID(), AI_MODEL: "demo", AI_ADVANCED_BASE_URL: "https://second.example/v1",
    AI_ADVANCED_MODEL: "large",
  })
  assert.equal(config.models[1].apiKey, undefined)
})
