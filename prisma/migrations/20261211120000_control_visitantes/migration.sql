CREATE TABLE IF NOT EXISTS "control_visitantes" (
  "id" UUID NOT NULL,
  "nombre" VARCHAR(180) NOT NULL,
  "documento" VARCHAR(40) NOT NULL,
  "empresa" VARCHAR(180) NOT NULL,
  "rh" VARCHAR(3) NOT NULL,
  "eps" VARCHAR(180) NOT NULL,
  "arl" VARCHAR(180) NOT NULL,
  "alergias" VARCHAR(500) NOT NULL,
  "cirugia_o_gripa" BOOLEAN NOT NULL,
  "gestion" VARCHAR(500) NOT NULL,
  "pertenencias" VARCHAR(500) NOT NULL,
  "funcionario_visitado" VARCHAR(180),
  "contacto_emergencia" VARCHAR(180) NOT NULL,
  "telefono_emergencia" VARCHAR(30) NOT NULL,
  "autorizacion_datos" BOOLEAN NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "control_visitantes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "control_visitantes_created_at_idx" ON "control_visitantes" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "control_visitantes_documento_idx" ON "control_visitantes" ("documento");
