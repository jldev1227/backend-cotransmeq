# Centro de evidencias HSEQ / PESV

`/api/hseq` · código en [`src/modules/hseq/`](../../src/modules/hseq/)

La ruta `/dashboard/plan-trabajo` contiene únicamente el Centro de evidencias. Las consultas aceptan `plan-trabajo:limited` o superior y la gestión requiere `plan-trabajo:full`. El nivel `limited` puede crear evidencias y subir archivos solo a evidencias creadas por esa misma persona; no puede modificar requisitos o asignaciones, revisar, descartar ni editar evidencias de otras personas. Perfil, requisitos locales, evidencias y archivos pertenecen a la base/bucket independiente de cada empresa. El seed carga definiciones estáticas del HTML de referencia; no importa nombres, valores, adjuntos ni historiales operativos de ese archivo.

## Relaciones de datos

- Cada requisito tiene ítems de evidencia esperada normalizados y relaciones explícitas con normas y sus referencias. Un registro de evidencia se puede asociar a varios requisitos e ítems; cada vínculo conserva su veredicto, nota y revisor.
- Las sedes se relacionan muchos-a-muchos con evidencias y actividades. Los archivos conservan nombre, ubicación alternativa, tamaño y SHA-256 verificado; el contenido queda en S3 privado.
- Los indicadores tienen valores por vigencia y mes, con meta aplicada y relaciones a evidencias.
- El cronograma conserva recurrencia, sedes, asignaciones e historial de gestión. Las solicitudes de evidencia se asignan a uno o varios requisitos y a personas/sedes, con periodos expandidos según frecuencia. «Mis actividades» omite periodos futuros y conserva los vencidos mientras estén pendientes o requieran corrección.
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
| PATCH | `/api/hseq/requisitos/:id` | `plan-trabajo:full` | Actualiza requisito, ítems y relaciones normativas |
| POST | `/api/hseq/requisitos` | escritura | Crea requisitos propios con sus ítems esperados |
| GET | `/api/hseq/evidencias` | lectura | Consulta por vigencia/estado/búsqueda |
| POST | `/api/hseq/evidencias` | `plan-trabajo:limited` | Crea evidencia con vínculos e ítems seleccionados |
| POST | `/api/hseq/evidencias/:id/archivos/presign` | `plan-trabajo:limited` | Firma PUT de archivo privado, hasta 50 MiB; nivel limitado solo en evidencias propias |
| POST | `/api/hseq/archivos/:id/confirmar` | `plan-trabajo:limited` | Comprueba tipo, tamaño y SHA-256; nivel limitado solo en evidencias propias |
| GET | `/api/hseq/archivos/:id/descargar` | lectura | Firma descarga temporal como adjunto |
| POST | `/api/hseq/archivos/:id/descartar` | escritura | Descarta un archivo verificado con motivo y solicita ajuste si era el último soporte |
| PATCH | `/api/hseq/evidencias/:id/vinculos/:linkId` | escritura | Actualiza el veredicto por requisito/ítem |
| PATCH | `/api/hseq/evidencias/:id/revision` | escritura | Actualiza estado general de la evidencia |
| GET | `/api/hseq/indicadores` | lectura | Catálogo y serie mensual para una vigencia |
| GET | `/api/hseq/divulgaciones` | lectura | Lista divulgaciones de una vigencia y sus destinatarios |
| POST | `/api/hseq/divulgaciones` | escritura | Crea una divulgación en borrador y asigna sus destinatarios |
| POST | `/api/hseq/divulgaciones/:id/archivos/presign` | escritura | Firma la subida de un adjunto de divulgación en borrador |
| POST | `/api/hseq/divulgaciones/archivos/:id/confirmar` | escritura | Verifica tamaño y SHA-256 del adjunto |
| GET | `/api/hseq/divulgaciones/:id/archivos/:archivoId/descargar` | lectura | Firma la descarga temporal de un adjunto verificado |
| POST | `/api/hseq/divulgaciones/:id/publicar` | escritura | Publica la divulgación y notifica a sus conductores asignados |
| POST | `/api/hseq/divulgaciones/:id/cerrar` | escritura | Cierra una divulgación |
| PUT | `/api/hseq/indicadores/:codigo/valores/:vigencia/:mes` | escritura | Guarda numerador, denominador, estado y evidencias relacionadas |
| GET | `/api/hseq/cronograma` | lectura | Lista actividades del cronograma |
| POST | `/api/hseq/cronograma` | escritura | Programa actividades únicas o recurrentes |
| PATCH | `/api/hseq/cronograma/:id` | escritura | Registra estado, ejecución, reprogramación y observaciones |
| GET | `/api/hseq/asignaciones/sugerencias` | lectura | Devuelve opciones históricas para autocompletar solicitudes y evidencias |
| GET | `/api/hseq/asignaciones` | lectura | Lista solicitudes de documentos con ocurrencias por frecuencia |
| POST | `/api/hseq/asignaciones` | escritura | Crea solicitudes con varios requisitos, destinatarios y frecuencia |
| PATCH | `/api/hseq/asignaciones/:id/seguimientos/:seguimientoId` | escritura | Actualiza el estado de una ocurrencia de entrega |
| GET | `/api/hseq/mis-actividades` | JWT + `mis-actividades:read` | Lista solo los periodos asignados al usuario interno |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia` | JWT + asignación propia | Inicia o reanuda una entrega asignada |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/presign` | JWT + asignación propia | Firma la subida privada de un archivo |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/confirmar` | JWT + asignación propia | Verifica tamaño y SHA-256 del soporte |
| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/finalizar` | JWT + asignación propia | Envía el periodo a revisión tras verificar al menos un archivo |
| GET | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/descargar` | JWT + asignación propia | Firma descarga temporal del soporte propio |
| GET | `/api/conductor-portal/mis-actividades` | JWT registrado de conductor | Lista solo los periodos asignados al conductor |
| GET | `/api/conductor-portal/divulgaciones` | JWT registrado de conductor | Lista las divulgaciones publicadas asignadas al conductor |
| POST | `/api/conductor-portal/divulgaciones/:id/leida` | JWT registrado + destinatario | Marca una divulgación como leída |
| GET | `/api/conductor-portal/divulgaciones/:id/archivos/:archivoId/descargar` | JWT registrado + destinatario | Firma la descarga temporal de un adjunto publicado |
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

## Gestión de asignaciones y evidencias (diciembre 2026)

| Método | Ruta | Permiso | Función |
|---|---|---|---|
| PATCH | `/api/hseq/asignaciones/:id` | `plan-trabajo:full` | Edita actividad, requisitos y destinatarios; conserva entregas |
| GET | `/api/hseq/evidencias/:id/detalle` | `plan-trabajo:read` | Archivos verificados con enlaces temporales de vista previa y descarga e historial |
| PATCH | `/api/hseq/archivos/:id/metadatos` | `plan-trabajo:full` | Fecha documental verificada manualmente y descripción corta |
| GET | `/api/hseq/exportar.zip` | `plan-trabajo:read` | ZIP de archivos verificados; requiere `vigencia`; admite `evidencia_id` |

El permiso PESV es independiente de Acciones correctivas. Administración y HSEQ mantienen acceso completo; las demás áreas administrativas necesitan una delegación personal explícita `plan-trabajo:read`. `Mis actividades` conserva su propio permiso y comprueba el destinatario por identidad del token.

Las asignaciones con entregas no permiten cambiar frecuencia o vigencia: se crea otra asignación para el nuevo calendario. Retirar un destinatario usa `retirado_at`; sus entregas permanecen consultables en el dashboard. Los periodos pendientes reprogramados utilizan `archivado_at`. La revisión sincroniza evidencia y seguimiento en transacción; solicitar ajuste exige observación. Las notificaciones se guardan antes de emitirlas al socket. Una entrega repetida confirma el resultado y no duplica la notificación de revisión.

El ZIP conserva la extensión original y aplica `AAAA-MM-DD, Descripción Corta.ext`. La fecha proviene exclusivamente de `fecha_documento`, confirmada manualmente; si falta usa `Sin fecha verificada`. El nombre original y la clave S3 permanecen intactos. Los nombres repetidos reciben un consecutivo.

Aplicar antes del despliegue `20261202120000_hseq_gestion_evidencias`. Es aditiva y migra los overrides que tenían Acciones correctivas a la nueva clave PESV. No concede permisos a cuentas identificadas solo por nombre.

Validación aislada: `npx vitest run --config vitest.hseq.config.ts` (Prisma y S3 simulados; no accede a producción).

| POST | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/retirar` | JWT + asignación propia | Retira un archivo del borrador de entrega |
| POST | `/api/conductor-portal/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/retirar` | JWT + asignación propia | Retira un archivo del borrador de entrega |
| PUT | `/api/hseq/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/contenido` | `mis-actividades` + propietario | Respaldo multipart de subida para redes que bloquean S3 |
| PUT | `/api/conductor-portal/mis-actividades/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/contenido` | Token del portal + propietario | Respaldo multipart de subida para redes que bloquean S3 |

| DELETE | `/api/hseq/asignaciones/:id` | `plan-trabajo:full` | Retira lógicamente una asignación sin eliminar entregas, archivos o seguimientos |
