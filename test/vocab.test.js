import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { VOCAB_LANGS } from "@read-frog/api-contract"
import { startGateway } from "../test-utils/server.js"

test("vocabulary levels, highlights, known words and undo are per account", async t => {
  const { register, call, client } = await startGateway(t)
  const { rpc, credentials } = await register()
  const other = (await register("other@example.com")).rpc
  const second = client((await (await call("/api/identity/sign-in/email", null, credentials)).json()).token)
  const blocks = [
    { id: "a", hint: "en-US", text: "The aurora and the aurora." },
    { id: "b", hint: "zh-CN", text: "这是我的语言" },
    { id: "c", hint: "xx", text: "other language" },
  ]
  const input = { own: "zh-Hant", blocks }
  const first = await rpc.vocab.judge(input)
  assert.deepEqual(first.needsLevel, ["en"])
  assert.deepEqual(first.blocks.map(b => b.skip), ["level", "own", "unsupported"])
  const profile = await rpc.vocab.setLevel({ lang: "en", level: "A1" })
  assert.equal(profile.v, 1)
  assert.equal((await second.vocab.profiles()).profiles[0].level, "A1")
  assert.deepEqual((await other.vocab.profiles()).profiles, [])
  const result = await second.vocab.judge(input)
  assert.deepEqual(result.blocks[0].hard, [{ w: "aurora", lemma: "aurora", at: [4, 19] }])
  const event = { id: randomUUID(), lang: "en", kind: "known", word: "aurora", at: new Date().toISOString() }
  const known = await rpc.vocab.judge({ ...input, events: [event] })
  assert.deepEqual(known.acked, [event.id])
  assert.equal(known.blocks[0].hard.length, 0)
  assert.deepEqual(await second.vocab.judge({ ...input, events: [event] }), known)
  const undo = { id: randomUUID(), kind: "undo", target: event.id, lang: "en", at: new Date().toISOString() }
  const restored = await second.vocab.judge({ ...input, events: [undo] })
  assert.deepEqual(restored.blocks[0].hard, result.blocks[0].hard)
})

test("all supported vocabulary languages have offline data", async t => {
  const { register } = await startGateway(t)
  const { rpc } = await register()
  for (const lang of VOCAB_LANGS) {
    await rpc.vocab.setLevel({ lang, level: "unsure" })
    const text = lang.startsWith("zh") ? "汉语" : lang === "ja" ? "テスト" : "test"
    const { blocks } = await rpc.vocab.judge({ blocks: [{ id: "1", hint: lang, text }] })
    assert.equal(blocks[0].lang, lang)
    assert.ok(Array.isArray(blocks[0].hard))
  }
})
