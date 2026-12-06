-- Migration 0030: M5 Data Residency Pinning & Egress Guard (#71 residency_policy_event)

ALTER TABLE company ADD COLUMN IF NOT EXISTS data_region text NOT NULL DEFAULT 'us' CHECK (data_region IN ('us', 'eu', 'ap'));

CREATE TABLE IF NOT EXISTS residency_policy_event (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  event_kind text NOT NULL CHECK (event_kind IN ('egress_check','backup_verify','override_approved')),
  source_region text NOT NULL CHECK (source_region IN ('us','eu','ap')),
  target_region text NOT NULL CHECK (target_region IN ('us','eu','ap')),
  allowed boolean NOT NULL,
  reason text NOT NULL,
  actor_id uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_residency_event_company ON residency_policy_event(company_id);
