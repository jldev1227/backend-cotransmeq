# Centro HSEQ / PESV

`/api/hseq` · código en [`src/modules/hseq/`](../../src/modules/hseq/)

El módulo comparte permiso con el plan anual: lecturas con `acciones-correctivas:read` y escrituras con `acciones-correctivas:full`. Cada empresa guarda su perfil, registros y objetos en su propia base y bucket. Los 137 requisitos y 205 fichas de indicadores son definiciones estáticas derivadas del HTML de referencia; no se importan valores, observaciones, archivos ni historial de sus empresas.

## Rutas

| Método | Ruta | Acceso | Uso |
| --- | --- | --- | --- |
| GET | `/api/hseq/generalidades` | `acciones-correctivas:read` | Lee el perfil de la empresa |
| PUT | `/api/hseq/generalidades` | `acciones-correctivas:full` | Guarda `{ datos: { ... } }` y audita el cambio |
| GET | `/api/hseq/requisitos` | `acciones-correctivas:read` | Lista el catálogo activo; `?incluirInactivos=true` incluye inactivos |
| POST | `/api/hseq/requisitos` | `acciones-correctivas:full` | Añade un requisito propio de la empresa |
| GET | `/api/hseq/responsables` | `acciones-correctivas:read` | Lista usuarios administrativos y conductores activos (solo campos de selección) |
| GET | `/api/hseq/evidencias` | `acciones-correctivas:read` | Lista evidencias no eliminadas para `?vigencia=YYYY` |
| GET | `/api/hseq/plan-ocurrencias` | `acciones-correctivas:read` | Lista ocurrencias del plan y los soportes anteriores sin copiarlos |
| GET | `/api/hseq/plan-archivos/:id/descargar` | `acciones-correctivas:read` | Firma descarga forzada para un soporte histórico del plan |
| POST | `/api/hseq/evidencias` | `acciones-correctivas:full` | Crea la ficha y sus relaciones `{ vigencia, actividad, requisito_ids, ocurrencia_id?, ... }` |
| POST | `/api/hseq/evidencias/:id/archivos/presign` | `acciones-correctivas:full` | Firma una carga PUT para un archivo de hasta 50 MiB |
| POST | `/api/hseq/archivos/:id/confirmar` | `acciones-correctivas:full` | Confirma en S3 tamaño, tipo y SHA-256 antes de aceptar el archivo |
| GET | `/api/hseq/archivos/:id/descargar` | `acciones-correctivas:read` | Firma descarga temporal con `application/octet-stream` y `attachment` |
| PATCH | `/api/hseq/evidencias/:id/revision` | `acciones-correctivas:full` | Guarda `APROBADA` o `REQUIERE_AJUSTE` y una observación |
| GET | `/api/hseq/indicadores` | `acciones-correctivas:read` | Lista fichas y valores mensuales para `?vigencia=YYYY` |
| PUT | `/api/hseq/indicadores/:codigo/valores/:vigencia/:mes` | `acciones-correctivas:full` | Guarda numerador, denominador, estado, observación y `evidencia_ids` |
| GET | `/api/hseq/cronograma` | `acciones-correctivas:read` | Lista las tareas del año solicitado |
| GET | `/api/hseq/auditoria` | `acciones-correctivas:read` | Lista cambios y revisiones del año con nombre del actor |
| POST | `/api/hseq/cronograma` | `acciones-correctivas:full` | Crea tarea puntual o serie periódica, asigna usuarios y notifica en la app |
| PATCH | `/api/hseq/cronograma/:id` | `acciones-correctivas:full` | Cambia estado de una tarea y fecha de ejecución |

La API devuelve `{ success: true, data }`. Los errores de dominio incluyen `code` estable (`HSEQ_DATOS_INVALIDOS`, `HSEQ_NO_ENCONTRADO`, `HSEQ_INTEGRIDAD_ARCHIVO`); los fallos internos no exponen mensajes de infraestructura.

## Archivos privados

El navegador calcula SHA-256 y sube directamente a S3 con una URL de vida corta. El backend firma tipo, longitud y checksum, luego confirma los metadatos del objeto; si el proveedor no ofrece el checksum nativo, lo verifica leyendo el objeto en streaming. Nunca se sirve vista previa: la descarga firmada fuerza `Content-Disposition: attachment` y `application/octet-stream`.

La ruta del plan anual conserva los soportes históricos en su tabla y objetos S3 originales. El centro HSEQ los muestra como históricos y permite descargarlos por la ruta existente; al crear nuevas evidencias se puede asociar una ocurrencia del plan. La migración agrega una relación nullable, sin copiar ni borrar archivos históricos.

Las actividades asignadas generan notificaciones dentro de la app al crearse y recordatorios diarios a las 8:00 a. m. (hora de Bogotá) hasta su fecha: una alerta de próxima actividad dentro de 7 días, una alerta el día anterior y una el día programado. La clave de deduplicación por actividad, persona y ventana evita duplicados entre instancias. No se envían correos ni WhatsApp automáticamente.

Configura CORS por separado en cada bucket y permite únicamente el origen real de su frontend. Para el `PUT` directo permite el método `PUT` y las cabeceras `Content-Type` y `x-amz-checksum-sha256`; no compartas una URL comodín ni hagas público el bucket. El bucket debe seguir siendo privado y con versionado/cifrado según la configuración vigente de la empresa.

## Despliegue de base y catálogo

`prisma/migrations/20261128170000_hseq_workspace/migration.sql` es aditiva. No uses `prisma migrate deploy`: el historial de migraciones diverge de las bases. En cada empresa por separado, confirma el destino, toma respaldo y aplica la SQL en transacción siguiendo el procedimiento de [AGENTS.md](../../AGENTS.md). Verifica que no cambien conteos de tablas existentes. Después de aplicar el DDL y registrar la migración en `_prisma_migrations`, ejecuta `npm run hseq:catalogo` únicamente contra esa base, y valida 137 filas de catálogo de requisitos y 205 indicadores. El seed es idempotente y no crea datos operativos.

La migración y el seed no se ejecutan al iniciar la aplicación ni forman parte de este cambio local.
