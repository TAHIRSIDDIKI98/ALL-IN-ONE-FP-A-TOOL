-- M3 Dimensional Profitability Analytics Schema (MASTER_PROMPT §2.6, SPEC.md §7.9 WI-0053B, DEC-032)
-- Forward-only migration adding table #47:
--   47. dimension_allocation_rule (overhead pool allocation rules by project / customer / product)

CREATE TABLE dimension_allocation_rule (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  rule_key                text NOT NULL CHECK (char_length(trim(rule_key)) > 0),
  dimension_type          text NOT NULL CHECK (dimension_type IN ('project', 'customer', 'product')),
  source_account_pattern  text NOT NULL CHECK (char_length(trim(source_account_pattern)) > 0),
  allocation_method       text NOT NULL CHECK (allocation_method IN ('revenue_share', 'headcount_share', 'equal_weight', 'fixed_pct')),
  pool_amount_override    numeric(28,6) CHECK (pool_amount_override IS NULL OR pool_amount_override >= 0),
  active                  boolean NOT NULL DEFAULT true,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, dimension_type, rule_key),
  FOREIGN KEY (company_id, created_by) REFERENCES membership(company_id, user_id) ON DELETE SET NULL
);

CREATE INDEX idx_dimension_allocation_rule_company
  ON dimension_allocation_rule (company_id, dimension_type, rule_key);
