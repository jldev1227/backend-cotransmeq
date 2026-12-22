import { Server as HttpServer } from 'http'
import { Server as IOServer } from 'socket.io'
import { registerLiquidacionTerceroGateway } from './liquidacion-tercero.gateway'
import { registerChatGateway } from '../modules/liquidaciones-chat/liquidaciones-chat.gateway'
import { registerBorradorQueueGateway } from '../queue/borrador-queue.gateway'
import { borradorQueueService } from '../queue/borrador-queue.service'
import { registerBulkSaveLiquidacionTerceroGateway } from '../queue/bulk-save-liquidacion-tercero.gateway'
import { bulkSaveLiquidacionTerceroService } from '../queue/bulk-save-liquidacion-tercero.service'
import { envioLiquidacionesQueueService } from '../queue/envio-liquidaciones-queue.service'
import { borradorNominaQueueService } from '../queue/borrador-nomina-queue.service'
import { envioNominaQueueService } from '../queue/envio-nomina-queue.service'
import { envioPrimasQueueService } from '../queue/envio-primas-queue.service'
import { installSocketAuth, corsOrigins, resolveActor, getSocketUser } from './auth'
import { registerSheetGateway } from './sheet.gateway'
import { enviarWebPush } from '../modules/notificaciones/web-push.service'
import { registerFormulariosGateway } from '../modules/formularios-dinamicos/formularios-dinamicos.gateway'
import { registrarPresenciaMovil, retirarPresenciaMovil } from '../modules/sesiones/mobile-presence.service'
import { EVENTOS_PRESENCIA_MOVIL } from '../modules/sesiones/mobile-presence.events'
import { registerRecargosPlanillaGateway } from '../modules/recargos/recargos-planilla.gateway'
import { prisma } from '../config/prisma'
import { puedeRecibirNotificacion } from '../modules/notificaciones/permisos-notificaciones'

let io: IOServer | null = null

const onlineUserIds = new Set<string>()

export function getOnlineUserIds(): string[] {
  return Array.from(onlineUserIds)
}

export function initSockets(server: HttpServer) {
  console.log('═══════════════════════════════════════════════════════')
  console.log('🔌 [initSockets] INICIANDO SOCKET.IO SERVER')
  console.log('═══════════════════════════════════════════════════════')
  
  io = new IOServer(server, {
    cors: { origin: corsOrigins(), methods: ['GET', 'POST'] },

    /// Recuperación de estado tras un corte breve.
    ///
    /// Sin esto, una reconexión es una conexión NUEVA: id nuevo, sin rooms, y
    /// todo lo que se emitió mientras el cliente no estaba se perdió sin dejar
    /// rastro. El cliente volvía "conectado" y con la pantalla desfasada, que
    /// es peor que verse desconectado porque nadie sospecha nada.
    ///
    /// Con esto, si el cliente vuelve dentro de la ventana, socket.io le
    /// devuelve su id, sus rooms (`user-<id>`, las salas de hoja y de
    /// liquidación) y le REPITE los paquetes que se perdió.
    ///
    /// Ojo con el alcance: la sesión vive en memoria del proceso. Si el que se
    /// reinicia es el backend, no hay nada que recuperar y el cliente entra
    /// como nuevo — por eso el frontend avisa a sus stores en cada reconexión
    /// (`socketUtils.onReconnect`) en vez de fiarlo todo a esto.
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000,
      /// `false` a propósito; el defecto de socket.io es `true`.
      ///
      /// Saltarse los middlewares significa saltarse `installSocketAuth`: un
      /// socket recuperado conservaría durante dos minutos la identidad del
      /// token viejo aunque la sesión se hubiera cerrado en ese intervalo.
      /// Verificar el JWT otra vez cuesta microsegundos y cierra esa ventana.
      skipMiddlewares: false,
    },

    /// Detección de conexiones muertas, explícita porque es un equilibrio y no
    /// un detalle: el servidor da por perdido a un cliente que no contesta al
    /// ping en `pingTimeout`. Bajarlos hace que las caídas se noten antes, pero
    /// también provoca desconexiones falsas en móvil con cobertura pobre —y una
    /// desconexión falsa cuesta una reconexión entera—. Estos son los valores
    /// por defecto de socket.io; quedan escritos para que quien los toque sepa
    /// qué está cambiando.
    pingInterval: 25_000,
    pingTimeout: 20_000,

    /// Margen para completar el handshake. El cliente se rinde a los 10 s
    /// (`HANDSHAKE_TIMEOUT` en `lib/socket.ts`), así que el servidor no tiene
    /// por qué guardar conexiones a medio abrir los 45 s del defecto.
    connectTimeout: 20_000,
  })

  // Verificación de identidad en el handshake. Va ANTES de cualquier
  // `io.on('connection')` para que los handlers ya tengan `socket.data.user`.
  installSocketAuth(io)

  console.log('✅ [initSockets] Socket.IO server creado')

  io.on('connection', socket => {
    console.log(
      `🔗 [sockets] ✓ ${socket.recovered ? 'CONEXIÓN RECUPERADA' : 'NUEVA CONEXIÓN'}: ` +
        `socket.id=${socket.id}`,
    )
    /// Antes se volcaban los headers completos del handshake, y ahí viaja el
    /// `Authorization: Bearer <jwt>`: cualquiera con acceso a los logs se
    /// llevaba tokens de sesión válidos. Se registra solo el origen.
    console.log(`   Origen: ${socket.handshake.headers?.origin ?? '(sin origin)'}`)

    /// En una recuperación los rooms y `socket.data` vuelven solos, pero
    /// `onlineUserIds` no: es un Set de este módulo y el `disconnect` anterior
    /// ya sacó al usuario. Sin esto, quien se reconecta aparece desconectado
    /// para los demás hasta que su cliente vuelva a emitir `join-dashboard`.
    if (socket.recovered && socket.data.userId) {
      onlineUserIds.add(socket.data.userId)
      io!.emit('usuarios-online', Array.from(onlineUserIds))
      console.log(`♻️  [sockets] presencia restaurada para ${socket.data.userId}`)
    }


    socket.on('ping', () => socket.emit('pong'))

    /// El cliente solo declara la plataforma. La identidad sale del token ya
    /// validado en el handshake; un dashboard web no puede hacerse pasar por app.
    socket.on(EVENTOS_PRESENCIA_MOVIL.entrar, async (platform: unknown) => {
      if (platform !== 'ios' && platform !== 'android') return
      const mobilePlatform = platform as 'ios' | 'android'
      const user = getSocketUser(socket)
      const identidad = user?.tokenType === 'app_usuario'
        ? { kind: 'usuario' as const, id: user.id, platform: mobilePlatform }
        : typeof socket.data.portalConductorId === 'string'
          ? { kind: 'conductor' as const, id: socket.data.portalConductorId, platform: mobilePlatform }
          : null
      if (identidad?.kind === 'conductor') socket.join('conductor-portal-' + identidad.id)
      if (identidad && await registrarPresenciaMovil(socket.id, identidad)) io!.emit(EVENTOS_PRESENCIA_MOVIL.cambio)
    })
    socket.on(EVENTOS_PRESENCIA_MOVIL.salir, () => {
      if (typeof socket.data.portalConductorId === 'string') {
        socket.leave('conductor-portal-' + socket.data.portalConductorId)
      }
      if (retirarPresenciaMovil(socket.id)) io!.emit(EVENTOS_PRESENCIA_MOVIL.cambio)
    })

    // Presencia: un usuario autenticado anuncia su userId al conectarse al dashboard.
    //
    // El id NO se toma del payload. `user-${id}` es un room privado: por él
    // viajan `sesion-cerrada`, los progresos de las colas (`borrador:*`,
    // `envio-liq:*`, `envio-nomina:*`), `asistencias:export:*` y
    // `certificados:import-progress`. Aceptar el id que declarara el cliente
    // permitía entrar al room de cualquiera con solo conocer su uuid y leer
    // todo su tráfico. Manda la identidad del token; el payload solo sirve de
    // respaldo mientras `SOCKET_AUTH_MODE` no sea `enforce`, que es lo mismo
    // que hace `resolveActor` en el resto de handlers.
    socket.on('join-dashboard', (userIdPedido: string) => {
      const actor = resolveActor(socket, userIdPedido ? { id: userIdPedido } : null)
      const userId = actor?.id

      if (userId && userIdPedido && userId !== userIdPedido) {
        console.warn(
          `⚠️ [sockets] join-dashboard pidió el room de ${userIdPedido} pero el ` +
            `token es de ${userId}. Se usa el del token.`
        )
      }

      if (!userId) {
        console.warn('⚠️ [sockets] join-dashboard sin identidad; no se une a ningún room')
        return
      }

      socket.data.userId = userId
      socket.join(`user-${userId}`)
      onlineUserIds.add(userId)
      io!.emit('usuarios-online', Array.from(onlineUserIds))
      console.log(`✅ [sockets] Usuario ${userId} unido al room user-${userId}`)

      // El join puede fallar en silencio si el namespace no está bien montado.
      setTimeout(() => {
        if (!socket.rooms.has(`user-${userId}`)) {
          console.error(
            `❌ [sockets] socket ${socket.id} NO está en room user-${userId} ` +
              `tras join-dashboard. Rooms: [${Array.from(socket.rooms).join(', ')}]`
          )
        }
      }, 100)
    })

    socket.on('leave-dashboard', () => {
      if (socket.data.userId) {
        onlineUserIds.delete(socket.data.userId)
        io!.emit('usuarios-online', Array.from(onlineUserIds))
        socket.data.userId = undefined
      }
    })

    socket.on('disconnect', () => {
      if (retirarPresenciaMovil(socket.id)) io!.emit(EVENTOS_PRESENCIA_MOVIL.cambio)
      if (socket.data.userId) {
        onlineUserIds.delete(socket.data.userId)
        io!.emit('usuarios-online', Array.from(onlineUserIds))
        console.log(`Usuario ${socket.data.userId} salió del dashboard (socket ${socket.id})`)
      }
    })

    /**
     * Sala de una evaluación concreta.
     *
     * Exige identidad: por este room viajan las respuestas de los evaluados
     * (`nueva-respuesta`, con nombre completo incluido) y hasta ahora bastaba
     * conocer el uuid de la evaluación para recibirlas, sin estar siquiera
     * autenticado.
     *
     * NO se comprueba todavía si ESTE usuario puede ver ESA evaluación:
     * `config/permissions.ts` no define un módulo para evaluaciones, y
     * llamar a `checkAccess` con un módulo inexistente deniega a todo el
     * mundo. Decidir esa regla —¿solo quien la creó?, ¿su área?— es lo que
     * queda pendiente aquí.
     */
    socket.on('join-evaluacion', (evaluacionId: string) => {
      const user = getSocketUser(socket)
      if (!user) {
        console.warn('[sockets] join-evaluacion rechazado: sin identidad')
        return
      }
      if (!evaluacionId) return

      const room = `evaluacion-${evaluacionId}`;
      socket.join(room);
      console.log(`Socket ${socket.id} (${user.id}) se unió a la sala ${room}`);
    });
    
    // Permitir salir de la sala de una evaluación
    socket.on('leave-evaluacion', (evaluacionId: string) => {
      const room = `evaluacion-${evaluacionId}`;
      socket.leave(room);
      console.log(`Socket ${socket.id} salió de la sala ${room}`);
    });
  })
  registerLiquidacionTerceroGateway(io)
  registerSheetGateway(io)
  registerRecargosPlanillaGateway(io)
  registerFormulariosGateway(io)
  registerChatGateway(io)
  registerBorradorQueueGateway(io)
  registerBulkSaveLiquidacionTerceroGateway(io)

  // Wire up queue emitter.
  //
  // La cola de borradores emite a dos destinos distintos: el progreso al
  // usuario que lanzó el job, y las altas de hoja al room del libro, que es
  // donde están todos los que tienen ese periodo abierto.
  borradorQueueService.setEmitter((target, event, data) => {
    if (target.room) io.to(target.room).emit(event, data)
    if (target.userId) io.to(`user-${target.userId}`).emit(event, data)
  })
  bulkSaveLiquidacionTerceroService.setEmitter((userId, event, data) => {
    io.to(`user-${userId}`).emit(event, data)
  })
  // Cola de envíos por correo de liquidaciones de terceros: el progreso va
  // al usuario que lanzó; el estado ENVIADO/ERROR de cada cierre, al room
  // del libro del periodo, para que todos los canvas lo pinten en vivo.
  envioLiquidacionesQueueService.setEmitter((target, event, data) => {
    if (target.room) io.to(target.room).emit(event, data)
    if (target.userId) io.to(`user-${target.userId}`).emit(event, data)
  })
  // Cola de envíos de desprendibles de nómina. Mismo reparto: el progreso
  // del lote va a quien lo lanzó, y el ENVIADO/ERROR de cada desprendible al
  // room del libro del periodo, para que los canvas abiertos lo pinten sin
  // recargar.
  envioNominaQueueService.setEmitter((target, event, data) => {
    if (target.room) io.to(target.room).emit(event, data)
    if (target.userId) io.to(`user-${target.userId}`).emit(event, data)
  })
  envioPrimasQueueService.setEmitter((target, event, data) => {
    if (target.room) io.to(target.room).emit(event, data)
    if (target.userId) io.to(`user-${target.userId}`).emit(event, data)
  })

  // Cola de generación de borradores de nómina. Mismo reparto que las otras:
  // el progreso del lote va a quien lo lanzó, y el alta de cada borrador al
  // room del libro, para que los canvas abiertos la vean aparecer.
  borradorNominaQueueService.setEmitter((target, event, data) => {
    if (target.room) io.to(target.room).emit(event, data)
    if (target.userId) io.to(`user-${target.userId}`).emit(event, data)
  })

  return io
}

export function getIo() {
  if (!io) throw new Error('Socket.io not initialized')
  return io
}

/** Alias for getIo to maintain compatibility with legacy code */
export const getIO = getIo;

/** Entrega solo al conductor conectado en primer plano; el historial vive en la base. */
export function emitirAvisoConductor(
  conductorId: string,
  aviso: { id: string; tipo: string; titulo: string; cuerpo: string; datos: Record<string, unknown>; created_at: string }
) {
  io?.to('conductor-portal-' + conductorId).emit('conductor-portal:notificacion', {
    ...aviso,
    emitted_at: new Date().toISOString()
  })
}

/** Emit an event to a specific user's socket(s) */
export function emitToUser(userId: string, event: string, data: any) {
  if (io) {
    io.to(`user-${userId}`).emit(event, data)
  }
}

/** Invalida los consolidados de viáticos conectados sin difundir datos contables. */
export function emitirInvalidacionViaticos(recurso: string, accion: 'created' | 'updated' | 'deleted' | 'annulled') {
  io?.emit('viaticos:consolidado:invalidado', {
    recurso,
    accion,
    ts: new Date().toISOString(),
  })
}

/**
 * Metadatos que viajan con cada evento de dominio, bajo la clave `_evento`.
 *
 * POR QUÉ EXISTE: los clientes ya recibían la entidad, pero no QUIÉN la
 * tocó ni QUÉ cambió. El feed de eventos de `/dashboard/liquidaciones-servicios`
 * necesita ambas cosas para escribir "Juan pasó LS-045 de BORRADOR a
 * LIQUIDADA" sin pedir nada más al servidor, y para distinguir un alta de
 * una edición de un cambio de estado (que se pinta más discreto).
 *
 * Va como sobre aparte y NO mezclado con los campos de la entidad, para no
 * colisionar nunca con una columna real ni romper a los consumidores
 * antiguos, que siguen leyendo `data.id`, `data.estado`, etc.
 */
export interface EventoSocketMeta {
  /** Qué pasó. `estado` es un `updated` que además cambió de estado. */
  tipo: 'created' | 'updated' | 'deleted' | 'estado' | 'anulada'
  /** A qué tab del dashboard afecta, para invalidar solo esa caché. */
  scope: 'liquidaciones' | 'facturas' | 'terceros'
  /** Quién lo hizo. `null` cuando la acción no viene de un request de usuario. */
  actor: { id: string | null; nombre: string } | null
  /**
   * Cómo nombrar la entidad en el feed (consecutivo, nº de factura…).
   * Se manda resuelto para que el cliente no tenga que tener la entidad
   * cargada — el evento puede llegar de un tab que ni siquiera está abierto.
   */
  etiqueta: string
  estado_anterior?: string
  estado_nuevo?: string
  /** ISO. Lo pone el servidor: los relojes de los clientes no coinciden. */
  ts: string
}

/** Construye el sobre `_evento`. `ts` siempre lo pone el servidor. */
export function eventoMeta(
  meta: Omit<EventoSocketMeta, 'ts'>,
): EventoSocketMeta {
  return { ...meta, ts: new Date().toISOString() }
}

/**
 * Emite `data` con el sobre `_evento` adjunto.
 *
 * `data` se copia superficialmente: adjuntar `_evento` mutando el objeto de
 * Prisma que el handler todavía va a devolver por HTTP haría que el sobre
 * se colara en la respuesta REST.
 */
function emitConMeta(event: string, data: any, meta?: EventoSocketMeta) {
  if (!io) return
  if (!meta) {
    io.emit(event, data)
    return
  }
  const payload =
    data && typeof data === 'object' && !Array.isArray(data)
      ? { ...data, _evento: meta }
      : { data, _evento: meta }
  io.emit(event, payload)
}

/**
 * Un borrador se autoguardó.
 *
 * Evento APARTE de `liquidacion-servicio-created/updated` a propósito. Esos dos
 * los escuchan el listado y el canvas para pintar la fila y para avisar al
 * usuario; si el autoguardado los usara, cada tecleo repintaría la hoja de todo
 * el mundo y anunciaría una liquidación que todavía no existe para ellos.
 *
 * Hoy no lo escucha nadie, y así debe quedarse hasta que haya algo concreto que
 * quiera enterarse (por ejemplo, la propia pestaña del autor en otro
 * dispositivo). Que no rompa nada al añadirlo es justamente el punto.
 */
export function emitLiquidacionServicioBorrador(
  data: { id: string; consecutivo: string; estado: string; version: number },
  meta?: EventoSocketMeta,
) {
  emitConMeta('liquidacion-servicio-borrador', data, meta)
}

/** El payload global no debe filtrar los datos privados de Hoja 4 por sockets. */
function ocultarSeccion06EnEvento(valor: any): any {
  if (Array.isArray(valor)) return valor.map(ocultarSeccion06EnEvento);
  if (!valor || typeof valor !== 'object') return valor;
  const copia = { ...valor };
  if ('terceros_items' in copia) copia.terceros_items = [];
  if ('tercero_liquidado' in copia) delete copia.tercero_liquidado;
  if (copia.recargos_data && typeof copia.recargos_data === 'object' && !Array.isArray(copia.recargos_data)) {
    copia.recargos_data = { ...copia.recargos_data };
    delete copia.recargos_data.terceroRows;
  }
  if (Array.isArray(copia.items)) {
    copia.items = copia.items.map((item: any) => {
      const fila = { ...item, tercero_id: null };
      delete fila.tercero;
      return fila;
    });
  }
  return copia;
}

/** Emit a liquidacion-servicio event to all connected clients */
export function emitLiquidacionServicio(
  event: 'liquidacion-servicio-created' | 'liquidacion-servicio-updated' | 'liquidacion-servicio-deleted',
  data: any,
  meta?: EventoSocketMeta,
) {
  emitConMeta(event, ocultarSeccion06EnEvento(data), meta)
}

/**
 * Emite un evento de items de terceros.
 *
 * Este módulo no emitía NADA: guardar los terceros de una liquidación no
 * llegaba a los demás usuarios, así que el tab de Terceros solo se
 * actualizaba recargando a mano.
 */
export function emitLiquidacionTercero(
  event: 'liquidacion-tercero-updated',
  data: any,
  meta?: EventoSocketMeta,
) {
  emitConMeta(event, data, meta)
}

/**
 * Entrega una notificación a SU destinatario.
 *
 * Antes esto era un `io.emit` global y el filtrado por `usuario_id` se hacía
 * en el navegador: las notificaciones de todo el mundo llegaban al cliente de
 * todo el mundo —con su título y su mensaje— y solo se ocultaban al pintar.
 * Como los llamadores ya recorren la lista de destinatarios y emiten una por
 * cada uno, basta con dirigirla al room privado del usuario.
 *
 * El `io.emit` se conserva solo para el caso sin destinatario conocido, que no
 * debería darse; si aparece en los logs, es que un llamador no está poniendo
 * `usuario_id`.
 */
export function emitNotificacion(data: any) {
  void (async () => {
    const destinatario = data?.usuario_id
    if (!destinatario) {
      console.warn('[sockets] se descartó una notificación sin usuario_id')
      return
    }
    const usuario = await prisma.usuarios.findUnique({
      where: { id: destinatario },
      select: { id: true, area: true, permisos_rutas: true, activo: true },
    })
    if (!usuario?.activo || !puedeRecibirNotificacion(usuario, data)) return

    /// El mismo filtro protege la campana y Web Push, aunque la fila histórica
    /// se hubiera creado antes de un cambio de área o de permisos.
    void enviarWebPush(data)
    if (io) io.to(`user-${destinatario}`).emit('nueva-notificacion', data)
  })().catch((error) => console.error('[sockets] no se pudo autorizar la notificación', error))
}


/** Emit a facturacion-liquidacion event to all connected clients */
export function emitFacturacionLiquidacion(
  event: import('../modules/facturacion-liquidaciones/facturacion-liquidaciones.events').EventoFacturacionLiquidacion,
  data: any,
  meta?: EventoSocketMeta,
) {
  emitConMeta(event, data, meta)
}
