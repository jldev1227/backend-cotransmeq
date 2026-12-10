# Audiencias y diligenciamientos

`/api/audiencias` · código en [`src/modules/audiencias/`](../../src/modules/audiencias/) · seguimiento compartido para encuestas, asistencias y evaluaciones.

Una actividad nueva puede convocar a toda la empresa o a grupos concretos: administrativos por área o persona, conductores por sede o persona, o una combinación de ambos. El servidor resuelve personas activas y guarda un snapshot de identidad, área/sede y estado al publicar/crear. Los registros anteriores no reciben destinatarios retroactivos, por lo que no generan ausencias históricas falsas.

## Audiencia

```json
{ "modo": "TODOS" }
```

```json
{
  "modo": "PERSONALIZADO",
  "administrativos": { "incluido": true, "modo": "AREAS", "areas": ["hseq"], "ids": [] },
  "conductores": { "incluido": true, "modo": "SEDES", "sedes": ["YOPAL"], "ids": [] }
}
```

Para usuarios administrativos, `modo` admite `TODOS`, `AREAS` o `ESPECIFICOS`; para conductores, `TODOS`, `SEDES` o `ESPECIFICOS`. `YOPAL` y `VILLANUEVA` son las sedes admitidas. Ambos grupos pueden combinarse; al menos uno debe estar incluido. La lista se fija al publicar la encuesta o al crear la asistencia/evaluación.

## Rutas

| Método | Ruta | Acceso | Uso |
|---|---|---|---|
| GET | `/api/audiencias/catalogo` | `full` en encuestas, asistencias o evaluaciones | Busca áreas, sedes y personas activas; acepta `tipo`, `q` e `ids` |
| GET | `/api/audiencias/:tipo/:id` | `read` en el módulo del tipo | Devuelve padrón, estados y conteos |
| PATCH | `/api/audiencias/:tipo/:id/destinatarios/:destinatarioId/justificar` | `full` en el módulo del tipo | Justifica una persona pendiente, vencida o ausente |

`:tipo` es `ENCUESTA`, `ASISTENCIA` o `EVALUACION`. El PATCH recibe `{ "motivo": "…" }` con un motivo de 3 a 1000 caracteres; no permite sobreescribir diligenciamientos ya completados. Los resultados incluyen persona, área/sede, estado, fecha de respuesta y motivo de justificación cuando exista.

## Estados y vencimientos

- Encuesta: `PENDIENTE`, `RESPONDIDA` o `VENCIDA` al cerrar o superar su fecha límite.
- Asistencia: `PENDIENTE`, `ASISTIO`, `NO_ASISTIO` al pasar la hora final del evento o `JUSTIFICADA`.
- Evaluación: `PENDIENTE`, `RESPONDIDA` o `VENCIDA` 30 días después de su creación; la app móvil mantiene el plazo que ya aplica a las evaluaciones.

El panel refresca el padrón cada 30 segundos. Las notificaciones in-app y push se crean solo para personas pendientes de la audiencia. Las respuestas desde las apps usan la sesión y el ID de usuario/conductor. Los enlaces públicos de asistencia, encuestas y evaluaciones aceptan respuestas de cualquier persona; la identificación se usa solo para actualizar el seguimiento cuando coincide de forma única con una convocatoria. Las encuestas dirigidas también admiten su enlace público general.

## Persistencia y despliegue

La migración aditiva [`20261205100000_hseq_audiencias_diligenciamientos`](../../prisma/migrations/20261205100000_hseq_audiencias_diligenciamientos/migration.sql) agrega `audiencia` a las tres entidades y crea `hseq_actividad` / `hseq_actividad_destinatario`. Debe ejecutarse en cada empresa antes de desplegar el backend; no modifica datos previos ni se ejecuta automáticamente desde esta integración.
