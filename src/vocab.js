import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { ORPCError } from "@orpc/server"
import { VOCAB_LANGS } from "@read-frog/api-contract"
import { franc } from "franc"

const levels = { A1: 700, A2: 1500, B1: 3000, B2: 5000, C1: 9000, C2: 15000, unsure: 1500 }
const languages = new Map(Object.entries({
  eng: "en", cmn: "zh-Hans", jpn: "ja", spa: "es", fra: "fr", ita: "it", por: "pt-BR",
  cat: "ca", deu: "de", nld: "nl", swe: "sv", nob: "nb", fin: "fi", rus: "ru",
  ukr: "uk", pol: "pl", ces: "cs", mkd: "mk",
}))
const lists = new Map()

function ranks(lang) {
  const code = lang.split("-")[0]
  if (!lists.has(code)) {
    const data = gunzipSync(readFileSync(new URL("./ranks/" + code + ".gz", import.meta.url)))
    lists.set(code, new Map(data.toString().split("\n").map((word, i) => [word, i + 1])))
  }
  return lists.get(code)
}

function detect(block, text) {
  const hint = block.hint?.toLowerCase()
  const base = hint?.split("-")[0]
  if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(text)) return "ja"
  if (/\p{Script=Han}/u.test(text)) return /^zh-(hant|tw|hk|mo)/.test(hint) ? "zh-Hant" : "zh-Hans"
  if (base === "pt") return "pt-BR"
  if (base === "no") return "nb"
  if (base && base !== "und") return base
  const detected = franc(text)
  return detected === "und" ? undefined : languages.get(detected) ?? detected
}

function lemmaFor(word, lang, dictionary) {
  const lower = word.toLocaleLowerCase(lang)
  if (lang !== "en" || lower.length < 4) return lower
  const forms = [lower.replace(/ies$/, "y"), lower.replace(/(?:es|ed|ing)$/, ""),
    lower.replace(/(?:ing|ed)$/, "e"), lower.replace(/s$/, "")]
  return forms.find(form => form !== lower && dictionary.has(form)) ?? lower
}

function classify(block, profile, known, ask) {
  const { lang, v, thresholdRank } = profile
  const dictionary = ranks(lang)
  const words = new Map()
  for (const { segment, index, isWordLike } of new Intl.Segmenter(lang, { granularity: "word" }).segment(block.text)) {
    if (!isWordLike || !/\p{L}/u.test(segment) || segment.length > 64) continue
    const previous = words.get(segment)
    if (previous) {
      previous.at.push(index)
      continue
    }
    const lemma = lemmaFor(segment, lang, dictionary)
    if (!known.has(lemma)) words.set(segment, { w: segment, lemma, at: [index] })
  }
  const hard = []
  const candidates = []
  for (const entry of words.values()) {
    const rank = dictionary.get(entry.lemma) ?? Infinity
    if (rank > thresholdRank) hard.push(entry)
    if (ask && Math.abs(rank - thresholdRank) < thresholdRank * 0.3) candidates.push(entry)
  }
  const picked = candidates[Math.floor(Math.random() * candidates.length)]
  const result = { id: block.id, lang, v, hard }
  if (picked) result.ask = [{ ...picked, p: 1 / candidates.length }]
  return result
}

function saveEvents(db, account, events, seen) {
  const insert = db.prepare(`INSERT INTO word_events(account, id, lang, lemma, known, target, at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account, id) DO NOTHING`)
  const revise = db.prepare("UPDATE vocab SET v = v + 1 WHERE account = ? AND lang = ?")
  const touched = new Set()
  for (const event of events) {
    const { lang, kind, id } = event
    const lemma = event.lemma ?? (event.word && lemmaFor(event.word, lang, ranks(lang)))
    const known = kind === "known" || event.known ? 1 : kind === "save" || kind === "answer" ? 0 : null
    const saved = insert.run(account, id, lang, lemma ?? null, known, event.target ?? null, Math.min(Date.now(), Date.parse(event.at)))
    if (saved.changes && (known !== null || kind === "undo")) touched.add(lang)
  }
  for (const group of seen) {
    db.prepare("UPDATE vocab SET seen = seen + ? WHERE account = ? AND lang = ? AND v = ?")
      .run(group.words.length, account, group.lang, group.v)
  }
  for (const lang of touched) revise.run(account, lang)
}

function knownWords(db, account, lang) {
  const known = new Set()
  const records = db.prepare(`SELECT lemma, known FROM word_events e
    WHERE account = ? AND lang = ? AND known IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM word_events u WHERE u.account = e.account AND u.lang = e.lang AND u.target = e.id)
    ORDER BY at, rowid`)
  for (const record of records.iterate(account, lang)) {
    if (record.known) known.add(record.lemma)
    else known.delete(record.lemma)
  }
  return known
}

export function vocabulary(api, store) {
  const { db } = store
  db.exec(`
    CREATE TABLE IF NOT EXISTS vocab (
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      lang TEXT NOT NULL, level TEXT NOT NULL, thresholdRank INTEGER NOT NULL,
      v INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(account, lang)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS word_events (
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      id TEXT NOT NULL, lang TEXT NOT NULL, lemma TEXT, known INTEGER, target TEXT, at INTEGER NOT NULL,
      PRIMARY KEY(account, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS vocab_events ON word_events(account, lang, at);
    CREATE INDEX IF NOT EXISTS vocab_undo ON word_events(account, lang, target);
  `)
  const profiles = db.prepare("SELECT lang, level, thresholdRank, v FROM vocab WHERE account = ?")
  return {
    profiles: api.profiles.handler(({ context }) => ({ profiles: profiles.all(context.account().id) })),
    setLevel: api.setLevel.handler(({ context, input }) => {
      const { lang, level } = input
      return db.prepare(`INSERT INTO vocab(account, lang, level, thresholdRank, v) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(account, lang) DO UPDATE SET level = excluded.level,
          thresholdRank = excluded.thresholdRank, v = v + 1, seen = 0
        RETURNING lang, level, thresholdRank, v`).get(context.account().id, lang, level, levels[level])
    }),
    judge: api.judge.handler(({ context, input }) => {
      const { plan, id: account } = context.account()
      if (plan === "free") throw new ORPCError("FORBIDDEN")
      const { events = [], seen = [], blocks = [] } = input
      if (events.length || seen.length) store.transaction(() => saveEvents(db, account, events, seen))
      const levels = new Map(profiles.all(account).map(profile => [profile.lang, profile]))
      const missing = new Set()
      const known = new Map()
      const groups = new Map()
      for (const block of blocks) {
        if (block.group) groups.set(block.group, (groups.get(block.group) ?? "") + " " + block.text)
      }
      let ask = input.ask
      const judged = blocks.map(block => {
        const { id } = block
        const lang = detect(block, groups.get(block.group) ?? block.text)
        if (!lang) return { id, skip: "unsure" }
        if (lang.split("-")[0] === input.own?.split("-")[0]) return { id, lang, skip: "own" }
        if (!VOCAB_LANGS.includes(lang)) return { id, lang, skip: "unsupported" }
        if (!levels.has(lang)) {
          missing.add(lang)
          return { id, lang, skip: "level" }
        }
        if (!known.has(lang)) known.set(lang, knownWords(db, account, lang))
        const result = classify(block, levels.get(lang), known.get(lang), ask)
        if (result.ask) ask = false
        return result
      })
      return {
        acked: events.map(event => event.id), needsLevel: [...missing], blocks: judged,
        versions: Array.from(levels.values(), ({ lang, v }) => ({ lang, v })),
      }
    }),
  }
}
