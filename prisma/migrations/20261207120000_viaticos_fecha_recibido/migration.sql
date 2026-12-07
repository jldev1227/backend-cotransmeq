ALTER TABLE "viatico_fondo_movimiento"
  ADD COLUMN IF NOT EXISTS "fecha_recibido" DATE;

-- Conserva una fecha inicial razonable para los saldos existentes.
UPDATE "viatico_fondo_movimiento"
SET "fecha_recibido" = ("created_at" AT TIME ZONE 'America/Bogota')::date
WHERE "tipo" = 'RECARGA'
  AND "fecha_recibido" IS NULL;
