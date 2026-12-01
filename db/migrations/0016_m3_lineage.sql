-- OneFP&A M3 Data Lineage & Pre-Commit Pipeline Quality Rules
-- (MASTER_PROMPT §12.8 LIN1–LIN3; DEC-035 / WI-0056B)
-- Forward-only migration: adds tables #49 (`lineage_node`) and #50 (`lineage_edge`).
-- Every instant column is strictly `timestamptz` (`TMP1`); cross-table references use composite `(company_id, id)` FKs (`D2`).

-- 49. lineage_node
CREATE TABLE lineage_node (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES company(id),
  node_key      text NOT NULL CHECK (btrim(node_key) <> ''),
  node_kind     text NOT NULL CHECK (node_kind IN (
    'raw_row',
    'import_batch',
    'connector_sync',
    'coa_mapping',
    'gl_entry',
    'gl_line',
    'plan_line',
    'account',
    'statement_line'
  )),
  label         text NOT NULL CHECK (btrim(label) <> ''),
  ref_id        uuid,
  batch_id      uuid,
  source_hash   text,
  period_code   text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, node_key),
  FOREIGN KEY (company_id, batch_id) REFERENCES import_batch(company_id, id)
);

CREATE INDEX idx_lineage_node_company_kind
  ON lineage_node (company_id, node_kind, period_code);
CREATE INDEX idx_lineage_node_company_batch
  ON lineage_node (company_id, batch_id);

-- 50. lineage_edge
CREATE TABLE lineage_edge (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES company(id),
  from_node_id  uuid NOT NULL,
  to_node_id    uuid NOT NULL,
  edge_kind     text NOT NULL CHECK (edge_kind IN (
    'extracted_from',
    'synced_from',
    'mapped_by',
    'posted_to',
    'summarizes_to'
  )),
  batch_id      uuid,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (from_node_id <> to_node_id),
  UNIQUE (company_id, id),
  UNIQUE (company_id, from_node_id, to_node_id, edge_kind),
  FOREIGN KEY (company_id, from_node_id) REFERENCES lineage_node(company_id, id),
  FOREIGN KEY (company_id, to_node_id)   REFERENCES lineage_node(company_id, id),
  FOREIGN KEY (company_id, batch_id)     REFERENCES import_batch(company_id, id)
);

CREATE INDEX idx_lineage_edge_company_to
  ON lineage_edge (company_id, to_node_id, edge_kind);
CREATE INDEX idx_lineage_edge_company_from
  ON lineage_edge (company_id, from_node_id, edge_kind);
