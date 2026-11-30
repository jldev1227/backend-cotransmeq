# Modo auditoría PESV

La clasificación PESV define qué conductores y vehículos entran en una vista de
auditoría. En Conductores y Flota, Administración y Operaciones marcan la columna
**Mostrar auditoría**. Un administrador también puede clasificar desde su rol.

Cada persona activa o desactiva su propio modo desde **Mi perfil**. El cambio se
guarda en `usuarios.modo_auditoria_pesv` y se aplica a las lecturas del backend:

- Los listados directos de conductores y vehículos muestran solo los que tienen
  `mostrar_auditoria = true`.
- Los registros relacionados aparecen si corresponden a un conductor PESV o a
  un vehículo PESV. Las relaciones asociadas se conservan como contexto.
- Las lecturas Prisma y los agregados aplican el mismo filtro. Las consultas SQL
  de los paneles lo aplican explícitamente.
- El filtro se propaga por relaciones de ficha y por relaciones de lista; usuarios
  y notificaciones mantienen sus consultas generales para no bloquear perfiles,
  permisos ni sesiones.
- `selector_pesv=1` permite a Administración y Operaciones ver el catálogo
  completo para clasificar fichas, aunque tengan el modo personal activo.

Al cambiar una clasificación, el backend emite `pesv:clasificacion-actualizada`;
los clientes con modo activo recargan la información. Al cambiar el modo desde
el perfil, esa sesión recarga la aplicación. También se sincroniza el cambio
entre pestañas del navegador.

## Migración

`prisma/migrations/20261130100000_clasificacion_pesv/` añade las marcas PESV y
el modo personal, y elimina `oculto` y el campo antiguo `aplica_pesv` de las
tablas de conductores y vehículos. La migración invierte la marca anterior:
conductores y vehículos que estaban visibles quedan inicialmente marcados para
auditoría, y los que estaban ocultos quedan por fuera. Con el modo apagado, el
comportamiento normal muestra todos los registros no eliminados.

El borrado lógico (`deleted_at`) y la papelera siguen siendo independientes de
la clasificación. La verificación pública de documentos emitidos tampoco usa
el modo personal de una sesión.
