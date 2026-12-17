import { randomUUID } from "node:crypto"
import { ORPCError } from "@orpc/server"
import {
  CARD_STATE_TO_SCHEDULE_STATUS,
  CARD_STATE_VALUES,
  DEFAULT_SRS_SCHEDULING_PARAMS,
  EMPTY_SCHEDULE_STATUS_COUNTS,
  getStudyDate,
  getStudyDateBounds,
  SRS_LONG_TERM_MEMORY_RETENTION_90_DAYS,
} from "@read-frog/definitions"
import { fsrs, Rating } from "ts-fsrs"
import { listBooks, requireRecord } from "./notebooks.js"

const defaults = DEFAULT_SRS_SCHEDULING_PARAMS
const scheduler = fsrs({
  request_retention: defaults.desiredRetention,
  maximum_interval: defaults.maximumInterval,
  enable_fuzz: defaults.enableFuzz,
  enable_short_term: defaults.enableShortTerm,
  learning_steps: defaults.learningSteps,
  relearning_steps: defaults.relearningSteps,
})
const ratings = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy }
const selectCard = `SELECT n.*, b.template, b.columns_json FROM notes n
  JOIN notebooks b ON n.account = b.account AND n.book = b.id WHERE n.account = ?`
const status = state => CARD_STATE_TO_SCHEDULE_STATUS[CARD_STATE_VALUES[state]]
const memory = card => ({ stability: card.stability, stabilityFast: 0, difficulty: card.difficulty })

function renderCard(row) {
  const card = JSON.parse(row.memory)
  const cells = JSON.parse(row.cells)
  const fields = JSON.parse(row.columns_json).map(column => String(cells[column.id] ?? ""))
  return {
    id: row.card, notebaseId: row.book, notebaseRowId: row.id, templateId: row.template, variantKey: "basic",
    state: CARD_STATE_VALUES[card.state], scheduleStatus: status(card.state),
    dueAt: new Date(row.due), lastReviewTime: card.last_review ? new Date(card.last_review) : null,
    retentionDays90: card.stability, ...memory(card), step: card.learning_steps,
    lapses: card.lapses, reps: card.reps, buriedAt: null,
    createdAt: new Date(row.created), updatedAt: new Date(Math.max(row.updated, Date.parse(card.last_review) || 0)),
    front: fields[0], back: fields.slice(1).join("\n"),
  }
}

function cardRow(db, account, id) {
  return requireRecord(db.prepare(selectCard + " AND n.card = ?").get(account, id))
}

function cards(db, account, { notebaseId, templateId, scheduleStatus, offset = 0, limit = -1 }) {
  const rows = db.prepare(selectCard + ` AND (? IS NULL OR n.book = ?) AND (? IS NULL OR b.template = ?)
    AND (? IS NULL OR CASE json_extract(n.memory,'$.state')
      WHEN 0 THEN 'new' WHEN 2 THEN 'review' ELSE 'learning' END = ?)
    ORDER BY n.due, n.card LIMIT ? OFFSET ?`)
    .all(account, notebaseId ?? null, notebaseId ?? null, templateId ?? null, templateId ?? null,
      scheduleStatus ?? null, scheduleStatus ?? null, limit < 0 ? -1 : limit + 1, offset)
  const hasMore = limit > 0 && rows.length > limit
  if (hasMore) rows.pop()
  return { items: rows.map(renderCard), hasMore }
}

function review(db, account, { cardId, id = randomUUID(), rating, durationMs }) {
  const row = cardRow(db, account, cardId)
  const existing = db.prepare("SELECT * FROM reviews WHERE account = ? AND id = ?").get(account, id)
  if (existing) {
    const revlog = JSON.parse(existing.log)
    if (existing.card !== cardId || revlog.rating !== rating) throw new ORPCError("CONFLICT")
    return { card: renderCard(row), revlog, created: false, txid: null }
  }
  const now = new Date()
  if (row.due > +now) throw new ORPCError("CONFLICT", { message: "Card already scheduled" })
  const before = JSON.parse(row.memory)
  const { card } = scheduler.next(before, now, ratings[rating])
  const revlog = {
    id, notebaseId: row.book, cardId, rating, state: CARD_STATE_VALUES[before.state],
    stability: before.stability, afterScheduleStatus: status(card.state),
    afterMemoryState: memory(card), retentionDays90: before.stability, afterRetentionDays90: card.stability,
    reviewedAt: now, durationMs, createdAt: now,
    fsrsReviewLogSnapshot: {
      rating: ratings[rating], state: before.state, scheduleStatus: status(before.state),
      dueAt: before.due, lastReviewAt: before.last_review ?? null, ...memory(before),
      learningSteps: before.learning_steps, review: now.toISOString(),
    },
  }
  db.prepare("INSERT INTO reviews(account, id, card, book, reviewed, log) VALUES (?, ?, ?, ?, ?, ?)")
    .run(account, id, cardId, row.book, +now, JSON.stringify(revlog))
  db.prepare("UPDATE notes SET memory = ?, due = ? WHERE account = ? AND card = ?")
    .run(JSON.stringify(card), +card.due, account, cardId)
  return { card: renderCard(cardRow(db, account, cardId)), revlog, created: true, txid: +now }
}

const forBook = (input, id) => !input.notebaseIds || input.notebaseIds.includes(id)

function schedule(db, account, input) {
  const counts = {}
  for (const { id } of listBooks(db, account)) {
    if (forBook(input, id)) counts[id] = { ...EMPTY_SCHEDULE_STATUS_COUNTS }
  }
  const now = Date.now()
  const { start, end } = getStudyDateBounds(getStudyDate(now, input.timezone), input.timezone)
  const due = db.prepare(`SELECT book, json_extract(memory,'$.state') AS state, count(*) AS n
    FROM notes WHERE account = ? AND due <= ? GROUP BY book, state`)
  for (const { book, state, n } of due.all(account, now)) {
    if (counts[book]) counts[book][status(state)] += n
  }
  const today = db.prepare(`SELECT book, json_extract(log,'$.state') AS state, count(*) AS n
    FROM reviews WHERE account = ? AND reviewed >= ? AND reviewed < ? GROUP BY book, state`)
  const limits = Object.fromEntries(Object.keys(counts).map(id =>
    [id, { new: defaults.newPerDay, review: defaults.reviewsPerDay }]))
  for (const { book, state, n } of today.all(account, +start, +end)) {
    if (limits[book] && state in limits[book]) limits[book][state] -= n
  }
  const backlog = {}
  for (const [book, pending] of Object.entries(counts)) {
    const dailyLimit = defaults.reviewsPerDay
    const overdueReviewCount = pending.review
    backlog[book] = { overdueReviewCount, dailyLimit, backlogDays: Math.ceil(overdueReviewCount / dailyLimit) }
    for (const type of ["new", "review"]) pending[type] = Math.max(0, Math.min(pending[type], limits[book][type]))
  }
  return { counts, backlog }
}

function progress(db, account, input) {
  const activity = new Map()
  const growth = new Map()
  const learned = new Set()
  let baseTotal = 0
  const mastered = days => Number(days >= SRS_LONG_TERM_MEMORY_RETENTION_90_DAYS)
  const rows = db.prepare("SELECT book, card, reviewed, log FROM reviews WHERE account = ? ORDER BY reviewed")
  for (const { book, card, reviewed, log } of rows.iterate(account)) {
    if (!forBook(input, book)) continue
    const date = getStudyDate(reviewed, input.timezone)
    if (date > input.to) break
    const entry = JSON.parse(log)
    const delta = mastered(entry.afterRetentionDays90) - mastered(entry.retentionDays90)
    if (date < input.from) {
      baseTotal += delta
      continue
    }
    if (entry.state === "new") learned.add(card)
    const item = activity.get(date) ?? { date, answers: 0, durationMs: 0 }
    item.answers++
    item.durationMs += entry.durationMs
    activity.set(date, item)
    if (delta) growth.set(date, (growth.get(date) ?? 0) + delta)
  }
  return {
    srs: { learnedCards: learned.size, daily: [...activity.values()] },
    growth: { baseTotal, daily: Array.from(growth, ([date, delta]) => ({ date, delta })) },
  }
}

function noteActivity(db, account, input) {
  const notes = new Map()
  for (const row of db.prepare("SELECT book, created FROM notes WHERE account = ? ORDER BY created").iterate(account)) {
    if (!forBook(input, row.book)) continue
    const date = getStudyDate(row.created, input.timezone)
    if (date > input.to) break
    if (date < input.from) continue
    notes.set(date, (notes.get(date) ?? 0) + 1)
  }
  return { daily: Array.from(notes, ([date, count]) => ({ date, notes: count })) }
}

export function study(api, store) {
  const { db } = store
  return {
    card: {
      get: api.card.get.handler(({ context, input }) => renderCard(cardRow(db, context.account().id, input.id))),
      list: api.card.list.handler(({ context, input }) => cards(db, context.account().id, input)),
    },
    srs: {
      scheduleStatusStats: api.srs.scheduleStatusStats.handler(({ context, input }) =>
        schedule(db, context.account().id, input).counts),
      review: api.srs.review.handler(({ context, input }) =>
        store.transaction(() => review(db, context.account().id, input))),
    },
    stats: {
      activity: api.stats.activity.handler(({ context, input }) => {
        const { id } = context.account()
        return { srs: progress(db, id, input).srs, notebase: noteActivity(db, id, input) }
      }),
      srsMemoryGrowth: api.stats.srsMemoryGrowth.handler(({ context, input }) =>
        progress(db, context.account().id, input).growth),
      backlogStats: api.stats.backlogStats.handler(({ context, input }) =>
        schedule(db, context.account().id, input).backlog),
    },
    masteryGoal: {
      get: api.masteryGoal.get.handler(({ context }) =>
        db.prepare("SELECT target FROM goals WHERE account = ?").get(context.account().id) ?? { target: null }),
      update: api.masteryGoal.update.handler(({ context, input }) => {
        db.prepare("INSERT INTO goals VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET target = excluded.target")
          .run(context.account().id, input.target)
        return input
      }),
    },
  }
}
