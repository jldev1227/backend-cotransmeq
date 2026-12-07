import { prisma } from '../../config/prisma'
import { logger } from '../../utils/logger'
import { emitNotificacion, emitirAvisoConductor } from '../../sockets'
import { NotificacionesService } from '../notificaciones/notificaciones.service'
import { enviarPushConductor } from '../conductor-portal/conductor-push.service'
import { enviarPushUsuarios } from '../usuario-push/usuario-push.service'

type EventoMovil = {
  clase: 'encuesta' | 'asistencia' | 'evaluacion'
  id: string
  token: string
  titulo: string
  descripcion?: string | null
}

type Destinatario = {
  persona_tipo: string
  persona_id: string
  token_respuesta: string | null
}

const datosActividad = (evento: EventoMovil, token: string) => {
  if (evento.clase === 'encuesta') return {
    tipo: 'ENCUESTA_DISPONIBLE',
    rutaConductor: `/encuesta/${token}`,
    rutaUsuario: `/gestion/encuesta/${token}`,
    referenciaTipo: 'MOVIL_ENCUESTA',
    canal: 'encuestas'
  }
  if (evento.clase === 'evaluacion') return {
    tipo: 'EVALUACION_POR_RESPONDER',
    rutaConductor: `/evaluaciones/${evento.id}`,
    rutaUsuario: '/gestion/capacitaciones',
    referenciaTipo: 'MOVIL_EVALUACION',
    canal: 'asistencias'
  }
  return {
    tipo: 'ASISTENCIA_POR_FIRMAR',
    rutaConductor: `/asistencia/${token}`,
    rutaUsuario: `/gestion/asistencia/${token}`,
    referenciaTipo: 'MOVIL_ASISTENCIA',
    canal: 'asistencias'
  }
}

/** Persiste primero el aviso en los inbox y dirige el push solo al padrón publicado. */
export async function notificarEventoMovil(evento: EventoMovil): Promise<void> {
  const referencia = evento.clase === 'encuesta' ? { encuesta_id: evento.id }
    : evento.clase === 'asistencia' ? { asistencia_id: evento.id }
      : { evaluacion_id: evento.id }
  const actividad = await prisma.hseq_actividad.findFirst({ where: referencia })
  const destinos: Destinatario[] = actividad?.seguimiento
    ? await prisma.hseq_actividad_destinatario.findMany({
        where: { actividad_id: actividad.id, estado: 'PENDIENTE' },
        select: { persona_tipo: true, persona_id: true, token_respuesta: true }
      })
    : [
        ...(await prisma.conductores.findMany({ where: { deleted_at: null, estado: 'activo' }, select: { id: true } }))
          .map((persona) => ({ persona_tipo: 'CONDUCTOR', persona_id: persona.id, token_respuesta: null })),
        ...(await prisma.usuarios.findMany({ where: { activo: true }, select: { id: true } }))
          .map((persona) => ({ persona_tipo: 'ADMINISTRATIVO', persona_id: persona.id, token_respuesta: null }))
      ]
  if (!destinos.length) return

  const cuerpo = evento.clase === 'asistencia' && evento.descripcion
    ? `${evento.titulo} · ${evento.descripcion}`
    : evento.titulo

  await Promise.all(destinos.map(async (destino) => {
    const token = destino.token_respuesta ?? evento.token
    const rutas = datosActividad(evento, token)
    const ruta = destino.persona_tipo === 'CONDUCTOR' ? rutas.rutaConductor : rutas.rutaUsuario
    const datos = { type: rutas.tipo, mobile_route: ruta, route: ruta }

    try {
      if (destino.persona_tipo === 'CONDUCTOR') {
        const aviso = await prisma.conductor_notification.create({
          data: {
            conductor_id: destino.persona_id,
            tipo: rutas.tipo,
            titulo: evento.clase === 'encuesta' ? 'Nueva encuesta disponible' : evento.clase === 'evaluacion' ? 'Tienes una evaluación pendiente' : 'Tienes una asistencia por firmar',
            cuerpo,
            datos,
            estado_push: 'PENDIENTE'
          }
        })
        emitirAvisoConductor(destino.persona_id, {
          id: aviso.id, tipo: rutas.tipo, titulo: aviso.titulo, cuerpo, datos,
          created_at: aviso.created_at.toISOString()
        })
        const dispositivo = await prisma.conductor_push_device.findFirst({ where: { conductor_id: destino.persona_id, activo: true }, select: { id: true } })
        if (dispositivo) await enviarPushConductor({
          conductorId: destino.persona_id, notificacionId: aviso.id, titulo: aviso.titulo,
          cuerpo, datos, canal: rutas.canal
        })
      } else {
        const aviso = await NotificacionesService.crear({
          usuario_id: destino.persona_id,
          tipo: 'GENERAL',
          titulo: evento.clase === 'encuesta' ? 'Nueva encuesta disponible' : evento.clase === 'evaluacion' ? 'Tienes una evaluación pendiente' : 'Tienes una asistencia por firmar',
          mensaje: cuerpo,
          referencia_id: evento.id,
          referencia_tipo: rutas.referenciaTipo
        })
        emitNotificacion(aviso)
        await enviarPushUsuarios({
          usuarioIds: [destino.persona_id], titulo: aviso.titulo, cuerpo, datos, canal: rutas.canal
        })
      }
    } catch (error) {
      /// Una falla en el dispositivo de una persona no cancela la notificación al resto.
      logger.warn({ err: error, clase: evento.clase, personaId: destino.persona_id }, 'No se pudo enviar un aviso HSEQ')
    }
  }))
}
