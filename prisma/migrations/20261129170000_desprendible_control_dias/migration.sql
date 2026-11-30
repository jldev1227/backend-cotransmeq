-- Separa la impresión del control OP-FR-03 de las tablas de horas extra y recargos.
-- Copiar el estado previo evita que un desprendible ya oculto cambie al desplegar.
BEGIN;

ALTER TABLE "liquidaciones"
  ADD COLUMN IF NOT EXISTS "mostrar_control_dias" BOOLEAN;

UPDATE "liquidaciones"
SET "mostrar_control_dias" = "mostrar_recargos"
WHERE "mostrar_control_dias" IS NULL;

ALTER TABLE "liquidaciones"
  ALTER COLUMN "mostrar_control_dias" SET DEFAULT true,
  ALTER COLUMN "mostrar_control_dias" SET NOT NULL;

COMMIT;
