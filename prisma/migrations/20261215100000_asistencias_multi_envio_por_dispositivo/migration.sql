-- Permite varios diligenciamientos de asistencia desde el mismo dispositivo.
-- La huella se conserva como dato histórico opcional, sin usarla como llave.
ALTER TABLE "respuestas_asistencia"
  ALTER COLUMN "device_fingerprint" DROP NOT NULL;

ALTER TABLE "respuestas_asistencia"
  DROP CONSTRAINT IF EXISTS "respuestas_asistencia_formulario_id_device_fingerprint_key";

DROP INDEX IF EXISTS "respuestas_asistencia_formulario_id_device_fingerprint_key";

CREATE INDEX IF NOT EXISTS "respuestas_asistencia_formulario_id_device_fingerprint_idx"
  ON "respuestas_asistencia"("formulario_id", "device_fingerprint");
