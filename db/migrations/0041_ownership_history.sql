-- FIX-06 (AUD-034..036 / NEON-032): Preserve effective-dated entity_ownership history rows.
-- Drops the coarse UNIQUE (company_id, parent_entity_id, child_entity_id) constraint that overwrote
-- historical ownership changes and replaces it with UNIQUE (company_id, parent_entity_id, child_entity_id, effective_from).
-- No new tables are added (schema-scope compliant).

DO $$
DECLARE
  v_con text;
BEGIN
  SELECT c.conname
    INTO v_con
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
   WHERE t.relname = 'entity_ownership'
     AND c.contype = 'u'
     AND pg_get_constraintdef(c.oid) LIKE '%(company_id, parent_entity_id, child_entity_id)%'
     AND pg_get_constraintdef(c.oid) NOT LIKE '%effective_from%';
  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE entity_ownership DROP CONSTRAINT %I', v_con);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'entity_ownership_history_ux'
  ) THEN
    ALTER TABLE entity_ownership
      ADD CONSTRAINT entity_ownership_history_ux
      UNIQUE (company_id, parent_entity_id, child_entity_id, effective_from);
  END IF;
END
$$;
