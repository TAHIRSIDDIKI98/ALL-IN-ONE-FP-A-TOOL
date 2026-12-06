-- Migration 0037: M6 Licensed Partner Benchmarks (WI-0093A, VERT3)
-- Creates #81 licensed_benchmark_feed and #82 licensed_benchmark_point. Percentiles are
-- NUMERIC(28,6) and the cohort-size floor is enforced in the database, not only in the API.

CREATE TABLE IF NOT EXISTS licensed_benchmark_feed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  partner_name text NOT NULL,
  license_id text NOT NULL,
  vintage text NOT NULL,
  vertical text NOT NULL,
  payload_sha256 text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'quarantined')),
  created_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS licensed_benchmark_point (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  feed_id uuid NOT NULL,
  metric_key text NOT NULL,
  p25 NUMERIC(28,6) NOT NULL,
  p50 NUMERIC(28,6) NOT NULL,
  p75 NUMERIC(28,6) NOT NULL,
  cohort_size integer NOT NULL CHECK (cohort_size >= 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, feed_id) REFERENCES licensed_benchmark_feed(company_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_licensed_benchmark_feed_company
  ON licensed_benchmark_feed (company_id, vintage);
CREATE INDEX IF NOT EXISTS idx_licensed_benchmark_point_feed
  ON licensed_benchmark_point (company_id, feed_id);
