ALTER TABLE "conductores"
  ADD COLUMN IF NOT EXISTS "mostrar_auditoria" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "vehiculos"
  ADD COLUMN IF NOT EXISTS "mostrar_auditoria" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "modo_auditoria_pesv" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "conductores" DROP COLUMN IF EXISTS "aplica_pesv";
ALTER TABLE "vehiculos" DROP COLUMN IF EXISTS "aplica_pesv";

-- Se conserva el sentido inverso de la marca anterior: lo que estaba visible
-- queda incluido inicialmente en PESV; los registros ocultos quedan fuera.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'conductores' AND column_name = 'oculto'
  ) THEN
    UPDATE "conductores" SET "mostrar_auditoria" = NOT COALESCE("oculto", FALSE);
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'vehiculos' AND column_name = 'oculto'
  ) THEN
    UPDATE "vehiculos" SET "mostrar_auditoria" = NOT COALESCE("oculto", FALSE);
  END IF;
END $$;

-- Se elimina la marca de ocultamiento anterior y se reemplaza por la clasificación PESV.
ALTER TABLE "conductores" DROP COLUMN IF EXISTS "oculto";
ALTER TABLE "vehiculos" DROP COLUMN IF EXISTS "oculto";
