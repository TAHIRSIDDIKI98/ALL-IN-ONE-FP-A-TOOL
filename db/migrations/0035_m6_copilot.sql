-- Migration 0035: M6 AI Copilot Sessions (WI-0091B, AI_EXT1–AI_EXT3)
-- Adds #78 ai_copilot_session and extends the AI egress feature set with `copilot_proposal`.

-- The append-only egress audit must be able to record copilot proposals as their own feature rather
-- than disguising them as commentary. The CHECK is replaced under its original name so the schema
-- snapshot stays stable.
ALTER TABLE ai_egress_audit DROP CONSTRAINT IF EXISTS ai_egress_audit_feature_check;
ALTER TABLE ai_egress_audit
  ADD CONSTRAINT ai_egress_audit_feature_check
  CHECK (feature IN ('variance_commentary', 'nlq_query', 'formula_builder', 'copilot_proposal'));

CREATE TABLE IF NOT EXISTS ai_copilot_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  prompt_summary text NOT NULL,
  step_count integer NOT NULL CHECK (step_count >= 1 AND step_count <= 5),
  steps_json jsonb NOT NULL,
  proposal_diff_json jsonb NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'applied', 'dismissed')),
  applied_by uuid REFERENCES app_user(id),
  applied_at timestamptz,
  created_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ai_copilot_session_company
  ON ai_copilot_session (company_id, created_at DESC);
