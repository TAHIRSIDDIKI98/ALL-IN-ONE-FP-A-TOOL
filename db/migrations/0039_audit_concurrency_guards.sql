-- Migration 0039: Concurrency guards for audit chain uniqueness and hard-closed GL periods (NEON-001, NEON-017, NEON-018)

CREATE UNIQUE INDEX IF NOT EXISTS audit_log_company_prev_hash_ux ON audit_log (company_id, prev_hash);

CREATE OR REPLACE FUNCTION guard_gl_hard_close()
RETURNS TRIGGER AS $$
DECLARE
  v_lock text;
BEGIN
  SELECT lock_status INTO v_lock FROM fiscal_period WHERE id = NEW.period_id;
  IF v_lock = 'hard_closed' THEN
    RAISE EXCEPTION 'GL_HARD_CLOSED_PERIOD: Cannot mutate general ledger entries in a hard-closed fiscal period.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_gl_hard_close ON gl_entry;
CREATE TRIGGER trg_guard_gl_hard_close
  BEFORE INSERT OR UPDATE ON gl_entry
  FOR EACH ROW
  EXECUTE FUNCTION guard_gl_hard_close();
