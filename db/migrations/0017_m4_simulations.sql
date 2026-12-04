-- OneFP&A M4 Launch Scale — Seeded Monte Carlo & Tornado Sensitivity Schema (Migration 0017, DEC-039, SPEC §8.1)
-- Opens table #51:
--   51. simulation_run (immutable seeded Monte Carlo & Tornado sensitivity run ledger linked to job)
-- Also widens job_kind_check to permit 'simulation.run'.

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
    'simulation.run'
  ));

-- 51. simulation_run (job-backed deterministic simulation & sensitivity persistence — SPEC §8.1, FC4, JOB4)
CREATE TABLE simulation_run (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES company(id),
  job_id              uuid NOT NULL,
  created_by          uuid NOT NULL,
  idempotency_key     text NOT NULL CHECK (btrim(idempotency_key) <> ''),
  fiscal_year         int NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  scenario_name       text,
  target_account_code text,
  seed                bigint NOT NULL CHECK (seed >= 0 AND seed <= 4294967295),
  iteration_count     int NOT NULL CHECK (iteration_count >= 1 AND iteration_count <= 10000),
  currency_scale      smallint NOT NULL CHECK (currency_scale IN (0, 2, 3)),
  status              text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  progress_pct        int NOT NULL CHECK (progress_pct >= 0 AND progress_pct <= 100),
  disclosure          text NOT NULL CHECK (disclosure = 'Simulated Assumption Distribution'),
  base_outcome        NUMERIC(28,6) NOT NULL,
  min_outcome         NUMERIC(28,6) NOT NULL,
  p10                 NUMERIC(28,6) NOT NULL,
  p50                 NUMERIC(28,6) NOT NULL,
  p90                 NUMERIC(28,6) NOT NULL,
  max_outcome         NUMERIC(28,6) NOT NULL,
  mean_outcome        NUMERIC(28,6) NOT NULL,
  spread_p90_p10      NUMERIC(28,6) NOT NULL,
  result_checksum     text NOT NULL CHECK (char_length(result_checksum) = 64),
  request_payload     jsonb NOT NULL,
  tornado_rows        jsonb NOT NULL DEFAULT '[]'::jsonb,
  histogram_buckets   jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  CHECK (min_outcome <= p10 AND p10 <= p50 AND p50 <= p90 AND p90 <= max_outcome),
  UNIQUE (company_id, id),
  UNIQUE (company_id, idempotency_key),
  FOREIGN KEY (company_id, created_by) REFERENCES membership(company_id, user_id),
  FOREIGN KEY (company_id, job_id) REFERENCES job(company_id, id)
);

CREATE INDEX idx_simulation_run_company_created ON simulation_run (company_id, created_at DESC);
