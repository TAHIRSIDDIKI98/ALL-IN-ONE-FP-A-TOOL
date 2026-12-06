-- Migration 0023: M4 Data Subject Rights (DSR) & Privacy Erasure Cascade
CREATE TABLE IF NOT EXISTS dsr_request (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  request_kind text NOT NULL CHECK (request_kind IN ('access', 'rectify', 'port', 'erase')),
  subject_email_hash text NOT NULL,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'in_review', 'completed', 'rejected')),
  requested_by uuid NOT NULL REFERENCES app_user(id),
  due_at timestamptz NOT NULL,
  completed_at timestamptz,
  result_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_dsr_request_company ON dsr_request(company_id);
