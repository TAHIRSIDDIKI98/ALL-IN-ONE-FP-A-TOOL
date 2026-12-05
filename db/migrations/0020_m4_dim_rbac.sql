-- 0020_m4_dim_rbac.sql
CREATE TABLE IF NOT EXISTS dimension_access_policy (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  dimension_kind text NOT NULL CHECK (dimension_kind IN ('department', 'entity')),
  dimension_code text NOT NULL,
  effect text NOT NULL CHECK (effect IN ('allow', 'deny')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, user_id, dimension_kind, dimension_code),
  FOREIGN KEY (company_id, user_id) REFERENCES membership(company_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, created_by) REFERENCES membership(company_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_dimension_access_policy_company_user ON dimension_access_policy(company_id, user_id);
