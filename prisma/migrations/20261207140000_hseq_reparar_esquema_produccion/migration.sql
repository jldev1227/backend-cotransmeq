-- Completa el esquema HSEQ de Cotransmeq sin eliminar columnas ni tablas legacy.
-- La base conserva una versión anterior de varias tablas; las columnas nuevas
-- permiten que el cliente Prisma desplegado consulte el modelo actual.

ALTER TABLE hseq_sede
  ADD COLUMN IF NOT EXISTS codigo VARCHAR(40),
  ADD COLUMN IF NOT EXISTS departamento VARCHAR(120);

ALTER TABLE hseq_requisito_item
  ADD COLUMN IF NOT EXISTS codigo VARCHAR(100),
  ADD COLUMN IF NOT EXISTS tipo_evidencia VARCHAR(100);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_requisito_item' AND column_name = 'tipo'
  ) THEN
    EXECUTE 'UPDATE hseq_requisito_item SET tipo_evidencia = COALESCE(tipo_evidencia, tipo::text)';
  END IF;
END $$;

ALTER TABLE hseq_evidencia
  ADD COLUMN IF NOT EXISTS tipo_evidencia VARCHAR(100),
  ADD COLUMN IF NOT EXISTS datos_indicador JSONB;

ALTER TABLE hseq_evidencia_requisito
  ADD COLUMN IF NOT EXISTS item_id UUID,
  ADD COLUMN IF NOT EXISTS veredicto VARCHAR(30) NOT NULL DEFAULT 'POR_REVISAR';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_evidencia_requisito' AND column_name = 'requisito_item_id'
  ) THEN
    EXECUTE 'UPDATE hseq_evidencia_requisito SET item_id = COALESCE(item_id, requisito_item_id)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_evidencia_requisito' AND column_name = 'estado'
  ) THEN
    EXECUTE $sql$
      UPDATE hseq_evidencia_requisito
      SET veredicto = COALESCE(NULLIF(veredicto, 'POR_REVISAR'), NULLIF(estado::text, ''), 'POR_REVISAR')
      WHERE estado IS NOT NULL
    $sql$;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS hseq_evidencia_requisito_item_id_idx ON hseq_evidencia_requisito(item_id);

CREATE TABLE IF NOT EXISTS hseq_evidencia_sede (
  evidencia_id UUID NOT NULL REFERENCES hseq_evidencia(id) ON DELETE CASCADE,
  sede_id UUID NOT NULL REFERENCES hseq_sede(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  PRIMARY KEY (evidencia_id, sede_id)
);
CREATE INDEX IF NOT EXISTS hseq_evidencia_sede_sede_idx ON hseq_evidencia_sede(sede_id, evidencia_id);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_evidencia' AND column_name = 'sede_id'
  ) THEN
    EXECUTE $sql$
      INSERT INTO hseq_evidencia_sede (evidencia_id, sede_id)
      SELECT e.id, s.id
      FROM hseq_evidencia e
      JOIN hseq_sede s ON s.id::text = e.sede_id::text
      ON CONFLICT DO NOTHING
    $sql$;
  END IF;
END $$;

ALTER TABLE hseq_indicador
  ADD COLUMN IF NOT EXISTS elemento VARCHAR(100),
  ADD COLUMN IF NOT EXISTS normas JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE hseq_indicador_valor
  ADD COLUMN IF NOT EXISTS meta_aplicada DECIMAL(12,4);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_indicador_valor' AND column_name = 'meta'
  ) THEN
    EXECUTE $sql$
      UPDATE hseq_indicador_valor
      SET meta_aplicada = meta::text::numeric
      WHERE meta_aplicada IS NULL AND meta::text ~ '^-?[0-9]+([.][0-9]+)?$'
    $sql$;
  END IF;
END $$;

ALTER TABLE hseq_cronograma
  ADD COLUMN IF NOT EXISTS nueva_fecha DATE;

CREATE TABLE IF NOT EXISTS hseq_cronograma_sede (
  cronograma_id UUID NOT NULL REFERENCES hseq_cronograma(id) ON DELETE CASCADE,
  sede_id UUID NOT NULL REFERENCES hseq_sede(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  PRIMARY KEY (cronograma_id, sede_id)
);
CREATE INDEX IF NOT EXISTS hseq_cronograma_sede_sede_idx ON hseq_cronograma_sede(sede_id, cronograma_id);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_cronograma' AND column_name = 'sede_id'
  ) THEN
    EXECUTE $sql$
      INSERT INTO hseq_cronograma_sede (cronograma_id, sede_id)
      SELECT c.id, s.id
      FROM hseq_cronograma c
      JOIN hseq_sede s ON s.id::text = c.sede_id::text
      ON CONFLICT DO NOTHING
    $sql$;
  END IF;
END $$;

ALTER TABLE hseq_cronograma_historial
  ADD COLUMN IF NOT EXISTS estado VARCHAR(30) NOT NULL DEFAULT 'PROGRAMADA',
  ADD COLUMN IF NOT EXISTS fecha_programada DATE,
  ADD COLUMN IF NOT EXISTS fecha_ejecucion DATE,
  ADD COLUMN IF NOT EXISTS nueva_fecha DATE,
  ADD COLUMN IF NOT EXISTS observacion TEXT;

ALTER TABLE hseq_asignacion
  ADD COLUMN IF NOT EXISTS cronograma_id UUID,
  ADD COLUMN IF NOT EXISTS codigo_formato VARCHAR(100);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_asignacion' AND column_name = 'formato'
  ) THEN
    EXECUTE 'UPDATE hseq_asignacion SET codigo_formato = COALESCE(codigo_formato, formato::text)';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS hseq_asignacion_cronograma_id_idx ON hseq_asignacion(cronograma_id);

ALTER TABLE hseq_asignacion_destinatario
  ADD COLUMN IF NOT EXISTS destinatario_tipo VARCHAR(15) DEFAULT 'ADMIN',
  ADD COLUMN IF NOT EXISTS destinatario_nombre VARCHAR(255);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_asignacion_destinatario' AND column_name = 'tipo'
  ) THEN
    EXECUTE $sql$
      UPDATE hseq_asignacion_destinatario
      SET destinatario_tipo = CASE lower(tipo::text)
        WHEN 'conductor' THEN 'CONDUCTOR'
        WHEN 'driver' THEN 'CONDUCTOR'
        ELSE COALESCE(NULLIF(destinatario_tipo, ''), 'ADMIN')
      END
      WHERE tipo IS NOT NULL
    $sql$;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_asignacion_destinatario' AND column_name = 'nombre'
  ) THEN
    EXECUTE 'UPDATE hseq_asignacion_destinatario SET destinatario_nombre = COALESCE(destinatario_nombre, nombre::text)';
  END IF;
END $$;

UPDATE hseq_asignacion_destinatario
SET destinatario_tipo = 'ADMIN'
WHERE destinatario_tipo IS NULL OR btrim(destinatario_tipo) = '';
ALTER TABLE hseq_asignacion_destinatario ALTER COLUMN destinatario_tipo SET NOT NULL;

ALTER TABLE hseq_norma
  ADD COLUMN IF NOT EXISTS tipo VARCHAR(80),
  ADD COLUMN IF NOT EXISTS fecha_expedicion DATE,
  ADD COLUMN IF NOT EXISTS descripcion TEXT,
  ADD COLUMN IF NOT EXISTS texto TEXT,
  ADD COLUMN IF NOT EXISTS archivo_s3_key VARCHAR(1024),
  ADD COLUMN IF NOT EXISTS activa BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_norma' AND column_name = 'clase'
  ) THEN
    EXECUTE 'UPDATE hseq_norma SET tipo = COALESCE(tipo, clase::text)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_norma' AND column_name = 'vigente'
  ) THEN
    EXECUTE $sql$
      UPDATE hseq_norma
      SET activa = CASE WHEN lower(vigente::text) IN ('false', '0', 'no', 'inactivo') THEN FALSE ELSE TRUE END
    $sql$;
  END IF;
END $$;

ALTER TABLE hseq_analisis_normativo
  ADD COLUMN IF NOT EXISTS requisito_id UUID,
  ADD COLUMN IF NOT EXISTS aplicabilidad VARCHAR(30) NOT NULL DEFAULT 'PENDIENTE',
  ADD COLUMN IF NOT EXISTS justificacion TEXT,
  ADD COLUMN IF NOT EXISTS observacion TEXT,
  ADD COLUMN IF NOT EXISTS actualizado_por_id UUID;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_analisis_normativo' AND column_name = 'estado'
  ) THEN
    EXECUTE 'UPDATE hseq_analisis_normativo SET aplicabilidad = COALESCE(NULLIF(estado::text, ''''), aplicabilidad)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_analisis_normativo' AND column_name = 'analisis'
  ) THEN
    EXECUTE 'UPDATE hseq_analisis_normativo SET justificacion = COALESCE(justificacion, analisis::text)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_analisis_normativo' AND column_name = 'creado_por_id'
  ) THEN
    EXECUTE 'UPDATE hseq_analisis_normativo SET actualizado_por_id = COALESCE(actualizado_por_id, creado_por_id)';
  END IF;
  IF to_regclass('public.hseq_analisis_normativo_requisito') IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE hseq_analisis_normativo a
      SET requisito_id = enlace.requisito_id
      FROM (
        SELECT DISTINCT ON (analisis_id) analisis_id, requisito_id
        FROM hseq_analisis_normativo_requisito
        WHERE requisito_id IS NOT NULL
        ORDER BY analisis_id, requisito_id
      ) enlace
      WHERE a.id = enlace.analisis_id AND a.requisito_id IS NULL
    $sql$;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS hseq_analisis_normativo_norma (
  analisis_id UUID NOT NULL REFERENCES hseq_analisis_normativo(id) ON DELETE CASCADE,
  norma_codigo VARCHAR(100) NOT NULL REFERENCES hseq_norma(codigo) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  PRIMARY KEY (analisis_id, norma_codigo)
);
CREATE INDEX IF NOT EXISTS hseq_analisis_normativo_norma_codigo_idx
  ON hseq_analisis_normativo_norma(norma_codigo);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hseq_analisis_normativo' AND column_name = 'norma_codigo'
  ) THEN
    EXECUTE $sql$
      INSERT INTO hseq_analisis_normativo_norma (analisis_id, norma_codigo)
      SELECT a.id, n.codigo
      FROM hseq_analisis_normativo a
      JOIN hseq_norma n ON n.codigo = a.norma_codigo::text
      ON CONFLICT DO NOTHING
    $sql$;
  END IF;
END $$;
