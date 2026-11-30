-- Normaliza el catálogo y las relaciones del Centro de evidencias. La etapa final
-- retira el plan anual anterior que ya no tiene consumidores en la aplicación.

CREATE TABLE hseq_sede (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo VARCHAR(40) UNIQUE,
  nombre VARCHAR(160) NOT NULL UNIQUE,
  direccion VARCHAR(300),
  ciudad VARCHAR(120),
  departamento VARCHAR(120),
  activa BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
CREATE INDEX hseq_sede_activa_nombre_idx ON hseq_sede(activa, nombre);

CREATE TABLE hseq_requisito_item (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requisito_id UUID NOT NULL REFERENCES hseq_requisito(id) ON DELETE CASCADE,
  codigo VARCHAR(100),
  nombre TEXT NOT NULL,
  tipo_evidencia VARCHAR(100),
  orden INTEGER NOT NULL DEFAULT 0,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE(requisito_id, nombre)
);
CREATE INDEX hseq_requisito_item_requisito_activo_orden_idx
  ON hseq_requisito_item(requisito_id, activo, orden);

-- La migración anterior guardaba las líneas esperadas dentro de JSON. Se
-- normalizan antes de retirar esa columna para que el catálogo ya sembrado no pierda relaciones.
INSERT INTO hseq_requisito_item (requisito_id, nombre, orden)
SELECT r.id, item.nombre, (item.orden - 1)::INTEGER
FROM hseq_requisito r
CROSS JOIN LATERAL jsonb_array_elements_text(
  CASE
    WHEN jsonb_typeof(r.evidencias_esperadas) = 'array' THEN r.evidencias_esperadas
    ELSE '[]'::jsonb
  END
) WITH ORDINALITY AS item(nombre, orden)
ON CONFLICT (requisito_id, nombre) DO NOTHING;
ALTER TABLE hseq_requisito DROP COLUMN evidencias_esperadas;

ALTER TABLE hseq_evidencia
  ADD COLUMN tipo_evidencia VARCHAR(100),
  ADD COLUMN datos_indicador JSONB;
DROP INDEX IF EXISTS hseq_evidencia_ocurrencia_idx;
ALTER TABLE hseq_evidencia DROP CONSTRAINT IF EXISTS hseq_evidencia_ocurrencia_id_fkey;
ALTER TABLE hseq_evidencia DROP COLUMN IF EXISTS ocurrencia_id;

CREATE TABLE hseq_evidencia_sede (
  evidencia_id UUID NOT NULL REFERENCES hseq_evidencia(id) ON DELETE CASCADE,
  sede_id UUID NOT NULL REFERENCES hseq_sede(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  PRIMARY KEY(evidencia_id, sede_id)
);
CREATE INDEX hseq_evidencia_sede_sede_idx ON hseq_evidencia_sede(sede_id, evidencia_id);

-- Un veredicto vive en cada vínculo de evidencia con un ítem del requisito.
CREATE TABLE hseq_evidencia_requisito_nueva (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  evidencia_id UUID NOT NULL REFERENCES hseq_evidencia(id) ON DELETE CASCADE,
  requisito_id UUID NOT NULL REFERENCES hseq_requisito(id) ON DELETE RESTRICT,
  item_id UUID REFERENCES hseq_requisito_item(id) ON DELETE SET NULL,
  veredicto VARCHAR(30) NOT NULL DEFAULT 'POR_REVISAR',
  observacion TEXT,
  revisado_por_id UUID,
  revisado_at TIMESTAMPTZ(6),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
INSERT INTO hseq_evidencia_requisito_nueva (
  evidencia_id, requisito_id, item_id, veredicto, observacion, revisado_por_id, revisado_at, created_at
)
SELECT enlace.evidencia_id, enlace.requisito_id, NULL,
  CASE WHEN evidencia.estado = 'APROBADA' THEN 'CUMPLE'
       WHEN evidencia.estado = 'REQUIERE_AJUSTE' THEN 'REQUIERE_AJUSTE'
       ELSE 'POR_REVISAR' END,
  evidencia.observacion_revision, evidencia.revisado_por_id, evidencia.revisado_at,
  enlace.created_at
FROM hseq_evidencia_requisito enlace
JOIN hseq_evidencia evidencia ON evidencia.id = enlace.evidencia_id;
DROP TABLE hseq_evidencia_requisito;
ALTER TABLE hseq_evidencia_requisito_nueva RENAME TO hseq_evidencia_requisito;
CREATE UNIQUE INDEX hseq_evidencia_requisito_general_uniq
  ON hseq_evidencia_requisito(evidencia_id, requisito_id) WHERE item_id IS NULL;
CREATE UNIQUE INDEX hseq_evidencia_requisito_item_uniq
  ON hseq_evidencia_requisito(evidencia_id, requisito_id, item_id) WHERE item_id IS NOT NULL;
CREATE INDEX hseq_evidencia_requisito_requisito_veredicto_idx
  ON hseq_evidencia_requisito(requisito_id, veredicto);
CREATE INDEX hseq_evidencia_requisito_item_idx ON hseq_evidencia_requisito(item_id);

ALTER TABLE hseq_evidencia_archivo ADD COLUMN ubicacion TEXT;
ALTER TABLE hseq_indicador
  ADD COLUMN elemento VARCHAR(100),
  ADD COLUMN normas JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX hseq_indicador_elemento_activo_idx ON hseq_indicador(elemento, activo);
ALTER TABLE hseq_indicador_valor
  ADD COLUMN meta_aplicada DECIMAL(12,4),
  ADD COLUMN resultado DECIMAL(18,4);

ALTER TABLE hseq_cronograma ADD COLUMN nueva_fecha DATE;
CREATE TABLE hseq_cronograma_sede (
  cronograma_id UUID NOT NULL REFERENCES hseq_cronograma(id) ON DELETE CASCADE,
  sede_id UUID NOT NULL REFERENCES hseq_sede(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  PRIMARY KEY(cronograma_id, sede_id)
);
CREATE INDEX hseq_cronograma_sede_sede_idx ON hseq_cronograma_sede(sede_id, cronograma_id);
CREATE TABLE hseq_cronograma_historial (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cronograma_id UUID NOT NULL REFERENCES hseq_cronograma(id) ON DELETE CASCADE,
  estado VARCHAR(30) NOT NULL,
  fecha_programada DATE,
  fecha_ejecucion DATE,
  nueva_fecha DATE,
  observacion TEXT,
  actor_id UUID,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
CREATE INDEX hseq_cronograma_historial_fecha_idx
  ON hseq_cronograma_historial(cronograma_id, created_at DESC);

CREATE TABLE hseq_asignacion (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requisito_id UUID REFERENCES hseq_requisito(id) ON DELETE SET NULL,
  cronograma_id UUID REFERENCES hseq_cronograma(id) ON DELETE SET NULL,
  actividad TEXT NOT NULL,
  documento TEXT NOT NULL,
  codigo_formato VARCHAR(100),
  vigencia INTEGER NOT NULL,
  fecha_limite DATE,
  medio_entrega VARCHAR(40) NOT NULL DEFAULT 'OTRO',
  instrucciones TEXT,
  solicitante VARCHAR(255),
  creado_por_id UUID NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ(6)
);
CREATE INDEX hseq_asignacion_vigencia_fecha_idx ON hseq_asignacion(vigencia, fecha_limite);
CREATE INDEX hseq_asignacion_requisito_idx ON hseq_asignacion(requisito_id);
CREATE INDEX hseq_asignacion_deleted_idx ON hseq_asignacion(deleted_at);

CREATE TABLE hseq_asignacion_destinatario (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asignacion_id UUID NOT NULL REFERENCES hseq_asignacion(id) ON DELETE CASCADE,
  destinatario_tipo VARCHAR(15) NOT NULL CHECK (destinatario_tipo IN ('ADMIN', 'CONDUCTOR')),
  destinatario_id UUID NOT NULL,
  destinatario_nombre VARCHAR(255),
  sede_id UUID REFERENCES hseq_sede(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX hseq_asignacion_dest_sede_uniq
  ON hseq_asignacion_destinatario(asignacion_id, destinatario_tipo, destinatario_id, sede_id)
  WHERE sede_id IS NOT NULL;
CREATE UNIQUE INDEX hseq_asignacion_dest_sin_sede_uniq
  ON hseq_asignacion_destinatario(asignacion_id, destinatario_tipo, destinatario_id)
  WHERE sede_id IS NULL;
CREATE INDEX hseq_asignacion_destinatario_persona_idx
  ON hseq_asignacion_destinatario(destinatario_tipo, destinatario_id);
CREATE INDEX hseq_asignacion_destinatario_sede_idx ON hseq_asignacion_destinatario(sede_id);

CREATE TABLE hseq_asignacion_seguimiento (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  destinatario_id UUID NOT NULL REFERENCES hseq_asignacion_destinatario(id) ON DELETE CASCADE,
  vigencia INTEGER NOT NULL,
  mes SMALLINT NOT NULL CHECK (mes BETWEEN 1 AND 12),
  estado VARCHAR(30) NOT NULL DEFAULT 'PENDIENTE',
  fecha_entrega TIMESTAMPTZ(6),
  evidencia_id UUID REFERENCES hseq_evidencia(id) ON DELETE SET NULL,
  observacion TEXT,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  UNIQUE(destinatario_id, vigencia, mes)
);
CREATE INDEX hseq_asignacion_seguimiento_periodo_idx
  ON hseq_asignacion_seguimiento(vigencia, mes, estado);

CREATE TABLE hseq_norma (
  codigo VARCHAR(100) PRIMARY KEY,
  nombre TEXT NOT NULL,
  entidad_emisora VARCHAR(255),
  tipo VARCHAR(80),
  fecha_expedicion DATE,
  descripcion TEXT,
  texto TEXT,
  archivo_s3_key VARCHAR(1024),
  activa BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
CREATE INDEX hseq_norma_activa_nombre_idx ON hseq_norma(activa, nombre);

-- El catálogo anterior guardaba las referencias normativas como JSON. Se
-- convierten en relaciones explícitas antes de retirar esa columna.
INSERT INTO hseq_norma (codigo, nombre)
SELECT DISTINCT norma.codigo, norma.codigo
FROM hseq_requisito requisito
CROSS JOIN LATERAL jsonb_each_text(
  CASE WHEN jsonb_typeof(requisito.normas) = 'object' THEN requisito.normas ELSE '{}'::jsonb END
) AS norma(codigo, referencia)
ON CONFLICT (codigo) DO NOTHING;

CREATE TABLE hseq_requisito_norma (
  requisito_id UUID NOT NULL REFERENCES hseq_requisito(id) ON DELETE CASCADE,
  norma_codigo VARCHAR(100) NOT NULL REFERENCES hseq_norma(codigo) ON DELETE RESTRICT,
  referencia TEXT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  PRIMARY KEY(requisito_id, norma_codigo)
);
CREATE INDEX hseq_requisito_norma_norma_idx ON hseq_requisito_norma(norma_codigo, requisito_id);
INSERT INTO hseq_requisito_norma (requisito_id, norma_codigo, referencia)
SELECT requisito.id, norma.codigo, norma.referencia
FROM hseq_requisito requisito
CROSS JOIN LATERAL jsonb_each_text(
  CASE WHEN jsonb_typeof(requisito.normas) = 'object' THEN requisito.normas ELSE '{}'::jsonb END
) AS norma(codigo, referencia)
ON CONFLICT (requisito_id, norma_codigo) DO UPDATE SET referencia = EXCLUDED.referencia;
ALTER TABLE hseq_requisito DROP COLUMN normas;

CREATE TABLE hseq_analisis_normativo (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requisito_id UUID REFERENCES hseq_requisito(id) ON DELETE SET NULL,
  vigencia INTEGER NOT NULL,
  aplicabilidad VARCHAR(30) NOT NULL DEFAULT 'PENDIENTE',
  justificacion TEXT,
  observacion TEXT,
  actualizado_por_id UUID,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX hseq_analisis_requisito_vigencia_uniq
  ON hseq_analisis_normativo(requisito_id, vigencia) WHERE requisito_id IS NOT NULL;
CREATE INDEX hseq_analisis_vigencia_aplicabilidad_idx
  ON hseq_analisis_normativo(vigencia, aplicabilidad);
CREATE INDEX hseq_analisis_requisito_idx ON hseq_analisis_normativo(requisito_id);
CREATE TABLE hseq_analisis_normativo_norma (
  analisis_id UUID NOT NULL REFERENCES hseq_analisis_normativo(id) ON DELETE CASCADE,
  norma_codigo VARCHAR(100) NOT NULL REFERENCES hseq_norma(codigo) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  PRIMARY KEY(analisis_id, norma_codigo)
);
CREATE INDEX hseq_analisis_norma_norma_idx ON hseq_analisis_normativo_norma(norma_codigo);

-- El usuario pidió retirar toda la información del plan anual anterior. No se
-- aplicará esta migración automáticamente: se inspecciona y ejecuta por base.
DROP TABLE IF EXISTS plan_trabajo_recordatorio;
DROP TABLE IF EXISTS plan_trabajo_participacion;
DROP TABLE IF EXISTS plan_trabajo_asignacion;
DROP TABLE IF EXISTS plan_trabajo_evidencia;
DROP TABLE IF EXISTS plan_trabajo_ocurrencia;
DROP TABLE IF EXISTS plan_trabajo_cargo_area;
DROP TABLE IF EXISTS plan_trabajo_cargo_usuario;
DROP TABLE IF EXISTS plan_trabajo_indicador_manual;
DROP TABLE IF EXISTS plan_trabajo_indicador_config;
DROP TABLE IF EXISTS plan_trabajo_actividad;
DROP TABLE IF EXISTS plan_trabajo_anual;
