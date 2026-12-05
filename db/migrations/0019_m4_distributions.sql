-- Migration 0019: M4 Scheduled Distributions & Threshold Alerts (MASTER_PROMPT §8.4, WI-0063A)

ALTER TABLE job
  DROP CONSTRAINT IF EXISTS job_kind_check;

ALTER TABLE job
  ADD CONSTRAINT job_kind_check
  CHECK (kind IN (
    'notification.dispatch',
    'import.commit',
    'export.xlsx',
    'export.pdf',
    'export.pptx',
    'model.recalc',
    'sync.run',
    'ai.generate',
    'corpus.generate',
    'simulation.run',
    'export.board_pack'
  ));

CREATE TABLE IF NOT EXISTS report_schedule (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  name text NOT NULL,
  report_kind text NOT NULL CHECK (report_kind IN ('board_pack', 'statements', 'bva')),
  cron_expression text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'slack', 'teams', 'webhook')),
  target text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_by uuid NOT NULL REFERENCES app_user(id),
  last_dispatched_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS alert_rule (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  rule_key text NOT NULL,
  metric_key text NOT NULL,
  operator text NOT NULL CHECK (operator IN ('gt', 'lt', 'gte', 'lte')),
  threshold_value NUMERIC(28,6) NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'slack', 'teams', 'webhook')),
  target text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, rule_key)
);

CREATE INDEX IF NOT EXISTS idx_report_schedule_company_status ON report_schedule(company_id, status);
CREATE INDEX IF NOT EXISTS idx_alert_rule_company_status ON alert_rule(company_id, status);
