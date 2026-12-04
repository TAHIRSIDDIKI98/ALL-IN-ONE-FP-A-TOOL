-- OneFP&A M4 Launch Scale — Retention Policies & Cold Fiscal-Year Archive (Migration 0018, DEC-040, SPEC §8.2, RETN1–RETN3)
-- Opens tables #52–#53:
--   52. data_retention_policy (class-based retention SLAs with 7-year immutable audit_trail guarantee)
--   53. fiscal_year_archive (cold archive & warm restore snapshots keyed to hard-closed fiscal years + chained audit trail)
-- Also adds covering B-tree index on gl_line (company_id, account_id, period_id) for <300ms paged trial-balance queries.

-- 52. data_retention_policy (RETN1, §11.11)
CREATE TABLE data_retention_policy (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES company(id),
  data_class            text NOT NULL CHECK (data_class IN ('gl_actuals', 'plan_scenarios', 'audit_trail', 'import_raw', 'simulation_runs')),
  active_retention_days int  NOT NULL CHECK (active_retention_days >= 1 AND active_retention_days <= 36500),
  archive_after_days    int  NOT NULL CHECK (archive_after_days >= active_retention_days AND archive_after_days <= 36500),
  delete_after_days     int  CHECK (delete_after_days IS NULL OR (delete_after_days > archive_after_days AND delete_after_days <= 36500)),
  hold_legal            boolean NOT NULL DEFAULT false,
  updated_by            uuid NOT NULL,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (data_class <> 'audit_trail' OR (delete_after_days IS NULL AND archive_after_days >= 2555)),
  CHECK (NOT hold_legal OR delete_after_days IS NULL),
  UNIQUE (company_id, id),
  UNIQUE (company_id, data_class),
  FOREIGN KEY (company_id, updated_by) REFERENCES membership(company_id, user_id)
);

-- 53. fiscal_year_archive (RETN2, RETN3)
CREATE TABLE fiscal_year_archive (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             uuid NOT NULL REFERENCES company(id),
  fiscal_year            int  NOT NULL CHECK (fiscal_year BETWEEN 1900 AND 2200),
  status                 text NOT NULL CHECK (status IN ('archived', 'restored')),
  storage_tier           text NOT NULL DEFAULT 'cold_archive' CHECK (storage_tier IN ('cold_archive', 'warm_restored')),
  entry_count            int  NOT NULL CHECK (entry_count >= 0),
  row_count              int  NOT NULL CHECK (row_count >= 0),
  total_debit            NUMERIC(28,6) NOT NULL CHECK (total_debit >= 0),
  total_credit           NUMERIC(28,6) NOT NULL CHECK (total_credit >= 0 AND total_debit = total_credit),
  revenue_total          NUMERIC(28,6) NOT NULL DEFAULT 0,
  net_income             NUMERIC(28,6) NOT NULL DEFAULT 0,
  closing_cash           NUMERIC(28,6) NOT NULL DEFAULT 0,
  by_line_json           jsonb NOT NULL DEFAULT '{}'::jsonb,
  archive_checksum       text NOT NULL CHECK (archive_checksum ~ '^[0-9a-f]{64}$'),
  reason                 text NOT NULL CHECK (btrim(reason) <> ''),
  archived_by            uuid NOT NULL,
  archived_at            timestamptz NOT NULL DEFAULT now(),
  archive_audit_entry_id uuid NOT NULL REFERENCES audit_log(id),
  restored_by            uuid,
  restored_at            timestamptz,
  restore_reason         text,
  restore_audit_entry_id uuid REFERENCES audit_log(id),
  CHECK (
    (status = 'archived' AND storage_tier = 'cold_archive' AND restored_by IS NULL AND restored_at IS NULL AND restore_reason IS NULL AND restore_audit_entry_id IS NULL)
    OR
    (status = 'restored' AND storage_tier = 'warm_restored' AND restored_by IS NOT NULL AND restored_at IS NOT NULL AND restore_reason IS NOT NULL AND btrim(restore_reason) <> '' AND restore_audit_entry_id IS NOT NULL)
  ),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, archived_by) REFERENCES membership(company_id, user_id),
  FOREIGN KEY (company_id, restored_by) REFERENCES membership(company_id, user_id)
);

CREATE UNIQUE INDEX uq_fiscal_year_archive_active
  ON fiscal_year_archive (company_id, fiscal_year)
  WHERE status = 'archived';

CREATE INDEX idx_fiscal_year_archive_company_year
  ON fiscal_year_archive (company_id, fiscal_year, archived_at DESC);

CREATE INDEX idx_gl_line_company_account_period
  ON gl_line (company_id, account_id, period_id);
