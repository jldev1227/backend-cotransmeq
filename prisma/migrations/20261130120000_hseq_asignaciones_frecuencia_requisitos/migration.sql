ALTER TABLE hseq_asignacion
  ADD COLUMN IF NOT EXISTS frecuencia VARCHAR(20) NOT NULL DEFAULT 'MENSUAL';

CREATE TABLE IF NOT EXISTS hseq_asignacion_requisito (
  asignacion_id UUID NOT NULL REFERENCES hseq_asignacion(id) ON DELETE CASCADE,
  requisito_id UUID NOT NULL REFERENCES hseq_requisito(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (asignacion_id, requisito_id)
);
CREATE INDEX IF NOT EXISTS hseq_asignacion_requisito_requisito_idx
  ON hseq_asignacion_requisito(requisito_id, asignacion_id);

INSERT INTO hseq_asignacion_requisito(asignacion_id, requisito_id)
SELECT id, requisito_id FROM hseq_asignacion WHERE requisito_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE hseq_asignacion_seguimiento
  ADD COLUMN IF NOT EXISTS periodo_numero SMALLINT,
  ADD COLUMN IF NOT EXISTS periodo_nombre VARCHAR(100),
  ADD COLUMN IF NOT EXISTS periodo_desde DATE,
  ADD COLUMN IF NOT EXISTS periodo_hasta DATE;

UPDATE hseq_asignacion_seguimiento
SET periodo_numero = mes,
    periodo_nombre = CASE mes
      WHEN 1 THEN 'Enero' WHEN 2 THEN 'Febrero' WHEN 3 THEN 'Marzo'
      WHEN 4 THEN 'Abril' WHEN 5 THEN 'Mayo' WHEN 6 THEN 'Junio'
      WHEN 7 THEN 'Julio' WHEN 8 THEN 'Agosto' WHEN 9 THEN 'Septiembre'
      WHEN 10 THEN 'Octubre' WHEN 11 THEN 'Noviembre' WHEN 12 THEN 'Diciembre'
    END || ' ' || vigencia::text,
    periodo_desde = make_date(vigencia, mes, 1),
    periodo_hasta = (make_date(vigencia, mes, 1) + INTERVAL '1 month - 1 day')::date
WHERE periodo_numero IS NULL OR periodo_nombre IS NULL OR periodo_desde IS NULL OR periodo_hasta IS NULL;

ALTER TABLE hseq_asignacion_seguimiento
  ALTER COLUMN periodo_numero SET DEFAULT 1,
  ALTER COLUMN periodo_numero SET NOT NULL,
  ALTER COLUMN periodo_nombre SET DEFAULT '',
  ALTER COLUMN periodo_nombre SET NOT NULL;

ALTER TABLE hseq_asignacion_seguimiento
  DROP CONSTRAINT IF EXISTS hseq_asignacion_seguimiento_destinatario_id_vigencia_mes_key;
DROP INDEX IF EXISTS hseq_asignacion_seguimiento_destinatario_id_vigencia_mes_key;
CREATE UNIQUE INDEX IF NOT EXISTS hseq_asignacion_seguimiento_destinatario_vigencia_periodo_key
  ON hseq_asignacion_seguimiento(destinatario_id, vigencia, periodo_numero);
DROP INDEX IF EXISTS hseq_asignacion_seguimiento_estado_idx;
CREATE INDEX IF NOT EXISTS hseq_asignacion_seguimiento_estado_idx
  ON hseq_asignacion_seguimiento(vigencia, periodo_numero, estado);
