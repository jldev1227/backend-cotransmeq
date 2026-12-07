-- Audiencias con padrón congelado para encuestas, asistencias y evaluaciones.
-- No se crean destinatarios retroactivos: las publicaciones existentes siguen
-- abiertas a todos como antes y no generan ausencias históricas falsas.

ALTER TABLE "encuesta"
  ADD COLUMN IF NOT EXISTS "audiencia" JSONB NOT NULL DEFAULT '{"modo":"TODOS"}'::jsonb;

ALTER TABLE "formularios_asistencia"
  ADD COLUMN IF NOT EXISTS "audiencia" JSONB NOT NULL DEFAULT '{"modo":"TODOS"}'::jsonb;

ALTER TABLE "Evaluacion"
  ADD COLUMN IF NOT EXISTS "audiencia" JSONB NOT NULL DEFAULT '{"modo":"TODOS"}'::jsonb;

CREATE TABLE IF NOT EXISTS "hseq_actividad" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tipo" VARCHAR(20) NOT NULL,
  "encuesta_id" UUID,
  "asistencia_id" UUID,
  "evaluacion_id" UUID,
  "audiencia" JSONB NOT NULL,
  "seguimiento" BOOLEAN NOT NULL DEFAULT TRUE,
  "publicado_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hseq_actividad_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hseq_actividad_tipo_check" CHECK ("tipo" IN ('ENCUESTA', 'ASISTENCIA', 'EVALUACION')),
  CONSTRAINT "hseq_actividad_evento_unico_check" CHECK (num_nonnulls("encuesta_id", "asistencia_id", "evaluacion_id") = 1),
  CONSTRAINT "hseq_actividad_tipo_evento_check" CHECK (
    ("tipo" = 'ENCUESTA' AND "encuesta_id" IS NOT NULL) OR
    ("tipo" = 'ASISTENCIA' AND "asistencia_id" IS NOT NULL) OR
    ("tipo" = 'EVALUACION' AND "evaluacion_id" IS NOT NULL)
  ),
  CONSTRAINT "hseq_actividad_encuesta_id_fkey" FOREIGN KEY ("encuesta_id") REFERENCES "encuesta"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "hseq_actividad_asistencia_id_fkey" FOREIGN KEY ("asistencia_id") REFERENCES "formularios_asistencia"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "hseq_actividad_evaluacion_id_fkey" FOREIGN KEY ("evaluacion_id") REFERENCES "Evaluacion"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "hseq_actividad_encuesta_id_key" ON "hseq_actividad"("encuesta_id");
CREATE UNIQUE INDEX IF NOT EXISTS "hseq_actividad_asistencia_id_key" ON "hseq_actividad"("asistencia_id");
CREATE UNIQUE INDEX IF NOT EXISTS "hseq_actividad_evaluacion_id_key" ON "hseq_actividad"("evaluacion_id");
CREATE INDEX IF NOT EXISTS "hseq_actividad_tipo_publicado_at_idx" ON "hseq_actividad"("tipo", "publicado_at" DESC);

CREATE TABLE IF NOT EXISTS "hseq_actividad_destinatario" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "actividad_id" UUID NOT NULL,
  "persona_tipo" VARCHAR(20) NOT NULL,
  "persona_id" UUID NOT NULL,
  "persona_nombre" VARCHAR(255) NOT NULL,
  "persona_correo" VARCHAR(254),
  "persona_documento" VARCHAR(50),
  "persona_area" TEXT[] NOT NULL DEFAULT '{}',
  "persona_sede" VARCHAR(80),
  "token_respuesta" VARCHAR(64),
  "estado" VARCHAR(24) NOT NULL DEFAULT 'PENDIENTE',
  "asignado_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "respondido_at" TIMESTAMPTZ(6),
  "justificado_at" TIMESTAMPTZ(6),
  "justificado_por" UUID,
  "motivo_justificacion" TEXT,
  CONSTRAINT "hseq_actividad_destinatario_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "hseq_actividad_destinatario_persona_tipo_check" CHECK ("persona_tipo" IN ('ADMINISTRATIVO', 'CONDUCTOR')),
  CONSTRAINT "hseq_actividad_destinatario_estado_check" CHECK ("estado" IN ('PENDIENTE', 'RESPONDIDA', 'ASISTIO', 'NO_ASISTIO', 'JUSTIFICADA', 'VENCIDA', 'APROBADA', 'NO_APROBADA')),
  CONSTRAINT "hseq_actividad_destinatario_actividad_id_fkey" FOREIGN KEY ("actividad_id") REFERENCES "hseq_actividad"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "hseq_actividad_destinatario_persona_key"
  ON "hseq_actividad_destinatario"("actividad_id", "persona_tipo", "persona_id");
CREATE UNIQUE INDEX IF NOT EXISTS "hseq_actividad_destinatario_token_respuesta_key"
  ON "hseq_actividad_destinatario"("token_respuesta") WHERE "token_respuesta" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "hseq_actividad_destinatario_estado_idx"
  ON "hseq_actividad_destinatario"("actividad_id", "estado");
CREATE INDEX IF NOT EXISTS "hseq_actividad_destinatario_persona_estado_idx"
  ON "hseq_actividad_destinatario"("persona_tipo", "persona_id", "estado");
