ALTER TABLE hseq_evidencia_archivo
  DROP CONSTRAINT IF EXISTS hseq_evidencia_archivo_estado_check;

ALTER TABLE hseq_evidencia_archivo
  ADD CONSTRAINT hseq_evidencia_archivo_estado_check
  CHECK (estado IN ('PENDIENTE', 'VERIFICADO', 'FALLIDO', 'DESCARTADO'));
