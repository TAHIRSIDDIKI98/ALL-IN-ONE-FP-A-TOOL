-- M3 Long-Range 3-5Yr Plan & Cited MD&A Bridge Schema (MASTER_PROMPT §2.6, SPEC.md §7.10 WI-0054B, DEC-033)
-- Forward-only migration adding table #48:
--   48. long_range_plan (multi-year 3..5Yr assumptions, opening BS snapshot, approval status & audit trail)

CREATE TABLE long_range_plan (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  plan_name         text NOT NULL CHECK (char_length(trim(plan_name)) > 0),
  horizon_years     int  NOT NULL CHECK (horizon_years IN (3, 4, 5)),
  opening_bs_json   jsonb NOT NULL,
  assumptions_json  jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'locked')),
  approved_by       uuid,
  approved_at       timestamptz,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, plan_name),
  FOREIGN KEY (company_id, created_by) REFERENCES membership(company_id, user_id) ON DELETE SET NULL,
  FOREIGN KEY (company_id, approved_by) REFERENCES membership(company_id, user_id) ON DELETE SET NULL
);

CREATE INDEX idx_long_range_plan_company_status
  ON long_range_plan (company_id, status, updated_at DESC);
