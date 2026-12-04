import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

/**
 * Accounts, billing and request logs, in DATA_DIR/anydot.db. The relay's
 * older settings stay in their JSON files.
 *
 * Times are epoch milliseconds; token amounts are integers.
 */
const MIGRATIONS = [
  /* sql */ `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL,
    -- Canonical address (aliases folded): one account per mailbox.
    email_key TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    google_sub TEXT UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    created_ip TEXT NOT NULL DEFAULT '',
    last_login_at INTEGER,
    last_seen_at INTEGER,
    failed_logins INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    stripe_customer TEXT UNIQUE,
    -- Membership: valid while paid_until > now; quota resets every cycle.
    plan_id TEXT,
    paid_until INTEGER NOT NULL DEFAULT 0,
    cycle_end INTEGER NOT NULL DEFAULT 0,
    cycle_quota INTEGER NOT NULL DEFAULT 0,
    cycle_used INTEGER NOT NULL DEFAULT 0,
    trial_tokens INTEGER NOT NULL DEFAULT 0,
    trial_expires_at INTEGER NOT NULL DEFAULT 0,
    bonus_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    total_requests INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX users_created ON users(created_at);

  CREATE TABLE sessions (
    id_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE email_codes (
    email_key TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (email_key, purpose)
  );

  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    -- Minor units (分 / cents).
    price INTEGER NOT NULL,
    currency TEXT NOT NULL,
    monthly_tokens INTEGER NOT NULL,
    models TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    stripe_product TEXT,
    stripe_price TEXT,
    -- "price:currency" the Stripe price was made for; a change makes a new one.
    stripe_price_key TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE subscriptions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id TEXT,
    status TEXT NOT NULL,
    current_period_end INTEGER NOT NULL DEFAULT 0,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX subscriptions_user ON subscriptions(user_id);

  CREATE TABLE payments (
    id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    plan_id TEXT,
    kind TEXT NOT NULL,
    method TEXT NOT NULL DEFAULT '',
    amount INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    months INTEGER NOT NULL DEFAULT 1,
    stripe_session TEXT UNIQUE,
    stripe_invoice TEXT UNIQUE,
    stripe_payment_intent TEXT,
    stripe_subscription TEXT,
    created_at INTEGER NOT NULL,
    paid_at INTEGER,
    note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX payments_user ON payments(user_id);
  CREATE INDEX payments_created ON payments(created_at);
  CREATE INDEX payments_intent ON payments(stripe_payment_intent);

  -- Grants and adjustments (not per-request charges, those are in usage_log).
  CREATE TABLE ledger (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    tokens INTEGER NOT NULL DEFAULT 0,
    days INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX ledger_user ON ledger(user_id);

  CREATE TABLE usage_log (
    id INTEGER PRIMARY KEY,
    user_id INTEGER,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    status INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    stream INTEGER NOT NULL DEFAULT 0,
    ip TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX usage_at ON usage_log(at);
  CREATE INDEX usage_user_at ON usage_log(user_id, at);

  CREATE TABLE auth_events (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    ok INTEGER NOT NULL,
    user_id INTEGER,
    email TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX auth_events_at ON auth_events(at);
  CREATE INDEX auth_events_ip ON auth_events(ip, at);

  CREATE TABLE ip_bans (
    ip TEXT PRIMARY KEY,
    until INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE stripe_events (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    at INTEGER NOT NULL
  );

  -- Redeem codes used by accounts: one code, one account.
  CREATE TABLE redemptions (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    at INTEGER NOT NULL
  );
  `,
  /* 2: channels and the model catalog (what users see: models, never channels) */ `
  CREATE TABLE channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    -- Upstream base URL, normalized to end in /v1.
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE catalog_models (
    -- The id users and the apps call.
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('chat', 'image', 'video')),
    channel_id TEXT NOT NULL REFERENCES channels(id),
    -- The model id sent to the channel.
    upstream_model TEXT NOT NULL,
    vision INTEGER NOT NULL DEFAULT 0,
    reasoning INTEGER NOT NULL DEFAULT 0,
    -- Points: per 1000 input / output tokens, per request (or image), per video second.
    in_price REAL NOT NULL DEFAULT 0,
    out_price REAL NOT NULL DEFAULT 0,
    call_price REAL NOT NULL DEFAULT 0,
    second_price REAL NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX catalog_models_channel ON catalog_models(channel_id);
  `,
  /* 3: points charged per request */ `
  ALTER TABLE usage_log ADD COLUMN points INTEGER NOT NULL DEFAULT 0;
  `,
  /* 4: the web app's online data: conversations, messages, media, generation jobs */ `
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX conversations_user ON conversations(user_id, updated_at);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text TEXT NOT NULL DEFAULT '',
    thinking TEXT NOT NULL DEFAULT '',
    -- JSON array of media ids (images the user attached).
    media TEXT NOT NULL DEFAULT '[]',
    model_id TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    points INTEGER NOT NULL DEFAULT 0,
    -- streaming | done | stopped | error
    status TEXT NOT NULL DEFAULT 'done',
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_conversation ON messages(conversation_id, created_at);

  -- Files in object storage (R2) or on disk: uploads and generated images/videos.
  CREATE TABLE media (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('upload', 'image', 'video')),
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    -- 0 = kept until the user deletes it.
    expires_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX media_user ON media(user_id, created_at);
  CREATE INDEX media_expires ON media(expires_at);

  CREATE TABLE generations (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    model_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    params TEXT NOT NULL DEFAULT '{}',
    -- running | done | error
    status TEXT NOT NULL,
    -- JSON array of media ids.
    media TEXT NOT NULL DEFAULT '[]',
    points INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE INDEX generations_user ON generations(user_id, created_at);
  `,
  /* 5: archived conversations remain searchable and recoverable */
  `ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;`,
  `CREATE TABLE conversation_shares (
    token TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
    snapshot TEXT NOT NULL
  );`,
  `ALTER TABLE conversations ADD COLUMN parent_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;
   ALTER TABLE conversations ADD COLUMN parent_message_id TEXT;
   CREATE INDEX conversation_branches ON conversations(parent_id, parent_message_id);`,
  `ALTER TABLE generations ADD COLUMN conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;
   CREATE INDEX generations_conversation ON generations(conversation_id, created_at);`,
  `ALTER TABLE conversations ADD COLUMN temporary_until INTEGER NOT NULL DEFAULT 0;`,
  `CREATE TABLE conversation_documents (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    name TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL
  ); CREATE INDEX documents_conversation ON conversation_documents(conversation_id);`,
  `CREATE TABLE chat_projects(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, instructions TEXT NOT NULL);
   ALTER TABLE conversations ADD COLUMN project_id TEXT REFERENCES chat_projects(id) ON DELETE SET NULL;
   CREATE INDEX conversations_project ON conversations(project_id);`,
  `CREATE TABLE chat_preferences(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, enabled INTEGER NOT NULL, notes TEXT NOT NULL);`,
  `CREATE TABLE canvas_versions(message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, version INTEGER NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(message_id,version));`,
  `CREATE TABLE project_documents (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES chat_projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL
  ); CREATE INDEX documents_project ON project_documents(project_id);`,
  `ALTER TABLE chat_preferences ADD COLUMN remember INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE chat_memories(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, note TEXT NOT NULL, UNIQUE(user_id, note));`,
  `ALTER TABLE messages ADD COLUMN sources TEXT NOT NULL DEFAULT '[]';`,
  `CREATE TABLE research_tasks(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, status TEXT NOT NULL, steps TEXT NOT NULL);`,
  `ALTER TABLE chat_preferences ADD COLUMN auto_remember INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE chat_memories ADD COLUMN inferred INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE chat_memories ADD COLUMN category TEXT;
   UPDATE chat_memories SET category = CASE
     WHEN lower(note) IN ('简洁的回答','详细的回答','concise answers','detailed answers') THEN 'verbosity'
     WHEN lower(note) IN ('公制单位','英制单位','metric units','imperial units') THEN 'units'
     WHEN lower(note) IN ('用中文回答','用英文回答','用英语回答','用日语回答','answers in english','answers in chinese','answers in japanese') THEN 'language'
   END WHERE inferred = 1;
   DELETE FROM chat_memories WHERE category IS NOT NULL AND rowid NOT IN (
     SELECT max(rowid) FROM chat_memories WHERE category IS NOT NULL GROUP BY user_id, category
   );
   CREATE UNIQUE INDEX chat_memories_category ON chat_memories(user_id, category);`,
  /* tokens a chat request's per-request price covers */
  `ALTER TABLE catalog_models ADD COLUMN included_tokens INTEGER NOT NULL DEFAULT 0;`,
]

/** Opens (or creates) anydot.db in `dataDir`; ':memory:' for tests. */
export function openDb(dataDir: string | ':memory:'): Db {
  let path = ':memory:'
  if (dataDir !== ':memory:') {
    mkdirSync(dataDir, { recursive: true })
    path = join(dataDir, 'anydot.db')
  }
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  const version = row.user_version
  if (version > MIGRATIONS.length)
    throw new Error(`anydot.db is newer (v${version}) than this relay`)
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN')
    try {
      db.exec(MIGRATIONS[v]!)
      db.exec(`PRAGMA user_version = ${v + 1}`)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  return db
}

/** Runs `fn` in a transaction (nested calls join the outer one). */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
