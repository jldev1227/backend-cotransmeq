import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../config/prisma'

const administrativoSchema = z.object({
  incluido: z.boolean(),
  modo: z.enum(['TODOS', 'AREAS', 'ESPECIFICOS']).default('TODOS'),
  areas: z.array(z.string().trim().min(1).max(80)).default([]),
  ids: z.array(z.string().uuid()).default([])
}).superRefine((grupo, ctx) => {
  if (!grupo.incluido) return
  if (grupo.modo === 'AREAS' && !grupo.areas.length) ctx.addIssue({ code: 'custom', path: ['areas'], message: 'Selecciona al menos un área' })
  if (grupo.modo === 'ESPECIFICOS' && !grupo.ids.length) ctx.addIssue({ code: 'custom', path: ['ids'], message: 'Selecciona al menos una persona' })
})

const conductorSchema = z.object({
  incluido: z.boolean(),
  modo: z.enum(['TODOS', 'SEDES', 'ESPECIFICOS']).default('TODOS'),
  sedes: z.array(z.enum(['YOPAL', 'VILLANUEVA'])).default([]),
  ids: z.array(z.string().uuid()).default([])
}).superRefine((grupo, ctx) => {
  if (!grupo.incluido) return
  if (grupo.modo === 'SEDES' && !grupo.sedes.length) ctx.addIssue({ code: 'custom', path: ['sedes'], message: 'Selecciona al menos una sede' })
  if (grupo.modo === 'ESPECIFICOS' && !grupo.ids.length) ctx.addIssue({ code: 'custom', path: ['ids'], message: 'Selecciona al menos un conductor' })
})

const audienciaPersonalizadaSchema = z.object({
    modo: z.literal('PERSONALIZADO'),
    administrativos: administrativoSchema,
    conductores: conductorSchema
  })

export const audienciaSchema = z.union([
  z.object({ modo: z.literal('TODOS') }),
  audienciaPersonalizadaSchema
]).superRefine((audiencia, ctx) => {
  if (audiencia.modo === 'PERSONALIZADO' && !audiencia.administrativos.incluido && !audiencia.conductores.incluido) {
    ctx.addIssue({ code: 'custom', path: ['administrativos'], message: 'Incluye al menos un grupo' })
  }
})

export type AudienciaInput = z.infer<typeof audienciaSchema>
export type TipoPersona = 'ADMINISTRATIVO' | 'CONDUCTOR'
export type TipoActividad = 'ENCUESTA' | 'ASISTENCIA' | 'EVALUACION'
export type PersonaActividad = { tipo: TipoPersona; id: string }

export class AudienciaError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

const TODA_LA_EMPRESA: AudienciaInput = { modo: 'TODOS' }

export function normalizarAudiencia(valor: unknown): AudienciaInput {
  const resultado = audienciaSchema.safeParse(valor ?? TODA_LA_EMPRESA)
  return resultado.success ? resultado.data : TODA_LA_EMPRESA
}

async function resolverPersonas(audienciaCruda: unknown, db: typeof prisma | Prisma.TransactionClient) {
  const audiencia = audienciaSchema.parse(audienciaCruda ?? TODA_LA_EMPRESA)
  if (audiencia.modo === 'PERSONALIZADO') {
    audiencia.administrativos.ids = [...new Set(audiencia.administrativos.ids)]
    audiencia.conductores.ids = [...new Set(audiencia.conductores.ids)]
  }
  const usuarios: Array<{ id: string; nombre: string; correo: string; numero_documento: string | null; area: string[] }> = []
  const conductores: Array<{ id: string; nombre: string; apellido: string; numero_identificacion: string | null; sede_trabajo: string | null }> = []

  if (audiencia.modo === 'TODOS' || audiencia.administrativos.incluido) {
    const grupo = audiencia.modo === 'TODOS' ? null : audiencia.administrativos
    const where: Prisma.usuariosWhereInput = { activo: true }
    if (grupo?.modo === 'AREAS') where.area = { hasSome: grupo.areas }
    if (grupo?.modo === 'ESPECIFICOS') where.id = { in: grupo.ids }
    usuarios.push(...await db.usuarios.findMany({ where, select: { id: true, nombre: true, correo: true, numero_documento: true, area: true } }))
  }

  if (audiencia.modo === 'TODOS' || audiencia.conductores.incluido) {
    const grupo = audiencia.modo === 'TODOS' ? null : audiencia.conductores
    /// `TODOS` y los grupos amplios incluyen a quienes siguen habilitados en
    /// nómina; solo se excluyen inactivos y fichas retiradas.
    const where: Prisma.conductoresWhereInput = { estado: { not: 'inactivo' }, deleted_at: null }
    if (grupo?.modo === 'ESPECIFICOS') where.id = { in: grupo.ids }
    const filas = await db.conductores.findMany({ where, select: { id: true, nombre: true, apellido: true, numero_identificacion: true, sede_trabajo: true } })
    conductores.push(...filas
      .filter((x) => grupo?.modo !== 'SEDES' || grupo.sedes.includes(String(x.sede_trabajo ?? '').toUpperCase() as 'YOPAL' | 'VILLANUEVA'))
      .map((x) => ({ ...x, sede_trabajo: x.sede_trabajo ? String(x.sede_trabajo) : null })))
  }

  if (audiencia.modo === 'PERSONALIZADO') {
    const [usuariosActivos, conductoresActivos] = await Promise.all([
      audiencia.administrativos.incluido && audiencia.administrativos.modo === 'ESPECIFICOS'
        ? db.usuarios.findMany({ where: { id: { in: audiencia.administrativos.ids }, activo: true }, select: { id: true } })
        : Promise.resolve(null),
      audiencia.conductores.incluido && audiencia.conductores.modo === 'ESPECIFICOS'
        ? db.conductores.findMany({ where: { id: { in: audiencia.conductores.ids }, estado: { not: 'inactivo' }, deleted_at: null }, select: { id: true } })
        : Promise.resolve(null)
    ])
    if (usuariosActivos && usuariosActivos.length !== audiencia.administrativos.ids.length) {
      throw new AudienciaError('Una o más personas administrativas ya no están activas', 422)
    }
    if (conductoresActivos && conductoresActivos.length !== audiencia.conductores.ids.length) {
      throw new AudienciaError('Uno o más conductores ya no están activos', 422)
    }
  }

  return {
    audiencia,
    usuarios: [...new Map(usuarios.map((x) => [x.id, x])).values()],
    conductores: [...new Map(conductores.map((x) => [x.id, x])).values()]
  }
}

/**
 * Congela los destinatarios al publicar. El snapshot evita que los cambios de
 * área, sede o estado laboral reescriban a posteriori quién debía responder.
 */
export async function crearActividadConDestinatarios(
  tx: Prisma.TransactionClient,
  entrada: { tipo: TipoActividad; audiencia: unknown; encuestaId?: string; asistenciaId?: string; evaluacionId?: string }
) {
  const resueltos = await resolverPersonas(entrada.audiencia, tx)
  const existente = entrada.tipo === 'ASISTENCIA' && entrada.asistenciaId
    ? await tx.hseq_actividad.findUnique({ where: { asistencia_id: entrada.asistenciaId } })
    : null
  if (existente) await tx.hseq_actividad_destinatario.deleteMany({ where: { actividad_id: existente.id } })
  const actividad = existente
    ? await tx.hseq_actividad.update({ where: { id: existente.id }, data: { audiencia: resueltos.audiencia as unknown as Prisma.InputJsonValue } })
    : await tx.hseq_actividad.create({ data: {
      tipo: entrada.tipo,
      audiencia: resueltos.audiencia as unknown as Prisma.InputJsonValue,
      seguimiento: true,
      encuesta_id: entrada.encuestaId,
      asistencia_id: entrada.asistenciaId,
      evaluacion_id: entrada.evaluacionId
    } })
  const destinatarios = [
    ...resueltos.usuarios.map((persona) => ({
      actividad_id: actividad.id, persona_tipo: 'ADMINISTRATIVO', persona_id: persona.id,
      persona_nombre: persona.nombre, persona_correo: persona.correo, persona_documento: persona.numero_documento, persona_area: persona.area,
      estado: 'PENDIENTE', ...(entrada.tipo === 'ENCUESTA' ? { token_respuesta: randomBytes(32).toString('base64url') } : {})
    })),
    ...resueltos.conductores.map((persona) => ({
      actividad_id: actividad.id, persona_tipo: 'CONDUCTOR', persona_id: persona.id,
      persona_nombre: `${persona.nombre} ${persona.apellido}`.trim(),
      persona_correo: null, persona_documento: persona.numero_identificacion, persona_sede: persona.sede_trabajo,
      estado: 'PENDIENTE', ...(entrada.tipo === 'ENCUESTA' ? { token_respuesta: randomBytes(32).toString('base64url') } : {})
    }))
  ]
  if (!destinatarios.length) throw new AudienciaError('La audiencia no contiene personas activas', 422)
  await tx.hseq_actividad_destinatario.createMany({ data: destinatarios })

  return {
    actividad,
    total: destinatarios.length,
    usuarios: resueltos.usuarios.map((x) => x.id),
    conductores: resueltos.conductores.map((x) => x.id)
  }
}

export async function buscarActividad(tipo: TipoActividad, id: string, db: typeof prisma | Prisma.TransactionClient = prisma) {
  // Las rutas heredadas y algunos adaptadores de prueba pueden usar clientes
  // Prisma generados antes del módulo de audiencias. Se tratan como legado,
  // sin lista de destinatarios ni restricción de acceso.
  const modelo = (db as any).hseq_actividad
  if (!modelo || typeof modelo.findUnique !== 'function') return null
  if (tipo === 'ENCUESTA') return db.hseq_actividad.findUnique({ where: { encuesta_id: id } })
  if (tipo === 'ASISTENCIA') return db.hseq_actividad.findUnique({ where: { asistencia_id: id } })
  return db.hseq_actividad.findUnique({ where: { evaluacion_id: id } })
}

export async function validarDestinatario(
  tipo: TipoActividad,
  id: string,
  persona: PersonaActividad,
  opciones: { permitirCompletado?: boolean; permitirNoAsignado?: boolean } = {}
) {
  const actividad = await buscarActividad(tipo, id)
  if (!actividad?.seguimiento) return null
  const destinatario = await prisma.hseq_actividad_destinatario.findFirst({
    where: { actividad_id: actividad.id, persona_tipo: persona.tipo, persona_id: persona.id }
  })
  if (!destinatario) {
    if (opciones.permitirNoAsignado) return null
    throw new AudienciaError('Esta actividad no está asignada a tu cuenta', 403)
  }
  if (!opciones.permitirCompletado && destinatario.estado !== 'PENDIENTE') {
    throw new AudienciaError('Esta actividad ya aparece como diligenciada o cerrada para tu cuenta', 409)
  }
  return { actividad, destinatario }
}

export async function marcarDestinatarioCompletado(tipo: TipoActividad, id: string, persona: PersonaActividad) {
  const resultado = await validarDestinatario(tipo, id, persona, {
    permitirCompletado: tipo === 'ASISTENCIA',
    permitirNoAsignado: tipo === 'ASISTENCIA'
  })
  if (!resultado) return null
  const estado = tipo === 'ASISTENCIA' ? 'ASISTIO' : 'RESPONDIDA'
  return prisma.hseq_actividad_destinatario.update({
    where: { id: resultado.destinatario.id },
    data: { estado, respondido_at: new Date() }
  })
}

export async function obtenerCatalogoAudiencias(params: { tipo?: 'ADMINISTRATIVO' | 'CONDUCTOR'; q?: string; ids?: string[] }) {
  const q = params.q?.trim()
  const ids = params.ids ?? []
  const buscar = q ? { contains: q, mode: 'insensitive' as const } : undefined
  const [administrativos, conductores, areaFilas] = await Promise.all([
    params.tipo === 'CONDUCTOR' ? Promise.resolve([]) : prisma.usuarios.findMany({
      where: { activo: true, ...(ids.length ? { id: { in: ids } } : {}), ...(buscar ? { OR: [{ nombre: buscar }, { correo: buscar }] } : {}) },
      select: { id: true, nombre: true, correo: true, area: true }, orderBy: { nombre: 'asc' }, take: ids.length ? 500 : 100
    }),
    params.tipo === 'ADMINISTRATIVO' ? Promise.resolve([]) : prisma.conductores.findMany({
      where: { estado: { not: 'inactivo' }, deleted_at: null, ...(ids.length ? { id: { in: ids } } : {}), ...(buscar ? { OR: [{ nombre: buscar }, { apellido: buscar }, { numero_identificacion: buscar }] } : {}) },
      select: { id: true, nombre: true, apellido: true, numero_identificacion: true, sede_trabajo: true }, orderBy: [{ nombre: 'asc' }, { apellido: 'asc' }], take: ids.length ? 500 : 100
    }),
    prisma.usuarios.findMany({ where: { activo: true }, select: { area: true } })
  ])
  const areas = [...new Set(areaFilas.flatMap((x) => x.area).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'))
  return {
    administrativos: administrativos.map((x) => ({ id: x.id, nombre: x.nombre, correo: x.correo, areas: x.area })),
    conductores: conductores.map((x) => ({ id: x.id, nombre: `${x.nombre} ${x.apellido}`.trim(), documento: x.numero_identificacion, sede: x.sede_trabajo })),
    areas,
    sedes: ['YOPAL', 'VILLANUEVA']
  }
}

export async function seguimientoActividad(tipo: TipoActividad, id: string) {
  const actividad = await buscarActividad(tipo, id)
  if (!actividad?.seguimiento) return { seguimiento: false, audiencia: { modo: 'TODOS' }, total: 0, conteos: {}, destinatarios: [] }
  let limite: Date | null = null
  let asistencia = false
  let encuestaCerrada = false
  if (tipo === 'ASISTENCIA' && actividad.asistencia_id) {
    const evento = await prisma.formularios_asistencia.findUnique({ where: { id: actividad.asistencia_id }, select: { fecha: true, hora_finalizacion: true } })
    if (evento) {
      const fecha = evento.fecha.toISOString().slice(0, 10)
      limite = new Date(`${fecha}T${evento.hora_finalizacion || '23:59'}:00-05:00`)
      asistencia = true
    }
  } else if (tipo === 'ENCUESTA' && actividad.encuesta_id) {
    const evento = await prisma.encuesta.findUnique({ where: { id: actividad.encuesta_id }, select: { fecha_cierre: true, estado: true } })
    limite = evento?.fecha_cierre ?? null
    encuestaCerrada = evento?.estado === 'CERRADA'
  } else if (tipo === 'EVALUACION' && actividad.evaluacion_id) {
    const evento = await prisma.evaluacion.findUnique({ where: { id: actividad.evaluacion_id }, select: { created_at: true } })
    if (evento) limite = new Date(evento.created_at.getTime() + 30 * 24 * 60 * 60 * 1000)
  }
  const vencida = encuestaCerrada || (!!limite && limite <= new Date())
  const destinatarios = await prisma.hseq_actividad_destinatario.findMany({
    where: { actividad_id: actividad.id },
    orderBy: [{ estado: 'asc' }, { asignado_at: 'asc' }]
  })
  const filas = destinatarios.map((d) => ({
    id: d.id,
    tipo: d.persona_tipo,
    persona_id: d.persona_id,
    nombre: d.persona_nombre,
    correo: d.persona_correo,
    areas: d.persona_area ?? [],
    sede: d.persona_sede ?? null,
    estado: d.estado === 'PENDIENTE' && vencida ? (asistencia ? 'NO_ASISTIO' : 'VENCIDA') : d.estado,
    asignado_at: d.asignado_at,
    respondido_at: d.respondido_at,
    motivo_justificacion: d.motivo_justificacion,
    justificado_at: d.justificado_at
  }))
  const conteos = filas.reduce<Record<string, number>>((acc, fila) => { acc[fila.estado] = (acc[fila.estado] ?? 0) + 1; return acc }, {})
  return { seguimiento: true, audiencia: actividad.audiencia, total: filas.length, limite_at: limite?.toISOString() ?? null, conteos, destinatarios: filas }
}
