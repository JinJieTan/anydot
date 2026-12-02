/**
 * Ordered schema migrations. Never edit a shipped entry; append a new one.
 *
 * Conventions (see docs/PLAN.md §6):
 * - primary keys are UUIDv7 text
 * - every row has created_at / updated_at / deleted_at (soft delete) / device_id
 * - messages are append-only; edits and regenerations create a new row with parent_id
 * - binary content lives in content-addressed blobs, rows only reference sha256
 */
const SYNC_COLUMNS = `
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  device_id  TEXT NOT NULL`

export const migrations: readonly string[] = [
  /* 1: initial schema */ `
  CREATE TABLE providers (
    id       TEXT PRIMARY KEY,
    name     TEXT NOT NULL,
    base_url TEXT NOT NULL,
    type     TEXT NOT NULL CHECK (type IN ('auto', 'openai', 'anthropic')),
    key_ref  TEXT,
    ${SYNC_COLUMNS}
  );

  CREATE TABLE models (
    id           TEXT PRIMARY KEY,
    provider_id  TEXT NOT NULL REFERENCES providers(id),
    model_id     TEXT NOT NULL,
    protocol     TEXT,
    capabilities TEXT NOT NULL DEFAULT '[]',
    display_name TEXT,
    ${SYNC_COLUMNS}
  );
  CREATE UNIQUE INDEX models_provider_model ON models(provider_id, model_id);

  CREATE TABLE projects (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    root_path        TEXT,
    instructions     TEXT,
    default_model_id TEXT REFERENCES models(id),
    permission_mode  TEXT NOT NULL DEFAULT 'ask',
    ${SYNC_COLUMNS}
  );

  CREATE TABLE conversations (
    id            TEXT PRIMARY KEY,
    project_id    TEXT REFERENCES projects(id),
    title         TEXT,
    model_id      TEXT REFERENCES models(id),
    system_prompt TEXT,
    params_json   TEXT NOT NULL DEFAULT '{}',
    ${SYNC_COLUMNS}
  );
  CREATE INDEX conversations_updated ON conversations(updated_at DESC);

  CREATE TABLE messages (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    parent_id       TEXT REFERENCES messages(id),
    role            TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
    parts_json      TEXT NOT NULL,
    model_id        TEXT,
    usage_json      TEXT,
    status          TEXT NOT NULL DEFAULT 'complete',
    ${SYNC_COLUMNS}
  );
  CREATE INDEX messages_conversation ON messages(conversation_id, id);

  CREATE TABLE blobs (
    sha256     TEXT PRIMARY KEY,
    mime       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE image_jobs (
    id              TEXT PRIMARY KEY,
    prompt          TEXT NOT NULL,
    params_json     TEXT NOT NULL DEFAULT '{}',
    model_id        TEXT,
    result_blob_ids TEXT NOT NULL DEFAULT '[]',
    status          TEXT NOT NULL DEFAULT 'pending',
    error           TEXT,
    ${SYNC_COLUMNS}
  );

  CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  /* 2: branches, enable flags, per-conversation thinking */ `
  ALTER TABLE conversations ADD COLUMN active_leaf_id TEXT;
  ALTER TABLE conversations ADD COLUMN thinking TEXT NOT NULL DEFAULT 'off';
  ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE providers ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE models ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE messages ADD COLUMN error TEXT;
  ALTER TABLE image_jobs ADD COLUMN source_blob_ids TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE image_jobs ADD COLUMN usage_json TEXT;
  CREATE INDEX messages_parent ON messages(parent_id);
  CREATE INDEX image_jobs_created ON image_jobs(created_at DESC);
  `,
  /* 3: devices paired for remote control (phones) */ `
  CREATE TABLE trusted_devices (
    device_id  TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    platform   TEXT,
    public_key TEXT NOT NULL,
    paired_at  INTEGER NOT NULL,
    last_seen  INTEGER,
    revoked_at INTEGER
  );
  `,
  /* 4: scheduled tasks; conversations running in their own git worktree */ `
  ALTER TABLE conversations ADD COLUMN worktree_path TEXT;
  ALTER TABLE conversations ADD COLUMN worktree_branch TEXT;

  CREATE TABLE schedules (
    id                   TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    project_id           TEXT REFERENCES projects(id),
    prompt               TEXT NOT NULL,
    cron                 TEXT NOT NULL,
    model_id             TEXT REFERENCES models(id),
    enabled              INTEGER NOT NULL DEFAULT 1,
    next_run_at          INTEGER,
    last_run_at          INTEGER,
    last_conversation_id TEXT,
    last_error           TEXT,
    ${SYNC_COLUMNS}
  );
  `,
  /* 3: built-in provider flag (the AnyDot default provider; cannot be deleted or re-pointed) */ `
  ALTER TABLE providers ADD COLUMN builtin INTEGER NOT NULL DEFAULT 0;
  UPDATE providers SET builtin = 1 WHERE rtrim(base_url, '/') LIKE '%/ctl/llm/v1';
  `,
]
