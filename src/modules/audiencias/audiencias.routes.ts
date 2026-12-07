import type { FastifyInstance, FastifyRequest } from 'fastify'
import { prisma } from '../../config/prisma'
import { authMiddleware } from '../../middlewares/auth.middleware'
import { requireAlgunPermiso, requirePermission } from '../../middlewares/permissions.middleware'
import { obtenerCatalogoAudiencias, seguimientoActividad, type TipoActividad } from './audiencias.service'

const PERMISOS: Array<[string, 'read']> = [['encuestas', 'read'], ['asistencias', 'read'], ['evaluaciones', 'read']]
const PERMISOS_CATALOGO: Array<[string, 'full']> = [['encuestas', 'full'], ['asistencias', 'full'], ['evaluaciones', 'full']]
const TIPOS = new Set<TipoActividad>(['ENCUESTA', 'ASISTENCIA', 'EVALUACION'])

function tipoValido(valor: string): valor is TipoActividad {
  return TIPOS.has(valor as TipoActividad)
}

function actorId(request: FastifyRequest) {
  const user = (request as any).user
  return String(user?.id ?? user?.sub ?? '')
}

function permisoPorTipo(nivel: 'read' | 'full') {
  return async (request: FastifyRequest, reply: any) => {
    const tipo = (request.params as { tipo?: string } | undefined)?.tipo
    if (!tipo || !tipoValido(tipo)) return reply.status(400).send({ success: false, message: 'Tipo de actividad inválido' })
    const modulo = tipo === 'ENCUESTA' ? 'encuestas' : tipo === 'ASISTENCIA' ? 'asistencias' : 'evaluaciones'
    return requirePermission(modulo, nivel)(request, reply)
  }
}

export async function audienciasRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authMiddleware)

  app.get('/audiencias/catalogo', { preHandler: requireAlgunPermiso(...PERMISOS_CATALOGO) }, async (request, reply) => {
    const query = request.query as { tipo?: string; q?: string; ids?: string }
    const tipo = query.tipo === 'ADMINISTRATIVO' || query.tipo === 'CONDUCTOR' ? query.tipo : undefined
    const ids = query.ids?.split(',').map((id) => id.trim()).filter(Boolean).slice(0, 500)
    const catalogo = await obtenerCatalogoAudiencias({ tipo, q: query.q, ids })
    return reply.send({ success: true, data: catalogo })
  })

  app.get<{ Params: { tipo: string; id: string } }>('/audiencias/:tipo/:id', {
    preHandler: permisoPorTipo('read')
  }, async (request, reply) => {
    const { tipo, id } = request.params
    if (!tipoValido(tipo)) return reply.status(400).send({ success: false, message: 'Tipo de actividad inválido' })
    const data = await seguimientoActividad(tipo, id)
    return reply.send({ success: true, data })
  })

  app.patch<{ Params: { tipo: string; id: string; destinatarioId: string } }>('/audiencias/:tipo/:id/destinatarios/:destinatarioId/justificar', {
    preHandler: permisoPorTipo('full')
  }, async (request, reply) => {
    const { tipo, id, destinatarioId } = request.params
    if (!tipoValido(tipo)) return reply.status(400).send({ success: false, message: 'Tipo de actividad inválido' })
    const actividad = await prisma.hseq_actividad.findFirst({
      where: tipo === 'ENCUESTA' ? { encuesta_id: id } : tipo === 'ASISTENCIA' ? { asistencia_id: id } : { evaluacion_id: id },
      select: { id: true }
    })
    if (!actividad) return reply.status(404).send({ success: false, message: 'Actividad sin seguimiento de destinatarios' })
    const cuerpo = request.body as { motivo?: unknown }
    const motivo = String(cuerpo?.motivo ?? '').trim()
    if (motivo.length < 3 || motivo.length > 1000) return reply.status(400).send({ success: false, message: 'Escribe un motivo de 3 a 1000 caracteres' })
    const actualizada = await prisma.hseq_actividad_destinatario.updateMany({
      where: { id: destinatarioId, actividad_id: actividad.id, estado: { in: ['PENDIENTE', 'VENCIDA', 'NO_ASISTIO'] } },
      data: { estado: 'JUSTIFICADA', justificado_at: new Date(), justificado_por: actorId(request), motivo_justificacion: motivo }
    })
    if (!actualizada.count) return reply.status(404).send({ success: false, message: 'Destinatario no encontrado' })
    return reply.send({ success: true })
  })
}
