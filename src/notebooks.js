import { randomUUID } from "node:crypto"
import { ORPCError } from "@orpc/server"
import { DEFAULT_SRS_SCHEDULING_PARAMS } from "@read-frog/definitions"
import { createEmptyCard } from "ts-fsrs"

export function initializeNotebooks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notebooks (
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      columns_json TEXT NOT NULL,
      template TEXT NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      PRIMARY KEY(account, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS notes (
      account TEXT NOT NULL,
      id TEXT NOT NULL,
      book TEXT NOT NULL,
      cells TEXT NOT NULL,
      origin TEXT NOT NULL,
      via TEXT NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      card TEXT NOT NULL,
      due INTEGER NOT NULL,
      memory TEXT NOT NULL,
      PRIMARY KEY(account, id),
      UNIQUE(account, card),
      FOREIGN KEY(account, book) REFERENCES notebooks(account, id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS notes_by_book ON notes(account, book, created);
    CREATE INDEX IF NOT EXISTS cards_by_due ON notes(account, due);
    CREATE TABLE IF NOT EXISTS reviews (
      account TEXT NOT NULL,
      id TEXT NOT NULL,
      card TEXT NOT NULL,
      book TEXT NOT NULL,
      reviewed INTEGER NOT NULL,
      log TEXT NOT NULL,
      PRIMARY KEY(account, id),
      FOREIGN KEY(account, card) REFERENCES notes(account, card) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS review_dates ON reviews(account, reviewed);
    CREATE TABLE IF NOT EXISTS goals (
      account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      target INTEGER
    ) STRICT;
  `)
}

export function requireRecord(row) {
  if (!row) throw new ORPCError("NOT_FOUND")
  return row
}

export function listBooks(db, account) {
  return db.prepare("SELECT id, name FROM notebooks WHERE account = ? ORDER BY created, id")
    .all(account).map(book => ({ ...book, srsSleepingAt: null }))
}

export function bookSchema(db, account, id) {
  const book = requireRecord(db.prepare("SELECT * FROM notebooks WHERE account = ? AND id = ?").get(account, id))
  return {
    id, name: book.name, updatedAt: new Date(book.updated),
    notebaseColumns: JSON.parse(book.columns_json).map((column, position) => ({
      ...column, notebaseId: id, position, isPrimary: position === 0, width: null, wrap: true,
      createdAt: new Date(book.created), updatedAt: new Date(book.updated),
    })),
  }
}

function createBook(db, account, { id = randomUUID(), name, options }) {
  const columns = options?.initialColumns ?? [
    { name: "Front", config: { type: "string" } },
    { name: "Back", config: { type: "string" } },
  ]
  const fields = columns.map(column => ({ ...column, id: column.id ?? randomUUID() }))
  if (!name.trim() || fields.length > 100 || new Set(fields.map(column => column.id)).size !== fields.length
      || fields.some(column => !["number", "string"].includes(column.config.type))) {
    throw new ORPCError("BAD_REQUEST")
  }
  const now = Date.now()
  const added = db.prepare(`INSERT INTO notebooks(account, id, name, columns_json, template, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account, id) DO NOTHING`)
    .run(account, id, name, JSON.stringify(fields), randomUUID(), now, now)
  if (!added.changes) throw new ORPCError("CONFLICT")
  const rows = options?.initialRow ? [options.initialRow] : options?.initialRows
  if (rows) createNotes(db, account, id, rows)
  const defaults = DEFAULT_SRS_SCHEDULING_PARAMS
  return {
    notebase: {
      id, userId: account, name, createdAt: new Date(now), updatedAt: new Date(now),
      srsNewPerDay: defaults.newPerDay, srsReviewsPerDay: defaults.reviewsPerDay,
      srsDesiredRetention: defaults.desiredRetention, srsEnableShortTerm: defaults.enableShortTerm,
      srsMaximumInterval: defaults.maximumInterval, srsLearningSteps: defaults.learningSteps,
      srsRelearningSteps: defaults.relearningSteps, srsLeechThreshold: defaults.leechThreshold,
      srsEnableFuzz: defaults.enableFuzz, srsWeights: null, srsModelVersion: "FSRS-6",
      srsSleepingAt: null, srsSleepSource: null,
    },
    txid: now,
  }
}

function checkedCells(columns, cells = {}) {
  const types = new Map(columns.map(column => [column.id, column.config.type]))
  for (const [key, value] of Object.entries(cells)) {
    if (!types.has(key) || (value !== null && typeof value !== types.get(key))) {
      throw new ORPCError("CELL_VALIDATION_FAILED", { status: 422 })
    }
  }
  return cells
}

function note(row) {
  return {
    id: row.id, notebaseId: row.book, position: row.position, cells: JSON.parse(row.cells),
    origin: JSON.parse(row.origin), createdVia: JSON.parse(row.via),
    createdAt: new Date(row.created), updatedAt: new Date(row.updated),
  }
}

export function getNote(db, account, id) {
  return note(requireRecord(db.prepare("SELECT rowid AS position, * FROM notes WHERE account = ? AND id = ?").get(account, id)))
}

export function createNotes(db, account, book, rows, chat = false) {
  const columns = bookSchema(db, account, book).notebaseColumns
  const insert = db.prepare(`INSERT INTO notes(account, id, book, cells, origin, via, created, updated, card, due, memory)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account, id) DO NOTHING`)
  const via = JSON.stringify({ client: "extension", ...(chat && { surface: "chat" }) })
  return rows.map(({ id = randomUUID(), cells, origin }) => {
    const now = Date.now()
    const values = checkedCells(columns, cells)
    const result = insert.run(account, id, book, JSON.stringify(values), JSON.stringify(origin ?? null), via,
      now, now, randomUUID(), now, JSON.stringify(createEmptyCard(new Date(now))))
    const saved = getNote(db, account, id)
    if (!result.changes && (saved.notebaseId !== book || JSON.stringify(saved.cells) !== JSON.stringify(values))) {
      throw new ORPCError("CONFLICT")
    }
    return saved
  })
}

export function listNotes(db, account, { notebaseId, limit = -1, offset = 0, query }) {
  if (notebaseId) bookSchema(db, account, notebaseId)
  const rows = db.prepare(`SELECT rowid AS position, * FROM notes
    WHERE account = ? AND (? IS NULL OR book = ?)
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM json_each(notes.cells) WHERE instr(lower(value), lower(?)) > 0))
    ORDER BY created DESC, rowid DESC LIMIT ? OFFSET ?`)
    .all(account, notebaseId ?? null, notebaseId ?? null, query ?? null, query ?? null,
      limit < 0 ? -1 : limit + 1, offset)
  const hasMore = limit > 0 && rows.length > limit
  if (hasMore) rows.pop()
  return { items: rows.map(note), hasMore }
}

export function updateNote(db, account, { notebaseRowId, data }) {
  const original = getNote(db, account, notebaseRowId)
  if (data.expectedUpdatedAt && Date.parse(data.expectedUpdatedAt) !== original.updatedAt.getTime()) {
    throw new ORPCError("CONFLICT")
  }
  const columns = bookSchema(db, account, original.notebaseId).notebaseColumns
  const cells = { ...original.cells, ...checkedCells(columns, data.cells) }
  const updated = Math.max(Date.now(), +original.updatedAt + 1)
  db.prepare("UPDATE notes SET cells = ?, updated = ? WHERE account = ? AND id = ?")
    .run(JSON.stringify(cells), updated, account, notebaseRowId)
  return { ...getNote(db, account, notebaseRowId), txid: updated }
}

export function notebooks(api, store) {
  const { db } = store
  return {
    notebase: {
      list: api.notebase.list.handler(({ context }) => listBooks(db, context.account().id)),
      getSchema: api.notebase.getSchema.handler(({ context, input }) =>
        bookSchema(db, context.account().id, input.id)),
      create: api.notebase.create.handler(({ context, input }) =>
        store.transaction(() => createBook(db, context.account().id, input))),
      delete: api.notebase.delete.handler(({ context, input }) => {
        const deleted = db.prepare("DELETE FROM notebooks WHERE account = ? AND id = ?").run(context.account().id, input.id)
        requireRecord(deleted.changes)
        return { id: input.id, txid: Date.now() }
      }),
    },
    notebaseRow: {
      list: api.notebaseRow.list.handler(({ context, input }) => listNotes(db, context.account().id, input)),
      get: api.notebaseRow.get.handler(({ context, input }) => getNote(db, context.account().id, input.id)),
      create: api.notebaseRow.create.handler(({ context, input }) => store.transaction(() => ({
        note: createNotes(db, context.account().id, input.notebaseId, [input.data])[0], txid: Date.now(),
      }))),
      createMany: api.notebaseRow.createMany.handler(({ context, input }) => store.transaction(() => ({
        items: createNotes(db, context.account().id, input.notebaseId, input.rows), txid: Date.now(),
      }))),
      update: api.notebaseRow.update.handler(({ context, input }) =>
        store.transaction(() => updateNote(db, context.account().id, input))),
      delete: api.notebaseRow.delete.handler(({ context, input }) => {
        const deleted = db.prepare("DELETE FROM notes WHERE account = ? AND id = ?")
          .run(context.account().id, input.notebaseRowId)
        requireRecord(deleted.changes)
        return { id: input.notebaseRowId, txid: Date.now() }
      }),
    },
  }
}
