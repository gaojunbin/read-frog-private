import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { settings } from "../src/settings.js"
import { startGateway } from "../test-utils/server.js"

const video = { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", durationSec: 63 }

async function fixture(t) {
  const key = randomUUID()
  let submitted = 0
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost")
    if (url.pathname === "/search") {
      assert.equal(req.headers.authorization, undefined)
      assert.equal(url.searchParams.get("format"), "json")
      const title = url.searchParams.get("q")
      res.end(JSON.stringify({ results: [
        { title, url: "https://example.org", content: "A pond" },
        { title, url: "invalid", content: "ignored" },
      ] }))
      return
    }
    if (url.pathname === "/v1/audio/speech") {
      assert.ok(req.headers.authorization === "Bearer " + key)
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const data = JSON.parse(Buffer.concat(chunks))
      if (data.input === "fail") {
        res.writeHead(500).end(key)
        return
      }
      assert.equal(data.speed, 1.15)
      assert.equal(data.model, "speech-1")
      assert.equal(data.voice, "alloy")
      res.writeHead(200, { "content-type": "audio/mpeg" }).end("ID3")
      return
    }
    assert.ok(req.headers["x-api-key"] === key)
    if (url.pathname === "/v1/transcript") {
      assert.equal(url.searchParams.get("url"), video.url)
      submitted++
      res.writeHead(202).end(JSON.stringify({ jobId: "job-1" }))
      return
    }
    assert.equal(url.pathname, "/v1/transcript/job-1")
    res.end(JSON.stringify({
      status: "completed", lang: "en", content: [{ text: "Hello", offset: 1100, duration: 3000 }],
    }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => new Promise(resolve => server.close(resolve)))
  const origin = "http://127.0.0.1:" + server.address().port
  const config = settings({
    SPEECH_BASE_URL: origin + "/v1", SPEECH_MODEL: "speech-1", SPEECH_API_KEY: key,
    SEARXNG_URL: origin, AI_DAILY_LIMIT: 2,
    TRANSCRIPT_BASE_URL: origin + "/v1", TRANSCRIPT_API_KEY: key, TRANSCRIPT_DAILY_MINUTES: 3,
  })
  return { ...await startGateway(t, { config }), submissions: () => submitted, key }
}

test("speech and search expose only enabled capabilities and enforce a shared budget", async t => {
  const { register, call, key } = await fixture(t)
  const { rpc, token } = await register()
  const session = await (await call("/api/identity/get-session", token)).json()
  assert.deepEqual(session.user.services, ["speech", "search", "transcript"])
  assert.ok(!JSON.stringify(session).includes(key))
  await assert.rejects(rpc.speech.synthesize({ text: "fail" }), error =>
    error.status === 502 && !String(error).includes(key))
  const { url } = await rpc.speech.synthesize({ text: "Hello", rate: 15 })
  assert.equal(await (await fetch(url)).text(), "ID3")
  const { results } = await rpc.webSearch.search({ queries: ["Frog", "Pond"] })
  assert.equal(results.length, 1)
  assert.equal(results[0].title, "Frog")
  await assert.rejects(rpc.webSearch.search({ queries: ["Water"] }), { status: 429 })
})

test("transcripts reuse one job per account, settle minutes and convert milliseconds", async t => {
  const { register, submissions } = await fixture(t)
  const { rpc } = await register()
  const other = (await register("guest@example.com")).rpc
  const { id, status } = await rpc.videoTranscript.create(video)
  assert.equal(status, "processing")
  assert.equal((await rpc.videoTranscript.getUsage()).remainingMinutes, 1)
  await assert.rejects(other.videoTranscript.get({ id }), { status: 404 })
  await assert.rejects(rpc.videoTranscript.getSubtitles({ id }), { status: 409 })
  assert.equal((await rpc.videoTranscript.get({ id })).status, "completed")
  const output = await rpc.videoTranscript.getSubtitles({ id })
  assert.deepEqual(output.segments, [{ start: 1.1, end: 4.1, text: "Hello" }])
  assert.equal(output.detectedLanguage, "en")
  assert.equal((await rpc.videoTranscript.getUsage()).usedMinutes, 2)
  assert.equal((await other.videoTranscript.getUsage()).usedMinutes, 0)
  assert.equal((await rpc.videoTranscript.create(video)).id, id)
  await assert.rejects(rpc.videoTranscript.create({ ...video, durationSec: 65 }), { status: 429 })
  assert.equal(submissions(), 1)
})

test("unconfigured services are disabled, including on a private Ultra account", async t => {
  const { register, call } = await startGateway(t)
  const { rpc, token } = await register()
  assert.deepEqual((await (await call("/api/identity/get-session", token)).json()).user.services, [])
  await assert.rejects(rpc.speech.synthesize({ text: "hello" }), { status: 503 })
  await assert.rejects(rpc.webSearch.search({ queries: ["Hi"] }), { status: 503 })
  await assert.rejects(rpc.videoTranscript.create(video), { status: 503 })
})
