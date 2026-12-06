-- Migration 0038: Wave 10 Desktop optional local↔cloud sync (WI-0098A, DESK1, D7)
-- Creates #83 desktop_sync_checkpoint. A checkpoint records the last agreed snapshot pair per
-- company/remote, so divergence can be detected by hash rather than by wall-clock ordering: the
-- system never resolves a conflict silently (no last-write-wins).

CREATE TABLE IF NOT EXISTS desktop_sync_checkpoint (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  remote_label text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('push', 'pull', 'bidirectional')),
  last_audit_hash text NOT NULL,
  local_snapshot_sha256 text NOT NULL,
  remote_snapshot_sha256 text NOT NULL,
  conflict_policy text NOT NULL DEFAULT 'manual_review'
    CHECK (conflict_policy IN ('manual_review', 'prefer_local', 'prefer_remote')),
  status text NOT NULL
    CHECK (status IN ('in_sync', 'local_ahead', 'remote_ahead', 'conflict', 'blocked')),
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_desktop_sync_checkpoint_company
  ON desktop_sync_checkpoint (company_id, synced_at DESC);
