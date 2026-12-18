import { DatabaseSync } from "node:sqlite"
import { randomBytes, randomUUID, createHash } from "node:crypto"
import { requireValue } from "./errors.js"

const tokenHash = token => createHash("sha256").update(token).digest("hex")

// Never yield inside the transaction. There is a single connection for all requests.
function transaction(db, operation) {
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = operation()
    db.exec("COMMIT")
    return result
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

export function openStore(path, sessionDays = 30, defaultPlan = "ultra") {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      salt BLOB NOT NULL,
      verifier BLOB NOT NULL,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS google_identities (
      subject TEXT PRIMARY KEY,
      account_id TEXT UNIQUE NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      wrapped_key BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS account_sessions ON sessions(account_id, expires_at);
    CREATE TABLE IF NOT EXISTS plans (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      plan TEXT NOT NULL CHECK(plan IN ('free', 'pro', 'ultra')),
      until_ms INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS daily_requests (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      day INTEGER NOT NULL,
      used INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS documents (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      revision INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY(account_id, name)
    ) STRICT;
  `)

  // Version 1 stored only a token digest. Devices need a separate public id.
  transaction(db, () => {
    const columns = db.prepare("PRAGMA table_info(accounts)").all().map(row => row.name)
    if (!columns.includes("password_key")) {
      db.exec("ALTER TABLE accounts ADD COLUMN password_key BLOB")
    }
    if (!columns.includes("avatar")) db.exec("ALTER TABLE accounts ADD COLUMN avatar TEXT")
    if (!db.prepare("PRAGMA table_info(sessions)").all().some(row => row.name === "public_id")) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN public_id TEXT;
        ALTER TABLE sessions ADD COLUMN user_agent TEXT;
        ALTER TABLE sessions ADD COLUMN last_seen INTEGER;
        UPDATE sessions SET public_id = lower(hex(randomblob(16))), last_seen = created_at;
        CREATE UNIQUE INDEX session_public_id ON sessions(public_id);
      `)
    }
  })
  const readAccount = db.prepare("SELECT id, salt, verifier, password_key AS passwordKey FROM accounts WHERE email = ?")
  const currentPassword = db.prepare("SELECT 1 FROM accounts WHERE id = ? AND salt = ?")
  const accountByToken = db.prepare(`
    SELECT a.id, a.email, a.created_at AS createdAt, s.public_id AS sessionId,
      s.created_at AS signedInAt, s.last_seen AS lastSeen, s.expires_at AS expiresAt,
      p.plan, p.until_ms AS planUntil, length(a.verifier) > 0 AS hasPassword
    FROM sessions s JOIN accounts a ON s.account_id = a.id
    LEFT JOIN plans p ON p.account_id = a.id
    WHERE s.digest = ? AND s.expires_at > ?
  `)
  const revisionFor = db.prepare("SELECT revision FROM accounts WHERE id = ?")
  const changedSince = db.prepare(`
    SELECT name, revision, payload FROM documents WHERE account_id = ? AND revision > ?
  `)
  const updateDocument = db.prepare(`
    INSERT INTO documents(account_id, name, revision, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id, name) DO UPDATE SET
      revision = excluded.revision, payload = excluded.payload
  `)

  function bindGoogle(id, { subject, email, wrappedKey }) {
    const existing = readAccount.get(email)
    requireValue(!existing || existing.id === id, 409, "google_conflict")
    const result = db.prepare(`
      INSERT INTO google_identities(subject, account_id, email, wrapped_key)
      VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(subject, id, email, wrappedKey)
    requireValue(result.changes === 1, 409, "google_conflict")
  }

  return {
    db,
    transaction: operation => transaction(db, operation),
    close: () => db.close(),
    health: () => db.prepare("SELECT 1 FROM accounts LIMIT 1").get(),
    lookup: email => readAccount.get(email),
    avatar: id => db.prepare("SELECT avatar FROM accounts WHERE id = ?").get(id).avatar,
    setAvatar(id, avatar) {
      db.prepare("UPDATE accounts SET avatar = ? WHERE id = ?").run(avatar, id)
      return { success: true }
    },
    googleAccount: subject => db.prepare(`
      SELECT a.id, a.email, g.wrapped_key AS wrappedKey FROM google_identities g
      JOIN accounts a ON a.id = g.account_id WHERE g.subject = ?
    `).get(subject),
    googleEmail: id => db.prepare("SELECT email FROM google_identities WHERE account_id = ?").get(id)?.email,
    bindGoogle: (id, identity, salt) => transaction(db, () => {
      requireValue(currentPassword.get(id, salt), 401, "invalid_credentials")
      bindGoogle(id, identity)
    }),
    changePassword(token, previous, { salt, verifier }, passwordKey) {
      return transaction(db, () => {
        const session = this.authenticate(token)
        const result = db.prepare(`
          UPDATE accounts SET salt = ?, verifier = ?, password_key = ? WHERE id = ? AND salt = ?
        `).run(salt, verifier, passwordKey, session.id, previous.salt)
        requireValue(result.changes === 1, 401, "invalid_credentials")
        return this.revokeDevices(session)
      })
    },
    authenticate(token) {
      const now = Date.now()
      const session = accountByToken.get(tokenHash(token), now)
      requireValue(session, 401, "unauthorized")
      if (session.lastSeen < now - 60_000) {
        db.prepare("UPDATE sessions SET last_seen = ? WHERE public_id = ?").run(now, session.sessionId)
      }
      session.plan ??= defaultPlan
      if (session.planUntil !== null && session.planUntil <= now) session.plan = "free"
      return session
    },
    identifyIPad(sessionId) {
      db.prepare(`UPDATE sessions SET user_agent = replace(user_agent, 'Macintosh', 'iPad')
        WHERE public_id = ? AND instr(user_agent, 'Macintosh') > 0`).run(sessionId)
    },
    devices(id) {
      return db.prepare(`SELECT public_id AS id, user_agent AS userAgent, created_at AS createdAt,
        last_seen AS updatedAt FROM sessions WHERE account_id = ? AND expires_at > ?
        ORDER BY last_seen DESC`).all(id, Date.now())
    },
    revokeDevices({ id, sessionId }, target) {
      if (target === undefined) {
        db.prepare("DELETE FROM sessions WHERE account_id = ? AND public_id != ?").run(id, sessionId)
      } else {
        requireValue(typeof target === "string" && target !== sessionId, 400, "invalid_device")
        const result = db.prepare("DELETE FROM sessions WHERE account_id = ? AND public_id = ?")
          .run(id, target)
        requireValue(result.changes === 1, 404, "device_not_found")
      }
      return { success: true }
    },
    usage(id, day) {
      return db.prepare("SELECT used FROM daily_requests WHERE account_id = ? AND day = ?")
        .get(id, day)?.used ?? 0
    },
    reserve(id, day, limit) {
      const result = db.prepare(`
        INSERT INTO daily_requests(account_id, day, used) VALUES (?, ?, 1)
        ON CONFLICT(account_id) DO UPDATE SET
          day = excluded.day, used = CASE WHEN day = excluded.day THEN used + 1 ELSE 1 END
        WHERE day != excluded.day OR ? = 0 OR used < ?
      `).run(id, day, limit, limit)
      return result.changes === 1
    },
    refund(id, day) {
      db.prepare("UPDATE daily_requests SET used = used - 1 WHERE account_id = ? AND day = ? AND used > 0")
        .run(id, day)
    },
    signOut(token) {
      db.prepare("DELETE FROM sessions WHERE digest = ?").run(tokenHash(token))
    },
    signIn(email, accountId, registration, userAgent = null, verifiedSalt) {
      const id = accountId ?? randomUUID()
      const token = randomBytes(32).toString("base64url")
      const now = Date.now()
      const expiresAt = now + sessionDays * 86_400_000
      return transaction(db, () => {
        if (registration) {
          if (registration.firstOnly) {
            requireValue(!db.prepare("SELECT 1 FROM accounts LIMIT 1").get(), 403, "registration_closed")
          }
          const created = db.prepare(`
            INSERT INTO accounts(id, email, salt, verifier, created_at, last_login_at)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING
          `).run(id, email, registration.salt, registration.verifier, now, now)
          requireValue(created.changes === 1, 409, "email_in_use")
          if (registration.google) bindGoogle(id, registration.google)
        } else {
          // A password change can complete while scrypt is running.
          if (verifiedSalt) requireValue(currentPassword.get(id, verifiedSalt), 401, "invalid_credentials")
          db.prepare("UPDATE accounts SET last_login_at = ? WHERE id = ?").run(now, id)
        }
        db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now)
        const sessionId = randomUUID()
        db.prepare(`INSERT INTO sessions(digest, account_id, created_at, expires_at, public_id, user_agent, last_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(tokenHash(token), id, now, expiresAt, sessionId, userAgent, now)
        return { id, email, token, sessionId, expiresAt }
      })
    },
    read(id, since) {
      const { revision } = revisionFor.get(id)
      requireValue(since <= revision, 409, "revision_ahead")
      const documents = {}
      for (const { name, ...document } of changedSince.all(id, since)) {
        documents[name] = document
      }
      return { revision, documents }
    },
    write(id, baseRevision, documents) {
      return transaction(db, () => {
        const result = db.prepare(`
          UPDATE accounts SET revision = revision + 1 WHERE id = ? AND revision = ?
        `).run(id, baseRevision)
        requireValue(result.changes === 1, 409, "stale_revision")
        const revision = baseRevision + 1
        for (const [name, payload] of Object.entries(documents)) {
          updateDocument.run(id, name, revision, payload)
        }
        return { revision }
      })
    },
  }
}
