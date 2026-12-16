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

export function openStore(path, sessionDays) {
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
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS documents (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      revision INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY(account_id, name)
    ) STRICT;
  `)

  const readAccount = db.prepare("SELECT id, salt, verifier FROM accounts WHERE email = ?")
  const accountByToken = db.prepare(`
    SELECT a.id, a.email, s.expires_at AS expiresAt
    FROM sessions s JOIN accounts a ON s.account_id = a.id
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

  return {
    close: () => db.close(),
    health: () => db.prepare("SELECT 1 FROM accounts LIMIT 1").get(),
    lookup: email => readAccount.get(email),
    authenticate(token) {
      const session = accountByToken.get(tokenHash(token), Date.now())
      requireValue(session, 401, "unauthorized")
      return session
    },
    signOut(token) {
      db.prepare("DELETE FROM sessions WHERE digest = ?").run(tokenHash(token))
    },
    signIn(email, accountId, registration) {
      const id = accountId ?? randomUUID()
      const token = randomBytes(32).toString("base64url")
      const now = Date.now()
      const expiresAt = now + sessionDays * 86_400_000
      return transaction(db, () => {
        if (registration) {
          const created = db.prepare(`
            INSERT INTO accounts(id, email, salt, verifier, created_at, last_login_at)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING
          `).run(id, email, registration.salt, registration.verifier, now, now)
          requireValue(created.changes === 1, 409, "email_in_use")
        } else {
          db.prepare("UPDATE accounts SET last_login_at = ? WHERE id = ?").run(now, id)
        }
        db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now)
        db.prepare("INSERT INTO sessions(digest, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
          .run(tokenHash(token), id, now, expiresAt)
        return { id, email, token, expiresAt }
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
