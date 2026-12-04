ALTER TABLE hseq_evidencia_archivo ADD COLUMN IF NOT EXISTS fecha_documento date;
ALTER TABLE hseq_evidencia_archivo ADD COLUMN IF NOT EXISTS descripcion_corta varchar(200);
ALTER TABLE hseq_asignacion_destinatario ADD COLUMN IF NOT EXISTS retirado_at timestamptz;
ALTER TABLE hseq_asignacion_seguimiento ADD COLUMN IF NOT EXISTS archivado_at timestamptz;
-- Conserva las listas personales existentes al separar el permiso PESV.
UPDATE users SET permisos_rutas = permisos_rutas::jsonb || jsonb_build_object('plan-trabajo', permisos_rutas::jsonb->'acciones-correctivas')
WHERE jsonb_typeof(permisos_rutas::jsonb) = 'object'
  AND permisos_rutas::jsonb ? 'acciones-correctivas'
  AND NOT (permisos_rutas::jsonb ? 'plan-trabajo');
