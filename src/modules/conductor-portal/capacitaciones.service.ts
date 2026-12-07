import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import { prisma } from '../../config/prisma'
import { getIo } from '../../sockets'
import {
  OpcionDesconocidaError,
  registrarResultado,
  respuestaPreguntaSchema
} from '../evaluaciones/registrar-resultado'
import { barajar } from '../evaluaciones/evaluacion-publica'
import { sopaParaPublico, type ConfigSopa } from '../evaluaciones/sopa-letras'
import { AudienciaError, marcarDestinatarioCompletado, validarDestinatario, type TipoPersona } from '../audiencias/audiencias.service'

/**
 * Asistencias y evaluaciones de capacitación desde la app: la del conductor y la de los usuarios
 * administrativos. Quien responde ya está autenticado, así que no llena sus datos: se toman de
 * `conductores` o de `users` (ver `Persona`). Una asistencia o evaluación cuenta como respondida
 * si hay una fila con su documento (web pública) o con la huella de la app.
 */

export class CapacitacionesError extends Error {
  /** `YA_REGISTRADA`: la persona ya firmó o respondió (409 por duplicado, no por otro conflicto). */
  constructor(message: string, readonly status: number, readonly codigo?: 'YA_REGISTRADA') {
    super(message)
  }
}

export interface MetaPeticion {
  ip: string
  userAgent: string
}

const ZONA_HORARIA = 'America/Bogota'
const LIMITE_HISTORIAL = 30
/**
 * Días que una evaluación recién creada se ofrece a todos los conductores en la
 * app. Antes solo aparecían las ligadas a una formación PESV cuya asistencia ya
 * se firmó, y el resto solo se podía abrir escaneando su QR: una evaluación
 * hecha para responder desde el teléfono no le aparecía a nadie.
 */
const DIAS_EVALUACION_ABIERTA = 30
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Quien firma o responde desde la app, sea conductor o usuario administrativo. */
export interface Persona {
  tipo: TipoPersona
  id: string
  /** Va en `device_fingerprint`: identifica las filas hechas desde la app. */
  huella: string
  nombre_completo: string
  numero_documento: string | null
  /**
   * Si la cédula la puso la empresa (conductores: `numero_identificacion`) y no
   * la propia persona. Con `false` (usuarios del dashboard, que la declaran en
   * la app) las filas que coinciden SOLO por cédula cuentan para «ya firmó» y
   * para el historial, pero no se devuelve su imagen de firma ni sus
   * respuestas: eso solo sale de las filas con su huella. Ver `esPropia`.
   */
  documento_verificado: boolean
  cargo: string
  telefono: string
  correo: string
  /** Desde cuándo trabaja en la empresa: las asistencias anteriores no le tocan. `null` si no se sabe. */
  fecha_ingreso: Date | null
}

export async function personaConductor(conductorId: string): Promise<Persona> {
  const c = await prisma.conductores.findUnique({
    where: { id: conductorId },
    select: {
      id: true,
      nombre: true,
      apellido: true,
      numero_identificacion: true,
      cargo: true,
      telefono: true,
      email: true,
      fecha_ingreso: true
    }
  })
  if (!c) throw new CapacitacionesError('Conductor no encontrado', 404)
  return {
    tipo: 'CONDUCTOR',
    id: c.id,
    huella: `portal-conductor:${c.id}`,
    nombre_completo: `${c.nombre} ${c.apellido}`.trim(),
    numero_documento: c.numero_identificacion || null,
    documento_verificado: true,
    cargo: c.cargo || 'CONDUCTOR',
    telefono: c.telefono ?? '',
    correo: c.email ?? '',
    fecha_ingreso: c.fecha_ingreso ?? null
  }
}

export async function personaUsuario(usuarioId: string): Promise<Persona> {
  const u = await prisma.usuarios.findUnique({
    where: { id: usuarioId },
    select: { id: true, nombre: true, correo: true, telefono: true, cargo: true, area: true, numero_documento: true, fecha_ingreso: true, created_at: true }
  })
  if (!u) throw new CapacitacionesError('Usuario no encontrado', 404)
  return {
    tipo: 'ADMINISTRATIVO',
    id: u.id,
    huella: `app-usuario:${u.id}`,
    nombre_completo: u.nombre.trim(),
    numero_documento: u.numero_documento || null,
    /// La declaró el propio usuario en la app (`mis-capacitaciones.routes.ts`): no es verificada.
    documento_verificado: false,
    /// Sin cargo registrado, el área: la lista de asistencia no debe quedar con el cargo vacío.
    cargo: u.cargo || (u.area ?? []).filter(Boolean).map((a) => a.replace(/_/g, ' ').toUpperCase()).join(', '),
    telefono: u.telefono ?? '',
    correo: u.correo,
    /// Sin fecha de ingreso registrada, la de creación del usuario (la migración la rellena igual).
    fecha_ingreso: u.fecha_ingreso ?? u.created_at
  }
}

/// La app lo muestra como «Tus datos». Se llama `conductor` en la respuesta por compatibilidad
/// con la app del conductor, que lo leía así antes de que los usuarios también firmaran.
function datosPersona(p: Persona) {
  return {
    nombre_completo: p.nombre_completo,
    numero_documento: p.numero_documento ?? '',
    cargo: p.cargo,
    telefono: p.telefono
  }
}

// Filtro común a respuestas_asistencia y resultado: su documento o la huella de la app
function dePersona(p: Persona) {
  const condiciones: { numero_documento?: string; device_fingerprint?: string }[] = [
    { device_fingerprint: p.huella }
  ]
  if (p.numero_documento) condiciones.push({ numero_documento: p.numero_documento })
  return { OR: condiciones }
}

/**
 * Si una fila (firma o resultado) se puede mostrar en detalle a esta persona.
 *
 * La cédula de un usuario del dashboard la declara él mismo, así que casar por
 * cédula no prueba que la fila sea suya: quien declarara la de otro veía la
 * imagen de su firma y lo que respondió. Con cédula no verificada, el detalle
 * solo sale de las filas hechas desde su propia cuenta (su huella); las demás
 * siguen contando como firmadas/respondidas para que no se dupliquen.
 */
export function esPropia(persona: Pick<Persona, 'huella' | 'documento_verificado'>, huellaFila: string | null | undefined) {
  return persona.documento_verificado || huellaFila === persona.huella
}

/** Fecha del día (YYYY-MM-DD) en Colombia desplazada `dias`, como Date UTC para columnas `@db.Date`. */
function diaBogota(dias: number) {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA }).format(new Date())
  const d = new Date(`${hoy}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d
}

/** La fecha (columna `@db.Date`) como medianoche UTC, que es como Prisma compara esas columnas. */
function inicioDelDia(d: Date) {
  return new Date(`${d.toISOString().slice(0, 10)}T00:00:00.000Z`)
}

type Formulario = Prisma.formularios_asistenciaGetPayload<{}>

function resumenAsistencia(f: Formulario) {
  return {
    token: f.token,
    tematica: f.tematica,
    objetivo: f.objetivo,
    fecha: f.fecha.toISOString().slice(0, 10),
    hora_inicio: f.hora_inicio,
    hora_finalizacion: f.hora_finalizacion,
    tipo_evento: f.tipo_evento,
    tipo_evento_otro: f.tipo_evento_otro,
    lugar_sede: f.lugar_sede,
    nombre_instructor: f.nombre_instructor
  }
}

const puntajeMaximo = (preguntas: { puntaje: number }[]) =>
  preguntas.reduce((suma, p) => suma + p.puntaje, 0)

async function asegurarAcceso(persona: Persona, tipo: 'ASISTENCIA' | 'EVALUACION', id: string) {
  try {
    return await validarDestinatario(tipo, id, { tipo: persona.tipo, id: persona.id })
  } catch (error) {
    if (error instanceof AudienciaError) throw new CapacitacionesError(error.message, error.status)
    throw error
  }
}

export async function listarCapacitaciones(persona: Persona) {
  const filtro = dePersona(persona)

  const [pendientes, firmas, resultados] = await Promise.all([
    prisma.formularios_asistencia.findMany({
      where: {
        activo: true,
        deleted_at: null,
        OR: [
          { actividad_hseq: null },
          { actividad_hseq: { is: { seguimiento: false } } },
          { actividad_hseq: { is: { seguimiento: true, destinatarios: { some: { persona_tipo: persona.tipo, persona_id: persona.id, estado: 'PENDIENTE' } } } } }
        ],
        /// Todas las que se dictaron desde que entró (no solo las de hoy) y siguen abiertas: las
        /// cerradas ya no reciben firmas. Sin fecha de ingreso conocida, solo las de estos días.
        fecha: { gte: persona.fecha_ingreso ? inicioDelDia(persona.fecha_ingreso) : diaBogota(-1), lte: diaBogota(1) },
        respuestas: { none: filtro }
      },
      orderBy: [{ fecha: 'desc' }, { hora_inicio: 'desc' }]
    }),
    prisma.respuestas_asistencia.findMany({
      where: filtro,
      select: { formulario_id: true, created_at: true, formulario: true },
      orderBy: { created_at: 'desc' }
    }),
    prisma.resultado.findMany({
      where: { ...filtro, evaluacion: { deleted_at: null } },
      select: {
        evaluacionId: true,
        puntaje_total: true,
        created_at: true,
        evaluacion: { select: { titulo: true, preguntas: { select: { puntaje: true } } } }
      },
      orderBy: { created_at: 'desc' }
    })
  ])

  // Puede haber dos filas del mismo formulario (web y app): cuenta la más reciente
  const asistenciasFirmadas = []
  const formulariosVistos = new Set<string>()
  for (const r of firmas) {
    if (formulariosVistos.has(r.formulario_id)) continue
    formulariosVistos.add(r.formulario_id)
    if (r.formulario.deleted_at || asistenciasFirmadas.length >= LIMITE_HISTORIAL) continue
    asistenciasFirmadas.push({ ...resumenAsistencia(r.formulario), firmada_en: r.created_at.toISOString() })
  }

  const evaluacionesRespondidas = []
  const evaluacionesVistas = new Set<string>()
  for (const r of resultados) {
    if (evaluacionesVistas.has(r.evaluacionId)) continue
    evaluacionesVistas.add(r.evaluacionId)
    if (evaluacionesRespondidas.length >= LIMITE_HISTORIAL) continue
    evaluacionesRespondidas.push({
      id: r.evaluacionId,
      titulo: r.evaluacion.titulo,
      puntaje_total: r.puntaje_total,
      puntaje_maximo: puntajeMaximo(r.evaluacion.preguntas),
      respondida_en: r.created_at.toISOString()
    })
  }

  // Evaluaciones de las formaciones PESV cuya asistencia ya firmó
  const formaciones = formulariosVistos.size
    ? await prisma.pesv_training_plan.findMany({
        where: {
          deleted_at: null,
          asistencia_id: { in: [...formulariosVistos] },
          evaluacion_id: { not: null, notIn: [...evaluacionesVistas] },
          evaluacion: { deleted_at: null }
        },
        select: {
          tema: true,
          evaluacion: {
            select: {
              id: true,
              titulo: true,
              descripcion: true,
              requiere_firma: true,
              preguntas: { select: { puntaje: true } }
            }
          }
        },
        orderBy: { created_at: 'desc' }
      })
    : []

  const evaluacionesPendientes = []
  const pendientesVistas = new Set<string>()
  for (const f of formaciones) {
    const e = f.evaluacion
    if (!e || pendientesVistas.has(e.id)) continue
    const destino = await asegurarAcceso(persona, 'EVALUACION', e.id)
    if (destino && destino.destinatario.estado !== 'PENDIENTE') continue
    pendientesVistas.add(e.id)
    evaluacionesPendientes.push({
      id: e.id,
      titulo: e.titulo,
      descripcion: e.descripcion,
      preguntas: e.preguntas.length,
      puntaje_maximo: puntajeMaximo(e.preguntas),
      requiere_firma: e.requiere_firma,
      formacion: f.tema ?? null
    })
  }

  // Evaluaciones recientes que no ha respondido, aunque no estén en una formación
  const abiertas = await prisma.evaluacion.findMany({
    where: {
      deleted_at: null,
      created_at: { gte: diaBogota(-DIAS_EVALUACION_ABIERTA) },
      id: { notIn: [...evaluacionesVistas, ...pendientesVistas] },
      OR: [
        { actividad_hseq: null },
        { actividad_hseq: { is: { seguimiento: false } } },
        { actividad_hseq: { is: { seguimiento: true, destinatarios: { some: { persona_tipo: persona.tipo, persona_id: persona.id, estado: 'PENDIENTE' } } } } }
      ]
    },
    select: {
      id: true,
      titulo: true,
      descripcion: true,
      requiere_firma: true,
      preguntas: { select: { puntaje: true } }
    },
    orderBy: { created_at: 'desc' },
    take: LIMITE_HISTORIAL
  })
  for (const e of abiertas) {
    if (!e.preguntas.length) continue
    evaluacionesPendientes.push({
      id: e.id,
      titulo: e.titulo,
      descripcion: e.descripcion,
      preguntas: e.preguntas.length,
      puntaje_maximo: puntajeMaximo(e.preguntas),
      requiere_firma: e.requiere_firma,
      formacion: null
    })
  }

  return {
    asistencias_pendientes: pendientes.map(resumenAsistencia),
    evaluaciones_pendientes: evaluacionesPendientes,
    asistencias_firmadas: asistenciasFirmadas,
    evaluaciones_respondidas: evaluacionesRespondidas
  }
}

async function formularioPorToken(token: string) {
  const formulario = await prisma.formularios_asistencia.findUnique({ where: { token } })
  if (!formulario || formulario.deleted_at) {
    throw new CapacitacionesError('Asistencia no encontrada', 404)
  }
  return formulario
}

/** Con `conImagen` trae también la firma (data URI PNG, decenas de KB). */
async function firmaDePersona(formularioId: string, persona: Persona, conImagen = false) {
  return prisma.respuestas_asistencia.findFirst({
    where: { formulario_id: formularioId, ...dePersona(persona) },
    select: { created_at: true, device_fingerprint: true, firma: conImagen },
    orderBy: { created_at: 'desc' }
  })
}

/**
 * La firma que se le muestra: primero la suya (huella); si no hay, la que casa
 * por cédula, con imagen solo si la cédula es verificada (ver `esPropia`).
 */
async function firmaVisible(formularioId: string, persona: Persona) {
  if (persona.documento_verificado) return firmaDePersona(formularioId, persona, true)
  const propia = await prisma.respuestas_asistencia.findFirst({
    where: { formulario_id: formularioId, device_fingerprint: persona.huella },
    select: { created_at: true, device_fingerprint: true, firma: true },
    orderBy: { created_at: 'desc' }
  })
  if (propia) return propia
  const otra = await firmaDePersona(formularioId, persona)
  return otra ? { created_at: otra.created_at, device_fingerprint: otra.device_fingerprint, firma: null } : null
}

export async function obtenerAsistencia(token: string, persona: Persona) {
  const formulario = await formularioPorToken(token)
  await asegurarAcceso(persona, 'ASISTENCIA', formulario.id)
  const firma = await firmaVisible(formulario.id, persona)
  return {
    asistencia: { ...resumenAsistencia(formulario), activo: formulario.activo },
    firmada_en: firma ? firma.created_at.toISOString() : null,
    /// La firma que dejó, para que la vea en la asistencia firmada. `null` si la
    /// fila solo casa por una cédula no verificada.
    firma: firma && esPropia(persona, firma.device_fingerprint) ? (firma.firma ?? null) : null,
    conductor: datosPersona(persona)
  }
}

export async function firmarAsistencia(
  token: string,
  persona: Persona,
  body: unknown,
  meta: MetaPeticion
) {
  const formulario = await formularioPorToken(token)
  await asegurarAcceso(persona, 'ASISTENCIA', formulario.id)
  if (!formulario.activo) {
    throw new CapacitacionesError('Esta asistencia ya no está disponible', 403)
  }
  if (await firmaDePersona(formulario.id, persona)) {
    throw new CapacitacionesError('Ya firmaste esta asistencia', 409, 'YA_REGISTRADA')
  }

  const firma = (body as { firma?: unknown } | null)?.firma
  if (typeof firma !== 'string' || !firma.startsWith('data:image/')) {
    throw new CapacitacionesError('La firma es requerida', 400)
  }
  if (!persona.numero_documento) {
    throw new CapacitacionesError('Tu perfil no tiene número de identificación registrado', 422)
  }

  const datos = datosPersona(persona)
  let respuesta
  try {
    respuesta = await prisma.respuestas_asistencia.create({
      data: {
        formulario_id: formulario.id,
        nombre_completo: datos.nombre_completo.slice(0, 255),
        numero_documento: datos.numero_documento.slice(0, 50),
        cargo: datos.cargo.slice(0, 255),
        numero_telefono: datos.telefono.slice(0, 20),
        pertenece_comite: null,
        firma,
        ip_address: meta.ip.slice(0, 45),
        user_agent: meta.userAgent,
        device_fingerprint: persona.huella
      }
    })
  } catch (err: any) {
    // Dos envíos simultáneos: la llave única (formulario, huella) deja pasar solo uno
    if (err?.code === 'P2002') throw new CapacitacionesError('Ya firmaste esta asistencia', 409, 'YA_REGISTRADA')
    throw err
  }
  await marcarDestinatarioCompletado('ASISTENCIA', formulario.id, { tipo: persona.tipo, id: persona.id })

  // Mismo evento que la firma desde la web pública
  try {
    getIo().emit('asistencias:respuesta:created', {
      respuesta,
      formularioId: formulario.id,
      formularioToken: formulario.token,
      timestamp: new Date().toISOString()
    })
  } catch {
    // Sin socket no se pierde la firma
  }

  return { firmada_en: respuesta.created_at.toISOString() }
}

async function evaluacionVigente(id: string) {
  const evaluacion = UUID_RE.test(id)
    ? await prisma.evaluacion.findFirst({
        where: { id, deleted_at: null },
        include: { preguntas: { include: { opciones: true } } }
      })
    : null
  if (!evaluacion) throw new CapacitacionesError('Evaluación no encontrada', 404)
  // La web muestra las preguntas en el orden en que llegan de la base (sin ORDER BY). Las creadas
  // juntas comparten `created_at`, así que se ordena de forma estable y ante empate manda ese orden.
  evaluacion.preguntas.sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
  return evaluacion
}

const respuestaSelect = {
  preguntaId: true,
  valor_texto: true,
  valor_numero: true,
  opcionesIds: true,
  relacion: true,
  puntaje: true
} as const

async function resultadoDePersona(evaluacionId: string, persona: Persona) {
  return prisma.resultado.findFirst({
    where: { evaluacionId, ...dePersona(persona) },
    select: { puntaje_total: true, created_at: true, device_fingerprint: true, respuestas: { select: respuestaSelect } },
    orderBy: { created_at: 'desc' }
  })
}

/** Como `firmaVisible`: primero el resultado con su huella; si no, el que casa por cédula. */
async function resultadoVisible(evaluacionId: string, persona: Persona) {
  if (persona.documento_verificado) return resultadoDePersona(evaluacionId, persona)
  const propio = await prisma.resultado.findFirst({
    where: { evaluacionId, device_fingerprint: persona.huella },
    select: { puntaje_total: true, created_at: true, device_fingerprint: true, respuestas: { select: respuestaSelect } },
    orderBy: { created_at: 'desc' }
  })
  return propio ?? resultadoDePersona(evaluacionId, persona)
}

type RespuestaGuardada = {
  preguntaId: string
  valor_texto: string | null
  valor_numero: number | null
  opcionesIds: string[]
  relacion: unknown
  puntaje: number
}

/**
 * Lo que respondió en cada pregunta y si acertó. Solo SU respuesta:
 * nunca la correcta, para que un error no le entregue la clave.
 */
function detalleDeRespuestas(
  preguntas: { id: string; puntaje: number }[],
  respuestas: RespuestaGuardada[]
) {
  return preguntas.flatMap((pregunta) => {
    const r = respuestas.find((respuesta) => respuesta.preguntaId === pregunta.id)
    if (!r) return []
    return [{
      pregunta_id: pregunta.id,
      valor_texto: r.valor_texto,
      valor_numero: r.valor_numero,
      opciones_ids: r.opcionesIds,
      // RELACION: pares `{izq, der}`; SOPA_LETRAS: trazos `{palabra, desde, hasta}` validados.
      relacion: Array.isArray(r.relacion) ? (r.relacion as unknown[]) : [],
      puntaje: r.puntaje,
      estado: r.puntaje >= pregunta.puntaje ? 'correcta' : r.puntaje > 0 ? 'parcial' : 'incorrecta'
    }]
  })
}

export async function obtenerEvaluacion(id: string, persona: Persona) {
  const evaluacion = await evaluacionVigente(id)
  await asegurarAcceso(persona, 'EVALUACION', evaluacion.id)
  const maximo = puntajeMaximo(evaluacion.preguntas)
  const resultado = await resultadoVisible(evaluacion.id, persona)

  return {
    evaluacion: {
      id: evaluacion.id,
      titulo: evaluacion.titulo,
      descripcion: evaluacion.descripcion,
      requiere_firma: evaluacion.requiere_firma,
      puntaje_maximo: maximo,
      // Sin `esCorrecta` ni `respuestaCorrecta`; en RELACION la derecha va barajada (la pareja es por índice)
      preguntas: evaluacion.preguntas.map((p) => ({
        id: p.id,
        texto: p.texto,
        tipo: p.tipo,
        puntaje: p.puntaje,
        opciones: p.opciones.map((o) => ({ id: o.id, texto: o.texto })),
        relacion_izq: p.relacionIzq,
        relacion_der: p.tipo === 'RELACION' ? barajar(p.relacionDer) : p.relacionDer,
        // Sopa de letras: cuadrícula y lista, sin dónde está cada palabra
        configuracion:
          p.tipo === 'SOPA_LETRAS' && p.configuracion
            ? sopaParaPublico(p.configuracion as unknown as ConfigSopa)
            : null
      }))
    },
    resultado: resultado
      ? {
          puntaje_total: resultado.puntaje_total,
          puntaje_maximo: maximo,
          respondida_en: resultado.created_at.toISOString(),
          /// Vacío si el resultado solo casa por una cédula no verificada (`esPropia`).
          respuestas: esPropia(persona, resultado.device_fingerprint)
            ? detalleDeRespuestas(evaluacion.preguntas, resultado.respuestas)
            : []
        }
      : null,
    conductor: datosPersona(persona)
  }
}

const responderEvaluacionSchema = z.object({
  respuestas: z.array(respuestaPreguntaSchema),
  firma: z.string().optional()
})

export async function responderEvaluacion(
  id: string,
  persona: Persona,
  body: unknown,
  meta: MetaPeticion
) {
  const evaluacion = await evaluacionVigente(id)
  await asegurarAcceso(persona, 'EVALUACION', evaluacion.id)
  if (await resultadoDePersona(evaluacion.id, persona)) {
    throw new CapacitacionesError('Ya respondiste esta evaluación', 409, 'YA_REGISTRADA')
  }

  const parsed = responderEvaluacionSchema.safeParse(body)
  if (!parsed.success) throw new CapacitacionesError('Las respuestas no son válidas', 400)
  const firma = parsed.data.firma?.trim() ? parsed.data.firma : undefined
  if (evaluacion.requiere_firma && !firma) {
    throw new CapacitacionesError('Esta evaluación requiere tu firma', 400)
  }
  if (!persona.numero_documento) {
    throw new CapacitacionesError('Tu perfil no tiene número de identificación registrado', 422)
  }

  const datos = datosPersona(persona)
  let resultado
  try {
    resultado = await registrarResultado(evaluacion, parsed.data.respuestas, {
      ...datos,
      correo: persona.correo,
      firma,
      device_fingerprint: persona.huella,
      ip_address: meta.ip.slice(0, 45),
      user_agent: meta.userAgent
    })
  } catch (error) {
    // La evaluación se editó mientras la respondía: sus opciones ya no existen.
    if (error instanceof OpcionDesconocidaError) throw new CapacitacionesError(error.message, 409)
    throw error
  }
  await marcarDestinatarioCompletado('EVALUACION', evaluacion.id, { tipo: persona.tipo, id: persona.id })

  return {
    puntaje_total: resultado.puntaje_total,
    puntaje_maximo: puntajeMaximo(evaluacion.preguntas),
    respondida_en: resultado.created_at.toISOString(),
    respuestas: detalleDeRespuestas(evaluacion.preguntas, resultado.respuestas)
  }
}
