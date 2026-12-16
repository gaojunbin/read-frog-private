import { randomUUID } from "node:crypto"
import { ORPCError } from "@orpc/server"
import { resolveTranscriptVideo } from "@read-frog/definitions"
import { z } from "zod"
import { providerRequest } from "./services.js"

const dayMs = 86400000
const jobTTL = 30 * 60000
const content = z.object({
  lang: z.string().max(35).optional(),
  content: z.array(z.object({
    offset: z.number().min(0), duration: z.number().min(0), text: z.string(),
  })).min(1),
})

function summary(row) {
  return {
    id: row.id, platform: row.platform, videoId: row.video, url: row.url, status: row.status,
    title: null, durationSec: row.duration, detectedLanguage: row.lang, error: null,
    createdAt: new Date(row.created), updatedAt: new Date(row.updated),
  }
}

function quota(db, config, { id, plan }) {
  const day = Math.floor(Date.now() / dayMs)
  const resetAt = new Date((day + 1) * dayMs).toISOString()
  const limitMinutes = plan === "free" || !config ? 0 : config.dailyMinutes
  const row = db.prepare(`SELECT
    coalesce(sum(CASE WHEN status = 'completed' THEN charged ELSE 0 END), 0) AS used,
    coalesce(sum(charged), 0) AS committed FROM transcripts
    WHERE account = ? AND created >= ? AND status != 'failed'`).get(id, day * dayMs)
  const totals = {
    usedMinutes: Math.ceil(row.used / 60), limitMinutes,
    remainingMinutes: Math.max(0, limitMinutes - Math.ceil(row.committed / 60)),
  }
  return { ...totals, plan, pools: [{ ...totals, id: "daily", resetAt, expiresAt: null }] }
}

function reserve(db, config, account, input, errors) {
  const { platform, videoId, url } = resolveTranscriptVideo(input)
  if (!["youtube", "xcom"].includes(platform)) throw new ORPCError("BAD_REQUEST")
  const prior = db.prepare(`SELECT * FROM transcripts WHERE account = ? AND platform = ? AND video = ?
    AND status != 'failed' AND duration = ?`).get(account.id, platform, videoId, input.durationSec)
  if (prior) return { row: prior, reused: true }
  const { remainingMinutes, limitMinutes } = quota(db, config, account)
  if (input.durationSec > limitMinutes * 60) throw errors.VIDEO_TRANSCRIPTION_UNSUPPORTED_LENGTH()
  if (input.durationSec > remainingMinutes * 60) throw errors.VIDEO_TRANSCRIPTION_QUOTA_EXCEEDED()
  const now = Date.now()
  const row = db.prepare(`INSERT INTO transcripts
    (account, id, platform, video, url, status, duration, charged, created, updated)
    VALUES (?, ?, ?, ?, ?, 'processing', ?, ?, ?, ?) RETURNING *`)
    .get(account.id, randomUUID(), platform, videoId, url, input.durationSec, input.durationSec, now, now)
  return { row, reused: false }
}

async function refresh(db, config, row, signal) {
  const url = new URL(config.baseURL + "/transcript")
  if (row.job) {
    url.pathname += "/" + encodeURIComponent(row.job)
  } else {
    url.searchParams.set("url", row.url)
    url.searchParams.set("mode", "auto")
    url.searchParams.set("text", "false")
  }
  let status = "processing"
  let job = row.job
  let segments
  let lang = null
  let charged = row.charged
  try {
    const headers = config.apiKey ? { "x-api-key": config.apiKey } : {}
    const response = await providerRequest(url, { headers }, signal, 110000)
    if (response.status === "failed") {
      status = "failed"
    } else if (Array.isArray(response.content)) {
      const data = content.parse(response)
      lang = data.lang ?? null
      segments = data.content.map(({ offset, duration, text }) => ({
        start: offset / 1000, end: (offset + duration) / 1000, text,
      }))
      const end = segments.reduce((max, segment) => Math.max(max, segment.end), 0)
      charged = Math.max(row.duration, Math.ceil(end))
      status = "completed"
    } else if (!job) {
      job = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/).parse(response.jobId)
    }
  } catch {
    status = "failed"
  }
  // Concurrent pollers must not replace a completed transcript with an older response.
  return db.prepare(`UPDATE transcripts SET status = ?, job = ?, lang = ?, segments = ?, charged = ?, updated = ?
    WHERE account = ? AND id = ? AND status = 'processing' RETURNING *`)
    .get(status, job, lang, segments ? JSON.stringify(segments) : null, charged, Date.now(), row.account, row.id)
    ?? db.prepare("SELECT * FROM transcripts WHERE account = ? AND id = ?").get(row.account, row.id)
}

export function transcripts(api, store, config) {
  const { db } = store
  db.exec(`
    CREATE TABLE IF NOT EXISTS transcripts (
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id TEXT NOT NULL,
      platform TEXT NOT NULL, video TEXT NOT NULL, url TEXT NOT NULL,
      status TEXT NOT NULL, job TEXT, duration INTEGER NOT NULL, charged INTEGER NOT NULL,
      lang TEXT, segments TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(account, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS video_lookup ON transcripts(account, platform, video);
    CREATE INDEX IF NOT EXISTS video_usage ON transcripts(account, created);
  `)
  function readAccount(context, errors) {
    const account = context.account()
    if (errors && account.plan === "free") throw errors.VIDEO_TRANSCRIPTION_SUBSCRIPTION_REQUIRED()
    if (errors && !config) throw new ORPCError("SERVICE_UNAVAILABLE")
    db.prepare("UPDATE transcripts SET status = 'failed' WHERE account = ? AND status = 'processing' AND created < ?")
      .run(account.id, Date.now() - jobTTL)
    return account
  }
  function get({ context, input, errors }) {
    const { id } = readAccount(context, errors)
    const row = db.prepare("SELECT * FROM transcripts WHERE account = ? AND id = ?").get(id, input.id)
    if (!row) throw errors.VIDEO_TRANSCRIPT_NOT_FOUND()
    if (input.durationSec && row.duration !== input.durationSec) throw errors.VIDEO_TRANSCRIPTION_VIDEO_MISMATCH()
    return row
  }
  return {
    getUsage: api.getUsage.handler(({ context }) => quota(db, config, readAccount(context))),
    create: api.create.handler(async ({ context, input, signal, errors }) => {
      const account = readAccount(context, errors)
      const { row, reused } = store.transaction(() => reserve(db, config, account, input, errors))
      return summary(reused ? row : await refresh(db, config, row, signal))
    }),
    get: api.get.handler(async request => {
      const row = get(request)
      if (row.status !== "processing" || !row.job) return summary(row)
      return summary(await refresh(db, config, row, request.signal))
    }),
    getSubtitles: api.getSubtitles.handler(request => {
      const row = get(request)
      if (row.status !== "completed") throw request.errors.VIDEO_TRANSCRIPT_NOT_READY()
      return { id: row.id, detectedLanguage: row.lang, segments: JSON.parse(row.segments) }
    }),
  }
}
