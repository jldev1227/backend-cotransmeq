ALTER TABLE "Evaluacion"
  ADD COLUMN IF NOT EXISTS "fecha_realizacion" DATE;

UPDATE "Evaluacion"
SET "fecha_realizacion" = ("created_at" AT TIME ZONE 'America/Bogota')::DATE
WHERE "fecha_realizacion" IS NULL;
