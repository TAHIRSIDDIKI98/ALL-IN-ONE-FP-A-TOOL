-- Migration 0043: Wave 11 Workspace Sync, Backups & AI Chat Threads (`DEC-048`)

CREATE TABLE IF NOT EXISTS workspace_sync_envelope (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$') ,
  manifest_json text NOT NULL,
  encrypted_payload text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS workspace_backup_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  snapshot_json text NOT NULL,
  label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS ai_chat_thread (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id text NOT NULL,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  messages_json text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, thread_id),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_sync_envelope_company ON workspace_sync_envelope(company_id);
CREATE INDEX IF NOT EXISTS idx_workspace_backup_snapshot_company ON workspace_backup_snapshot(company_id);
CREATE INDEX IF NOT EXISTS idx_ai_chat_thread_company ON ai_chat_thread(company_id, thread_id);
