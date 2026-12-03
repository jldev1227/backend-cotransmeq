CREATE TABLE IF NOT EXISTS hseq_divulgacion (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo VARCHAR(180) NOT NULL,
  resumen VARCHAR(500),
  contenido TEXT,
  vigencia INTEGER NOT NULL,
  estado VARCHAR(20) NOT NULL DEFAULT 'BORRADOR' CHECK (estado IN ('BORRADOR', 'PUBLICADA', 'CERRADA')),
  publicado_at TIMESTAMPTZ,
  creado_por_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hseq_divulgacion_vigencia_estado_idx
  ON hseq_divulgacion(vigencia, estado, created_at DESC);
CREATE INDEX IF NOT EXISTS hseq_divulgacion_deleted_idx ON hseq_divulgacion(deleted_at);

CREATE TABLE IF NOT EXISTS hseq_divulgacion_archivo (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  divulgacion_id UUID NOT NULL REFERENCES hseq_divulgacion(id) ON DELETE CASCADE,
  s3_key VARCHAR(1024) NOT NULL UNIQUE,
  nombre_archivo VARCHAR(255) NOT NULL,
  mime_type VARCHAR(255) NOT NULL,
  tamano_bytes INTEGER NOT NULL CHECK (tamano_bytes > 0),
  checksum_sha256 VARCHAR(64) NOT NULL,
  estado VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'VERIFICADO', 'FALLIDO')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verificado_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hseq_divulgacion_archivo_estado_idx
  ON hseq_divulgacion_archivo(divulgacion_id, estado, created_at);

CREATE TABLE IF NOT EXISTS hseq_divulgacion_destinatario (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  divulgacion_id UUID NOT NULL REFERENCES hseq_divulgacion(id) ON DELETE CASCADE,
  destinatario_tipo VARCHAR(20) NOT NULL CHECK (destinatario_tipo IN ('CONDUCTOR', 'ADMIN')),
  destinatario_id UUID NOT NULL,
  destinatario_nombre VARCHAR(200),
  sede_nombre VARCHAR(120),
  asignado_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notificado_at TIMESTAMPTZ,
  leido_at TIMESTAMPTZ,
  CONSTRAINT hseq_divulgacion_destinatario_unico UNIQUE (divulgacion_id, destinatario_tipo, destinatario_id)
);
CREATE INDEX IF NOT EXISTS hseq_divulgacion_destinatario_persona_idx
  ON hseq_divulgacion_destinatario(destinatario_tipo, destinatario_id, leido_at);
