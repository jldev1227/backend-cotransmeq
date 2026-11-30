# Vehículos (flota)

`/api/vehiculos` y `/api/flota/basicos` · código en [`src/modules/vehiculos/`](../../src/modules/vehiculos/) · permiso [`flota`](../permisos.md#catálogo-de-módulos) para escribir

Ficha de cada vehículo de la flota (tabla `vehiculos`): placa única, datos de la
tarjeta de propiedad, propietario vinculado por `tercero_propietario_id` a
[terceros](./terceros.md) y su snapshot visible en `propietario_nombre` y
`propietario_identificacion`,
conductor titular (`conductor_id`), estado operativo (`disponible`, `programado`,
`servicio`, `mantenimiento`, `inactivo`, `desvinculado`) y kilometraje. La hoja de
vida documental está en [vehiculos-documentos](./vehiculos-documentos.md), los
planes y órdenes de taller en [mantenimiento](./mantenimiento.md) y los tanqueos en
[combustible](./combustible.md).

`mostrar_auditoria` es una marca booleana de inclusión en PESV (por defecto `false`).
Solo Administración, Operaciones o un usuario con rol administrador pueden cambiarla
desde la columna «Mostrar auditoría». Cada usuario puede activar o desactivar en su
perfil el modo auditoría; al activarlo, se filtran los vehículos y los registros
relacionados con conductores o vehículos clasificados. La migración elimina la columna
anterior `oculto` y deja las fichas sin clasificar.
La papelera (`deleted_at`) sigue siendo reversible. El `kilometraje` de la ficha no lo mantiene esta API:
lo escribe cada hora el cron `sincronizar-kilometraje` con el `km_final` del último
preoperacional entregado, y nunca lo baja. Las columnas del FUEC
(`numero_interno`, `tarjeta_operacion`, `empresa_afiliacion`) tampoco se escriben
aquí: las completa la emisión de [extractos](./extractos.md).

Cambiar `tercero_propietario_id` modifica la afiliación vigente. No reescribe los
propietarios ni valores guardados en liquidaciones y cierres finales anteriores.

## Acceso

| Operación | Guarda |
|---|---|
| Todas | `sesión` (hook `onRequest` del plugin) |
| `GET` | sin permiso de módulo, a propósito: exigir `read` dejaría fuera a quien tiene `limited` (comentario en `vehiculos.routes.ts`) |
| `POST`, `PUT`, `PATCH`, `DELETE` | `flota:full` (`preHandler` en la constante `puedeEscribir`) |
| `POST /api/vehiculos/masivo` | además, las acciones de papelera exigen admin u Operaciones/Talento Humano; si no, 403 `{ success: false, message }` |

`flota` es `general: true`: cualquier usuario autenticado tiene `full`, así que
`flota:full` solo deja fuera a quien tenga lista blanca (`permisos_rutas`) sin ese
nivel. Cambiar `mostrar_auditoria` requiere Administración, Operaciones o el rol
administrador.

## Endpoints

| Método | Ruta | Acceso | Qué hace |
|---|---|---|---|
| GET | `/api/flota/basicos` | sesión | Lista liviana para selectores |
| GET | `/api/vehiculos` | sesión | Lista completa, sin eliminados; aplica el modo auditoría por usuario |
| GET | `/api/vehiculos/deleted/list` | sesión | Papelera |
| GET | `/api/vehiculos/:id` | sesión | Ficha con conductor y servicios |
| POST | `/api/vehiculos` | `flota:full` | Crea un vehículo |
| PUT | `/api/vehiculos/:id` | `flota:full` | Edita un vehículo |
| DELETE | `/api/vehiculos/:id` | `flota:full` | Lo manda a la papelera |
| POST | `/api/vehiculos/:id/restore` | `flota:full` | Lo saca de la papelera |
| POST | `/api/vehiculos/masivo` | `flota:full` + admin/operaciones/talento_humano | Oculta, muestra, elimina o restaura en lote |

Las rutas con `:id` validan el parámetro con el esquema JSON de Fastify
(`format: 'uuid'`): un id mal formado responde 400 con el formato de Fastify.

### `GET /api/flota/basicos`

Para `<select>`: vehículos no eliminados, ordenados por placa; se aplica el modo auditoría del usuario.

**Respuesta 200**

```json
{ "success": true, "count": 1,
  "data": [ { "id": "uuid", "placa": "ABC123", "marca": "…", "modelo": "…", "clase_vehiculo": "…",
              "estado": "disponible", "mostrar_auditoria": false,
              "conductores": { "id": "uuid", "nombre": "…", "apellido": "…" } } ] }
```

### `GET /api/vehiculos`

**Query**

| Parámetro | Tipo | Por defecto | Descripción |
|---|---|---|---|
| `selector_pesv` | `'1'` | — | Solo Administración y Operaciones: lista sin aplicar su filtro personal para administrar la clasificación PESV |

**Respuesta 200** — `{ success, data, count }`. Cada elemento lleva todas las
columnas de `vehiculos` y `conductores: { id, nombre, apellido, email, telefono, estado }`
(o `null`). Sin eliminados; orden por `created_at` descendente.

### `GET /api/vehiculos/deleted/list`

Lista los vehículos con `deleted_at`, por fecha de eliminación descendente.
Responde `{ success, data, count }`.

### `GET /api/vehiculos/:id`

**Respuesta 200** — `{ success, data }` con todas las columnas del vehículo,
`conductores: { id, nombre, apellido, email, telefono, estado } | null` y
`servicio: [{ id, estado, fecha_solicitud, origen_especifico, destino_especifico }]`.

No filtra `deleted_at`: también devuelve vehículos que están en la papelera.

**Errores**

| Código | Cuándo | Cuerpo |
|---|---|---|
| 404 | No existe | `{ "success": false, "message": "Vehículo no encontrado" }` |

### `POST /api/vehiculos`

**Body** — pasa dos validaciones: el esquema JSON de la ruta (Fastify, 400) y
después zod (`createVehiculoSchema` en `vehiculos.schema.ts`), que descarta lo que
no conoce.

| Campo | Tipo | Obligatorio | Notas |
|---|---|---|---|
| `placa` | string | sí | Mínimo 6 caracteres; única |
| `clase_vehiculo` | string | sí | Mínimo 2 |
| `marca`, `linea` | string | no | Mínimo 2 |
| `modelo` | string | no | Mínimo 1 |
| `color`, `tipo_carroceria`, `combustible`, `numero_motor`, `vin`, `numero_serie`, `numero_chasis` | string | no | |
| `propietario_nombre`, `propietario_identificacion` | string | no | Texto libre |
| `kilometraje` | entero ≥ 0 | no | El esquema JSON admite decimales; zod exige entero |
| `estado` | enum | no | `disponible` (defecto de la base), `programado`, `servicio`, `mantenimiento`, `inactivo`, `desvinculado` |
| `fecha_matricula` | string | no | La columna es texto |
| `conductor_id` | uuid | no | Conductor titular |
| `capacidad_pasajeros` | number ≥ 1 | — | Lo acepta el esquema JSON, pero zod lo descarta: no existe en la tabla |

**Respuesta 201** — `{ success, message, data }` con el vehículo creado y
`conductores: { id, nombre, apellido, email, telefono }`.

**Errores**

| Código | Cuándo | Cuerpo |
|---|---|---|
| 400 | Esquema JSON (campo requerido, `minLength`, enum, uuid) | formato de Fastify |
| 400 | Placa repetida (`Unique constraint`) | `{ "success": false, "message": "Ya existe un vehículo con esa placa" }` |
| 500 | Rechazo de zod, `conductor_id` inexistente y cualquier otro fallo | formato de Fastify (`{ statusCode, error, message }`) |

### `PUT /api/vehiculos/:id`

Mismos campos que el alta, todos opcionales (`updateVehiculoSchema`); no hay
esquema JSON de body, solo zod. Solo cambia lo que llega.

**Respuesta 200** — `{ success, message, data }` con el vehículo y su conductor.

**Errores**: 404 `{ success: false, message: 'Vehículo no encontrado' }` si no
existe (error `P2025` de Prisma); un rechazo de zod o una placa repetida salen como
500 con el formato de Fastify.

### `DELETE /api/vehiculos/:id`

Borrado lógico: pone `deleted_at`. Responde `{ success, message }`. No mira si ya
estaba en la papelera (vuelve a escribir la fecha).

### `POST /api/vehiculos/:id/restore`

Pone `deleted_at = null`. Responde `{ success, message, data: {} }` (ver
Observaciones: `data` llega vacío). 404 `{ success: false, message }` si no existe.

### `POST /api/vehiculos/masivo`

**Body** (esquema JSON de la ruta)

| Campo | Tipo | Obligatorio | Notas |
|---|---|---|---|
| `ids` | uuid[] | sí | Vacío → 400 |
| `accion` | enum | sí | `eliminar` (papelera), `restaurar` |

Es un `updateMany` sobre los ids.

**Respuesta 200** — `{ success, message: "N vehículos …", data: { count } }`.

**Errores**: 400 `Se requieren IDs para la operación masiva`; 403 con el control de área; 500 `{ success: false, message: 'Error en operación masiva', error }`.

## Efectos

- **Socket.IO** (a todos los conectados, ver [tiempo real](../tiempo-real.md)):
  `vehiculo-creado` (el vehículo), `vehiculo-actualizado` (el vehículo) y
  `vehiculo-eliminado` (`{ id }`), declarados en `EVENTOS_VEHICULO`
  (`vehiculos.events.ts`); `vehiculos:actualizacion-masiva` (`{ accion, count }`) desde el controlador.
  Restaurar no emite nada. La mezcla de guion y dos puntos es heredada: los nombres
  son los que ya escucha `/dashboard/flota` y no se renombran.
- **Registro de actividad**: el hook global anota cada escritura que termina bien
  (ver [actividad](./actividad.md)). `POST /api/vehiculos/masivo` queda con la
  frase «importó vehículos», aunque la ruta oculta, muestra, elimina o restaura.
- **Cron `sincronizar-kilometraje`** (cada hora, minuto 20, hora de Bogotá):
  actualiza `vehiculos.kilometraje` desde los preoperacionales (ver
  [tareas programadas](../tareas-programadas.md)).

## Observaciones

- `POST /api/vehiculos/:id/restore` responde
  `data: {}`: su esquema de respuesta declara `data: { type: 'object' }` sin
  propiedades y el serializador de Fastify la vacía. El alta sí declara
  `additionalProperties: true` y devuelve el vehículo (`vehiculos.routes.ts`).
  el campo `error` (el esquema 403 solo tiene `success` y `message`).
- `DELETE /api/vehiculos/:id` con un id inexistente responde **500**, no 404: el
  controlador busca el texto `Record to delete does not exist`, pero el servicio
  hace un `update` y Prisma dice `Record to update not found`
  (`vehiculos.controller.ts`).
- Los rechazos de zod salen como 500 con el JSON de zod en `message`: el
  controlador los relanza y no hay manejador de errores. Le pasa siempre a `PUT`, y
  a `POST` cuando el esquema JSON los deja pasar (un `kilometraje` decimal).
- Placa repetida: 400 en `POST`, 500 en `PUT`.
- Los comentarios de `deleted/list` y `restore` dicen «solo para administradores»,
  pero el código no lo comprueba: listar la papelera pide solo sesión.
- `GET /api/vehiculos/:id` trae **todos** los servicios del vehículo, sin límite y
  sin filtrar los borrados.
- `PUT`, `DELETE` y `restore` no actualizan `updated_at` (la columna no tiene
  `@updatedAt`); las operaciones masivas sí.
