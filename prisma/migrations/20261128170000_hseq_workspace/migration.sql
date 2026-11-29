CREATE TABLE hseq_generalidades (
  id VARCHAR(30) PRIMARY KEY DEFAULT 'empresa',
  datos JSONB NOT NULL DEFAULT '{}'::jsonb,
  actualizado_por_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO hseq_generalidades (id) VALUES ('empresa')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE hseq_requisito (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo VARCHAR(100) NOT NULL UNIQUE,
  elemento VARCHAR(100),
  numeral VARCHAR(120),
  nombre TEXT NOT NULL,
  descripcion TEXT,
  normas JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidencias_esperadas JSONB NOT NULL DEFAULT '[]'::jsonb,
  tipo_evidencia VARCHAR(100),
  frecuencia VARCHAR(100),
  personalizado BOOLEAN NOT NULL DEFAULT FALSE,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  creado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX hseq_requisito_elemento_activo_idx ON hseq_requisito(elemento, activo);
CREATE INDEX hseq_requisito_personalizado_activo_idx ON hseq_requisito(personalizado, activo);

CREATE TABLE hseq_evidencia (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vigencia INTEGER NOT NULL,
  actividad TEXT NOT NULL,
  fecha_ejecucion DATE,
  sede VARCHAR(120),
  responsable VARCHAR(255),
  codigo_formato VARCHAR(100),
  descripcion TEXT,
  ubicacion TEXT,
  estado VARCHAR(30) NOT NULL DEFAULT 'CARGADA'
    CHECK (estado IN ('CARGADA', 'APROBADA', 'REQUIERE_AJUSTE')),
  observacion_revision TEXT,
  revisado_por_id UUID,
  revisado_at TIMESTAMPTZ,
  ocurrencia_id UUID REFERENCES plan_trabajo_ocurrencia(id) ON DELETE SET NULL,
  creado_por_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX hseq_evidencia_vigencia_estado_created_idx ON hseq_evidencia(vigencia, estado, created_at DESC);
CREATE INDEX hseq_evidencia_ocurrencia_idx ON hseq_evidencia(ocurrencia_id);
CREATE INDEX hseq_evidencia_deleted_idx ON hseq_evidencia(deleted_at);

CREATE TABLE hseq_evidencia_requisito (
  evidencia_id UUID NOT NULL REFERENCES hseq_evidencia(id) ON DELETE CASCADE,
  requisito_id UUID NOT NULL REFERENCES hseq_requisito(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (evidencia_id, requisito_id)
);
CREATE INDEX hseq_evidencia_requisito_requisito_idx ON hseq_evidencia_requisito(requisito_id, evidencia_id);

CREATE TABLE hseq_evidencia_archivo (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  evidencia_id UUID NOT NULL REFERENCES hseq_evidencia(id) ON DELETE CASCADE,
  s3_key VARCHAR(1024) NOT NULL UNIQUE,
  nombre_archivo VARCHAR(255) NOT NULL,
  mime_type VARCHAR(255) NOT NULL,
  tamano_bytes INTEGER NOT NULL CHECK (tamano_bytes BETWEEN 1 AND 52428800),
  checksum_sha256 VARCHAR(64) NOT NULL,
  estado VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'VERIFICADO', 'FALLIDO')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verificado_at TIMESTAMPTZ
);
CREATE INDEX hseq_evidencia_archivo_estado_idx ON hseq_evidencia_archivo(evidencia_id, estado);

CREATE TABLE hseq_indicador (
  codigo VARCHAR(100) PRIMARY KEY,
  programa TEXT NOT NULL,
  nombre TEXT NOT NULL,
  frecuencia VARCHAR(255),
  periodicidad VARCHAR(255),
  numerador TEXT,
  denominador TEXT,
  formula VARCHAR(40) NOT NULL,
  meta DECIMAL(12,4),
  unidad VARCHAR(80),
  direccion VARCHAR(10) NOT NULL DEFAULT 'up',
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX hseq_indicador_programa_activo_idx ON hseq_indicador(programa, activo);

CREATE TABLE hseq_indicador_valor (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  indicador_codigo VARCHAR(100) NOT NULL REFERENCES hseq_indicador(codigo) ON DELETE RESTRICT,
  vigencia INTEGER NOT NULL,
  mes SMALLINT NOT NULL CHECK (mes BETWEEN 1 AND 12),
  numerador DECIMAL(18,4),
  denominador DECIMAL(18,4),
  estado VARCHAR(20) NOT NULL DEFAULT 'REGISTRADO'
    CHECK (estado IN ('REGISTRADO', 'NO_APLICA', 'PENDIENTE')),
  observacion TEXT,
  actualizado_por_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (indicador_codigo, vigencia, mes)
);
CREATE INDEX hseq_indicador_valor_periodo_idx ON hseq_indicador_valor(vigencia, mes);

CREATE TABLE hseq_indicador_valor_evidencia (
  valor_id UUID NOT NULL REFERENCES hseq_indicador_valor(id) ON DELETE CASCADE,
  evidencia_id UUID NOT NULL REFERENCES hseq_evidencia(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (valor_id, evidencia_id)
);
CREATE INDEX hseq_indicador_valor_evidencia_evidencia_idx ON hseq_indicador_valor_evidencia(evidencia_id);

CREATE TABLE hseq_cronograma (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actividad TEXT NOT NULL,
  programa VARCHAR(255),
  requisito_id UUID REFERENCES hseq_requisito(id) ON DELETE SET NULL,
  periodicidad VARCHAR(20) NOT NULL DEFAULT 'UNICA',
  fecha_programada DATE NOT NULL,
  repetir_hasta DATE,
  responsable_usuario_id UUID,
  responsable VARCHAR(255),
  sede VARCHAR(120),
  estado VARCHAR(30) NOT NULL DEFAULT 'PROGRAMADA'
    CHECK (estado IN ('PROGRAMADA', 'EN_EJECUCION', 'EJECUTADA', 'REPROGRAMADA', 'CANCELADA')),
  fecha_ejecucion DATE,
  observacion TEXT,
  creado_por_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX hseq_cronograma_fecha_estado_idx ON hseq_cronograma(fecha_programada, estado);
CREATE INDEX hseq_cronograma_responsable_fecha_idx ON hseq_cronograma(responsable_usuario_id, fecha_programada);
CREATE INDEX hseq_cronograma_deleted_idx ON hseq_cronograma(deleted_at);

CREATE TABLE hseq_cronograma_asignacion (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cronograma_id UUID NOT NULL REFERENCES hseq_cronograma(id) ON DELETE CASCADE,
  destinatario_tipo VARCHAR(15) NOT NULL CHECK (destinatario_tipo IN ('ADMIN', 'CONDUCTOR')),
  destinatario_id UUID NOT NULL,
  rol VARCHAR(20) NOT NULL DEFAULT 'RESPONSABLE'
    CHECK (rol IN ('RESPONSABLE', 'COLABORADOR', 'SUPLENTE')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cronograma_id, destinatario_tipo, destinatario_id, rol)
);
CREATE INDEX hseq_cronograma_asignacion_destinatario_idx ON hseq_cronograma_asignacion(destinatario_tipo, destinatario_id);

CREATE TABLE hseq_cronograma_evidencia (
  cronograma_id UUID NOT NULL REFERENCES hseq_cronograma(id) ON DELETE CASCADE,
  evidencia_id UUID NOT NULL REFERENCES hseq_evidencia(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (cronograma_id, evidencia_id)
);
CREATE INDEX hseq_cronograma_evidencia_evidencia_idx ON hseq_cronograma_evidencia(evidencia_id);

CREATE TABLE hseq_cronograma_recordatorio (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cronograma_id UUID NOT NULL REFERENCES hseq_cronograma(id) ON DELETE CASCADE,
  destinatario_tipo VARCHAR(15) NOT NULL,
  destinatario_id UUID NOT NULL,
  regla VARCHAR(30) NOT NULL,
  enviado_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cronograma_id, destinatario_tipo, destinatario_id, regla)
);
CREATE INDEX hseq_cronograma_recordatorio_enviado_idx ON hseq_cronograma_recordatorio(enviado_at);

CREATE TABLE hseq_auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entidad VARCHAR(40) NOT NULL,
  entidad_id VARCHAR(100) NOT NULL,
  accion VARCHAR(40) NOT NULL,
  actor_id UUID,
  antes JSONB,
  despues JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX hseq_auditoria_entidad_idx ON hseq_auditoria(entidad, entidad_id, created_at DESC);
CREATE INDEX hseq_auditoria_actor_idx ON hseq_auditoria(actor_id, created_at DESC);
