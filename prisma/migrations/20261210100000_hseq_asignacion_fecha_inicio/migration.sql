ALTER TABLE hseq_asignacion
  ADD COLUMN IF NOT EXISTS fecha_inicio DATE;

UPDATE hseq_asignacion
SET fecha_inicio = LEAST(
  GREATEST(
    (created_at AT TIME ZONE 'America/Bogota')::date,
    make_date(GREATEST(1, LEAST(vigencia, 9999)), 1, 1)
  ),
  make_date(GREATEST(1, LEAST(vigencia, 9999)), 12, 31)
)
WHERE fecha_inicio IS NULL;

ALTER TABLE hseq_asignacion
  ALTER COLUMN fecha_inicio SET NOT NULL;

CREATE INDEX IF NOT EXISTS hseq_asignacion_vigencia_fecha_inicio_idx
  ON hseq_asignacion (vigencia, fecha_inicio);
