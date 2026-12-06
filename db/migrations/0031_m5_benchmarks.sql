-- Migration 0031: M5 Public Benchmarks v1
CREATE TABLE IF NOT EXISTS public_benchmark_series (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  vertical text NOT NULL,
  metric_key text NOT NULL,
  cohort_size integer NOT NULL CHECK (cohort_size >= 0),
  p25 NUMERIC(28,6),
  p50 NUMERIC(28,6),
  p75 NUMERIC(28,6),
  mean_value NUMERIC(28,6),
  status text NOT NULL CHECK (status IN ('published', 'suppressed')),
  vintage text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_public_benchmark_series_company ON public_benchmark_series(company_id);
