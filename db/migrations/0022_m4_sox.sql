-- Migration 0022: M4 SOX Segregation of Duties, Approval Matrix & Control Attestations

CREATE TABLE IF NOT EXISTS approval_matrix_rule (
    id uuid PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
    action_kind text NOT NULL CHECK (action_kind IN ('plan_approval', 'period_unlock', 'rectification')),
    min_amount NUMERIC(28,6) NOT NULL CHECK (min_amount >= 0),
    max_amount NUMERIC(28,6),
    required_role text NOT NULL CHECK (required_role IN ('approver', 'owner')),
    created_by uuid NOT NULL REFERENCES app_user(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS control_attestation (
    id uuid PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
    fiscal_period_code text NOT NULL,
    control_key text NOT NULL,
    statement_text text NOT NULL,
    attested_by uuid NOT NULL REFERENCES app_user(id),
    attested_at timestamptz NOT NULL,
    sha256_digest text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (company_id, id)
);
