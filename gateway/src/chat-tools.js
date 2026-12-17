import { call, implement, ORPCError } from "@orpc/server"
import { chatToolsContract } from "@read-frog/api-contract"
import { z } from "zod"
import { createNotes, getNote, updateNote } from "./notebooks.js"

const fields = z.record(z.uuid(), z.union([z.string().max(32000), z.number(), z.null()]))
const page = { offset: z.int().min(0).optional(), limit: z.int().min(1).max(50).default(10) }
const id = z.uuid()
const timezone = z.string().max(80)
const api = implement(chatToolsContract)

function tool(description, args, run, effect = "read") {
  const schema = z.strictObject(args)
  const annotations = { readOnlyHint: effect === "read", destructiveHint: effect === "change", openWorldHint: false }
  const inputSchema = z.toJSONSchema(schema, { io: "input", target: "draft-7" })
  return { spec: { description, inputSchema, annotations }, schema, run }
}

function textResult(data, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], isError }
}

export function chatTools(store, router) {
  const { db } = store
  const forward = procedure => (input, context) => call(procedure, input, { context })
  const tools = {
    list_notebases: tool("List the reader's notebooks and IDs.", {}, forward(router.notebase.list)),
    get_notebase_schema: tool("Get a notebook's column IDs, labels and types.", { id }, forward(router.notebase.getSchema)),
    list_notes: tool("Find notes by text or notebook.", {
      notebaseId: id.optional(), query: z.string().max(500).optional(), ...page,
    }, forward(router.notebaseRow.list)),
    get_note: tool("Read one saved note.", { id }, forward(router.notebaseRow.get)),
    list_cards: tool("List cards in due date order.", {
      notebaseId: id.optional(), ...page,
    }, forward(router.card.list)),
    get_card: tool("Return the front, back and schedule of a card.", { id }, forward(router.card.get)),
    get_study_stats: tool("Read study activity for the given dates in YYYY-MM-DD format.", {
      from: z.iso.date(), to: z.iso.date(), timezone,
    }, forward(router.stats.activity)),
    get_review_backlog: tool("Return the number of overdue reviews per notebook.", {
      timezone,
    }, forward(router.stats.backlogStats)),
    create_notebase: tool("Create a notebook with Front and Back text fields.", {
      name: z.string().trim().min(1).max(120),
    }, forward(router.notebase.create), "create"),
    create_notes: tool("Save notes in one notebook. Use get_notebase_schema first and key each row's cells by column ID.", {
      notebaseId: id,
      rows: z.array(z.strictObject({ id: id.optional(), cells: fields })).min(1).max(50),
    }, ({ notebaseId, rows }, context, origin) => {
      const account = context.account().id
      return store.transaction(() => createNotes(db, account, notebaseId, rows.map(row => ({ ...row, origin })), true))
    }, "create"),
    update_notes: tool("Update only the specified cells in existing notes, keyed by column ID.", {
      notebaseId: id,
      rows: z.array(z.strictObject({
        id, data: z.strictObject({ cells: fields, expectedUpdatedAt: z.iso.datetime().optional() }),
      })).min(1).max(50),
    }, ({ notebaseId, rows }, context) => {
      const account = context.account().id
      return store.transaction(() => rows.map(({ id, data }) => {
        if (getNote(db, account, id).notebaseId !== notebaseId) throw new ORPCError("NOT_FOUND")
        return updateNote(db, account, { notebaseRowId: id, data })
      }))
    }, "change"),
    record_review: tool("Grade a due card with the rating the reader supplied.", {
      cardId: id, rating: z.enum(["again", "hard", "good", "easy"]), durationMs: z.int().min(0), timezone,
    }, forward(router.srs.review), "change"),
  }
  const definitions = Object.entries(tools).map(([name, { spec }]) => ({ name, ...spec }))
  return {
    list: api.list.handler(({ context }) => {
      context.account()
      return { tools: definitions }
    }),
    call: api.call.handler(async ({ context, input }) => {
      context.account()
      if (!Object.hasOwn(tools, input.name)) return textResult("Unknown notebook tool.", true)
      const { schema, run } = tools[input.name]
      const args = schema.safeParse(input.arguments)
      if (!args.success) return textResult("Use the arguments from the tool schema.", true)
      try {
        return textResult(await run(args.data, context, input.origin))
      } catch (error) {
        if (!(error instanceof ORPCError) || error.status === 401 || error.status >= 500) throw error
        return textResult({ error: error.code }, true)
      }
    }),
  }
}
