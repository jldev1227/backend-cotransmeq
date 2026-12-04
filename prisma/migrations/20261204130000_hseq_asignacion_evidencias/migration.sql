CREATE UNIQUE INDEX IF NOT EXISTS hseq_requisito_item_id_requisito_key
  ON hseq_requisito_item(id, requisito_id);

CREATE TABLE IF NOT EXISTS hseq_asignacion_requisito_item (
  asignacion_id UUID NOT NULL,
  requisito_id UUID NOT NULL,
  requisito_item_id UUID NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT hseq_asignacion_requisito_item_pkey
    PRIMARY KEY (asignacion_id, requisito_id, requisito_item_id),
  CONSTRAINT hseq_asignacion_requisito_item_asignacion_requisito_fkey
    FOREIGN KEY (asignacion_id, requisito_id)
    REFERENCES hseq_asignacion_requisito(asignacion_id, requisito_id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT hseq_asignacion_requisito_item_item_fkey
    FOREIGN KEY (requisito_item_id, requisito_id)
    REFERENCES hseq_requisito_item(id, requisito_id)
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS hseq_asignacion_requisito_item_item_idx
  ON hseq_asignacion_requisito_item(requisito_item_id, asignacion_id);
