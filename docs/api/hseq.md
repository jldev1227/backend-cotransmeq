# Centro de evidencias HSEQ / PESV

`/api/hseq` · código en [`src/modules/hseq/`](../../src/modules/hseq/)

La ruta `/dashboard/plan-trabajo` contiene únicamente el Centro de evidencias. Las lecturas requieren `acciones-correctivas:read` y las escrituras `acciones-correctivas:full`. Perfil, requisitos locales, evidencias y archivos pertenecen a la base/bucket independiente de cada empresa. El seed carga definiciones estáticas del HTML de referencia; no importa nombres, valores, adjuntos ni historiales operativos de ese archivo.

## Relaciones de datos

- Cada requisito tiene ítems de evidencia esperada normalizados y relaciones explícitas con normas y sus referencias. Un registro de evidencia se puede asociar a varios requisitos e ítems; cada vínculo conserva su veredicto, nota y revisor.
- Las sedes se relacionan muchos-a-muchos con evidencias y actividades. Los archivos conservan nombre, ubicación alternativa, tamaño y SHA-256 verificado; el contenido queda en S3 privado.
- Los indicadores tienen valores por vigencia y mes, con meta aplicada y relaciones a evidencias.
- El cronograma conserva recurrencia, sedes, asignaciones e historial de gestión. Las solicitudes de evidencia se asignan a uno o varios requisitos y a personas/sedes, con periodos expandidos según frecuencia.
- El análisis normativo enlaza requisitos y normas del catálogo, con aplicabilidad y justificación por vigencia.

## Rutas

| Método | Ruta | Acceso | Uso |
| --- | --- | --- | --- |
| GET | `/api/hseq/generalidades` | lectura | Lee la ficha de la empresa en `{ datos: {...} }` |
| PUT | `/api/hseq/generalidades` | escritura | Guarda la ficha de la empresa en `{ datos: {...} }` |
| GET | `/api/hseq/sedes` | lectura | Lista sedes |
| POST | `/api/hseq/sedes` | escritura | Crea una sede |
| GET | `/api/hseq/responsables` | lectura | Usuarios administrativos y conductores activos para los selectores |
| GET | `/api/hseq/requisitos` | lectura | Consulta catálogo y filtros de requisitos |
| POST | `/api/hseq/requisitos` | escritura | Crea requisitos propios con sus ítems esperados |
| GET | `/api/hseq/evidencias` | lectura | Consulta por vigencia/estado/búsqueda |
| POST | `/api/hseq/evidencias` | escritura | Crea evidencia con vínculos e ítems seleccionados |
| POST | `/api/hseq/evidencias/:id/archivos/presign` | escritura | Firma PUT de archivo privado, hasta 50 MiB |
| POST | `/api/hseq/archivos/:id/confirmar` | escritura | Comprueba tipo, tamaño y SHA-256 antes de aceptar el archivo |
| GET | `/api/hseq/archivos/:id/descargar` | lectura | Firma descarga temporal como adjunto |
| PATCH | `/api/hseq/evidencias/:id/vinculos/:linkId` | escritura | Actualiza el veredicto por requisito/ítem |
| PATCH | `/api/hseq/evidencias/:id/revision` | escritura | Actualiza estado general de la evidencia |
| GET | `/api/hseq/indicadores` | lectura | Catálogo y serie mensual para una vigencia |
| PUT | `/api/hseq/indicadores/:codigo/valores/:vigencia/:mes` | escritura | Guarda numerador, denominador, estado y evidencias relacionadas |
| GET | `/api/hseq/cronograma` | lectura | Lista actividades del cronograma |
| POST | `/api/hseq/cronograma` | escritura | Programa actividades únicas o recurrentes |
| PATCH | `/api/hseq/cronograma/:id` | escritura | Registra estado, ejecución, reprogramación y observaciones |
| GET | `/api/hseq/asignaciones/sugerencias` | lectura | Devuelve opciones históricas para autocompletar solicitudes y evidencias |
| GET | `/api/hseq/asignaciones` | lectura | Lista solicitudes de documentos con ocurrencias por frecuencia |
| POST | `/api/hseq/asignaciones` | escritura | Crea solicitudes con varios requisitos, destinatarios y frecuencia |
| PATCH | `/api/hseq/asignaciones/seguimiento/:id` | escritura | Actualiza el estado de una ocurrencia de entrega |
| GET | `/api/hseq/mis-actividades` | JWT + `mis-actividades:read` | Lista solo los periodos asignados al usuario interno |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia` | JWT + asignación propia | Inicia o reanuda una entrega asignada |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/presign` | JWT + asignación propia | Firma la subida privada de un archivo |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/confirmar` | JWT + asignación propia | Verifica tamaño y SHA-256 del soporte |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/finalizar` | JWT + asignación propia | Envía el periodo a revisión tras verificar al menos un archivo |
| GET | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/descargar` | JWT + asignación propia | Firma descarga temporal del soporte propio |
| GET | `/api/conductor-portal/mis-actividades` | JWT registrado de conductor | Lista solo los periodos asignados al conductor |
| POST | `/api/conductor-portal/mis-actividades/:seguimientoId/evidencia` | JWT + asignación propia | Inicia o reanuda una entrega asignada |
| POST | `/api/conductor-portal/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/presign` | JWT + asignación propia | Firma la subida privada de un archivo |
| POST | `/api/conductor-portal/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/confirmar` | JWT + asignación propia | Verifica tamaño y SHA-256 del soporte |
| POST | `/api/conductor-portal/mis-actividades/:seguimientoId/evidencia/:evidenciaId/finalizar` | JWT + asignación propia | Envía el periodo a revisión tras verificar al menos un archivo |
| GET | `/api/conductor-portal/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/descargar` | JWT + asignación propia | Firma descarga temporal del soporte propio |
| GET | `/api/hseq/normas` | lectura | Consulta el catálogo de normas |
| POST | `/api/hseq/normas` | escritura | Agrega una norma nueva |
| GET | `/api/hseq/analisis-normativo` | lectura | Análisis y requisitos sin analizar para una vigencia |
| PUT | `/api/hseq/analisis-normativo/:requisitoId` | escritura | Guarda aplicabilidad, normas y justificación |
| GET | `/api/hseq/auditoria` | lectura | Historial de cambios del centro para la vigencia |

## Almacenamiento y avisos

La carga de archivos se hace directamente al bucket privado con URL prefirmada, tope de 50 MiB, verificación de tamaño/tipo y SHA-256. Correo y WhatsApp se ofrecen como enlaces manuales; el cron del backend envía notificaciones solo dentro de la app y deduplica cada aviso.

CORS se configura por separado en cada bucket para el origen real de su frontend: método `PUT` y cabeceras `Content-Type` y `x-amz-checksum-sha256`. No se hizo ningún cambio remoto de AWS.

## Migración y catálogo

La migración `20261129180000_centro_evidencias_normalizado` normaliza los ítems y las relaciones requisito-norma y crea las demás relaciones del centro. También **elimina las tablas y los registros del plan anual anterior**, como solicitó el usuario. No se aplicó a ninguna base. La migración previa `20261128170000_hseq_workspace` debe estar registrada antes de esta si la base aún no tiene el esquema inicial HSEQ.

La baja de tablas elimina también el inventario de adjuntos legacy en la base, pero no borra objetos del bucket S3. Si se requiere retirar esos archivos físicos, identifica y depura su prefijo por separado después de validar el destino y el respaldo.

En cada base por separado, confirma el destino, toma el respaldo requerido y aplica manualmente la SQL en transacción de acuerdo con [AGENTS.md](../../AGENTS.md); no uses `prisma migrate deploy`. Después registra la migración y ejecuta `npm run hseq:catalogo` contra esa base. El seed es idempotente: define el catálogo base y no crea valores operativos.
