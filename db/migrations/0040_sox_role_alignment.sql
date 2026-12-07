-- Migration 0040: Align SOX approval_matrix_rule.required_role with real DB membership roles ('reviewer', 'owner')
-- while retaining legacy 'approver' alias for fixture compatibility (FIX-02 / NEON-015).

ALTER TABLE approval_matrix_rule
  DROP CONSTRAINT IF EXISTS approval_matrix_rule_required_role_check;

ALTER TABLE approval_matrix_rule
  ADD CONSTRAINT approval_matrix_rule_required_role_check
  CHECK (required_role IN ('approver', 'reviewer', 'owner'));
