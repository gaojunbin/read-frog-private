import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { getStudyDate } from "@read-frog/definitions"
import { startGateway } from "../test-utils/server.js"

const timezone = "Asia/Singapore"

test("notebooks, cards and study history follow one private account across devices", async t => {
  const { register, call, client } = await startGateway(t)
  const { rpc, credentials } = await register()
  const { rpc: guest } = await register("second@example.com")
  const second = client((await (await call("/api/identity/sign-in/email", null, credentials)).json()).token)
  const id = randomUUID()
  const word = randomUUID()
  const answer = randomUUID()
  const noteId = randomUUID()
  const row = { id: noteId, cells: { [word]: "garden", [answer]: "花园" } }
  const { notebase } = await rpc.notebase.create({
    id, name: "English", options: {
      initialColumns: [
        { id: word, name: "Word", config: { type: "string" } },
        { id: answer, name: "Meaning", config: { type: "string" } },
      ],
      initialRow: row,
    },
  })
  assert.equal(notebase.id, id)
  assert.equal((await second.notebase.list({}))[0].id, id)
  assert.equal((await second.notebase.getSchema({ id })).notebaseColumns[1].name, "Meaning")
  const original = await rpc.notebaseRow.get({ id: noteId })
  assert.deepEqual(original.cells, row.cells)
  await rpc.notebaseRow.create({ notebaseId: id, data: row })
  assert.equal((await second.billing.status()).notebaseNoteCount, 1)
  assert.deepEqual(await guest.notebase.list({}), [])
  await assert.rejects(guest.notebase.getSchema({ id }), { status: 404 })
  await assert.rejects(guest.notebaseRow.get({ id: noteId }), { status: 404 })
  await assert.rejects(guest.notebaseRow.delete({ notebaseRowId: noteId }), { status: 404 })
  const change = { cells: { [answer]: "花園" }, expectedUpdatedAt: original.updatedAt.toISOString() }
  await second.notebaseRow.update({ notebaseRowId: noteId, data: change })
  await assert.rejects(rpc.notebaseRow.update({ notebaseRowId: noteId, data: change }), { status: 409 })
  const queue = await rpc.srs.scheduleStatusStats({ timezone })
  assert.equal(queue[id].new, 1)
  const { items: [card] } = await second.card.list({ notebaseId: id })
  assert.equal(card.front, "garden")
  assert.equal(card.back, "花園")
  assert.equal((await rpc.card.get({ id: card.id })).state, "new")
  await assert.rejects(guest.card.get({ id: card.id }), { status: 404 })
  const grade = { cardId: card.id, id: randomUUID(), rating: "good", durationMs: 1350, timezone }
  await assert.rejects(guest.srs.review(grade), { status: 404 })
  const result = await rpc.srs.review(grade)
  assert.equal(result.created, true)
  assert.ok(result.card.dueAt > result.card.lastReviewTime)
  assert.equal((await second.srs.review(grade)).created, false)
  assert.equal((await rpc.srs.scheduleStatusStats({ timezone }))[id].new, 0)
  assert.deepEqual(await guest.srs.scheduleStatusStats({ timezone }), {})
  const range = { to: getStudyDate(Date.now(), timezone), timezone }
  const activity = await second.stats.activity(range)
  assert.equal(activity.srs.learnedCards, 1)
  assert.equal(activity.srs.daily[0].durationMs, 1350)
  assert.equal(activity.notebase.daily[0].notes, 1)
  assert.equal((await guest.stats.activity(range)).srs.daily.length, 0)
  assert.equal((await rpc.stats.backlogStats({ timezone }))[id].overdueReviewCount, 0)
  assert.equal((await rpc.stats.srsMemoryGrowth(range)).baseTotal, 0)
  assert.equal((await second.masteryGoal.get()).target, null)
  await rpc.masteryGoal.update({ target: 100 })
  assert.equal((await second.masteryGoal.get()).target, 100)
  await rpc.notebase.delete({ id })
  assert.equal((await second.card.list({})).items.length, 0)
})

test("a bad row rolls back a batch and retries do not duplicate notes", async t => {
  const { register } = await startGateway(t)
  const { rpc } = await register()
  const { notebase: { id } } = await rpc.notebase.create({ name: "Notes" })
  const { notebaseColumns: [field] } = await rpc.notebase.getSchema({ id })
  const rows = ["one", "two"].map(value => ({ id: randomUUID(), cells: { [field.id]: value } }))
  await assert.rejects(rpc.notebaseRow.createMany({
    notebaseId: id, rows: [rows[0], { cells: { unknown: "ignored" } }],
  }))
  assert.equal((await rpc.notebaseRow.list({})).items.length, 0)
  await rpc.notebaseRow.createMany({ notebaseId: id, rows })
  await rpc.notebaseRow.createMany({ notebaseId: id, rows })
  assert.equal((await rpc.notebaseRow.list({})).items.length, 2)
  assert.equal((await rpc.notebaseRow.list({ limit: 1 })).hasMore, true)
  assert.equal((await rpc.notebaseRow.list({ notebaseId: id, query: "ONE" })).items[0].id, rows[0].id)
})

test("Chat notebook tools enforce ownership, preserve the page origin and roll back bad edits", async t => {
  const { register } = await startGateway(t)
  const { rpc } = await register()
  const other = (await register("other@example.com")).rpc
  const { tools } = await rpc.chatTools.list()
  assert.equal(tools.find(item => item.name === "list_notes").annotations.readOnlyHint, true)
  assert.equal(tools.find(item => item.name === "update_notes").annotations.destructiveHint, true)
  const origin = { kind: "webpage", url: "https://example.org/reading", title: "Garden" }
  function tool(client, name, args) {
    return client.chatTools.call({ name, arguments: args, origin })
  }
  const result = async (name, args) => {
    const output = await tool(rpc, name, args)
    assert.equal(output.isError, false)
    return JSON.parse(output.content[0].text)
  }
  const { notebase } = await result("create_notebase", { name: "English" })
  const notebaseId = notebase.id
  const { notebaseColumns: [word] } = await result("get_notebase_schema", { id: notebaseId })
  const id = randomUUID()
  const rows = [{ id, cells: { [word.id]: "garden" } }]
  const [saved] = await result("create_notes", { notebaseId, rows })
  assert.equal(saved.origin.url, origin.url)
  assert.equal(saved.createdVia.surface, "chat")
  await result("create_notes", { notebaseId, rows })
  assert.equal((await result("list_notes", { notebaseId })).items.length, 1)
  assert.equal((await tool(other, "get_note", { id })).isError, true)
  assert.equal((await tool(other, "create_notes", { notebaseId, rows })).isError, true)
  const data = { cells: { [word.id]: "gardenia" } }
  const failed = await tool(rpc, "update_notes", { notebaseId, rows: [{ id, data }, { id: randomUUID(), data }] })
  assert.equal(failed.isError, true)
  assert.equal((await result("get_note", { id })).cells[word.id], "garden")
  assert.equal((await tool(rpc, "create_notes", { notebaseId, rows: [{ ...rows[0], origin }] })).isError, true)
})
