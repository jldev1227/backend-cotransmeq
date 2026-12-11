# Control de visitantes

`POST /api/public/control-visitantes` registra sin sesión el formulario del QR. Requiere autorización de tratamiento de datos; limita 20 envíos por IP por hora. `GET /api/control-visitantes?q=&pagina=&limite=` exige sesión y permiso de lectura del módulo: Administración o HSEQ. Devuelve los registros ordenados por fecha, con paginación. Los datos de salud y contacto de emergencia no aparecen en ninguna ruta pública. Cada despliegue usa su propia base y su QR debe apuntar a su dominio público `/public/control-visitantes`.
