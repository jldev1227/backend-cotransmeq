import { createHmac, randomBytes } from 'crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../../config/prisma'
import { env } from '../../config/env'
import { getIo } from '../../sockets'
import { emitirActualizacionEncuesta, EVENTOS_ENCUESTAS } from './encuestas.events'
import { crearIntento, leerIntento } from './encuestas.intento'
import { notificarEventoMovil } from '../mis-capacitaciones/notificaciones-moviles.service'
import { buscarActividad, crearActividadConDestinatarios, type PersonaActividad } from '../audiencias/audiencias.service'
import {
  encuestaSchema, type EncuestaInput, type Pregunta, type RespuestaInput
} from './encuestas.schema'

export class EncuestaError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message)
  }
}

const activa = { deleted_at: null }

async function accesoPorToken(token: string) {
  const destinatario = await prisma.hseq_actividad_destinatario.findUnique({
    where: { token_respuesta: token },
    include: { actividad: { include: { encuesta: true } } }
  })
  if (destinatario?.actividad.tipo === 'ENCUESTA' && destinatario.actividad.encuesta) {
    if (destinatario.estado !== 'PENDIENTE') {
      throw new EncuestaError('ENCUESTA_RESPONDIDA', 'Esta encuesta ya fue respondida desde esta invitación', 409)
    }
    return { encuesta: destinatario.actividad.encuesta, destinatario, actividad: destinatario.actividad }
  }

  const encuesta = await prisma.encuesta.findFirst({ where: { token, ...activa } })
  if (!encuesta) throw new EncuestaError('ENCUESTA_NO_ENCONTRADA', 'Encuesta no encontrada', 404)
  const actividad = await buscarActividad('ENCUESTA', encuesta.id)
  if (actividad?.seguimiento && (actividad.audiencia as { modo?: string })?.modo !== 'TODOS') {
    throw new EncuestaError('INVITACION_PERSONAL', 'Esta encuesta requiere el enlace personal que recibiste en la app', 403)
  }
  return { encuesta, destinatario: null, actividad }
}

function documentoComparable(valor: string | null | undefined): string {
  return (valor ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function nombreComparable(valor: string | null | undefined): string {
  return (valor ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')
}

function preguntasDe(valor: unknown): Pregunta[] {
  return Array.isArray(valor) ? valor as Pregunta[] : []
}

function fechaCierre(valor: string | null | undefined): Date | null {
  return valor ? new Date(valor) : null
}

function asegurarAbierta(encuesta: any) {
  if (encuesta.estado !== 'PUBLICADA' || (encuesta.fecha_cierre && encuesta.fecha_cierre <= new Date())) {
    throw new EncuestaError('ENCUESTA_CERRADA', 'Esta encuesta ya no acepta respuestas', 409)
  }
}

function huella(encuestaId: string, tipo: string, valor: string): string {
  return createHmac('sha256', env.JWT_SECRET).update(`encuesta:${encuestaId}:${tipo}:${valor}`).digest('hex')
}

function notificarActualizacion(encuesta: { id: string; estado: string; updated_at: Date }): void {
  const evento = { encuestaId: encuesta.id, estado: encuesta.estado, actualizada_at: encuesta.updated_at.toISOString() }
  emitirActualizacionEncuesta(evento)
  try { getIo().emit(EVENTOS_ENCUESTAS.actualizada, evento) } catch { /* API sin socket en desarrollo */ }
}

function valorVacio(valor: unknown): boolean {
  if (valor == null || valor === '' || (Array.isArray(valor) && valor.length === 0)) return true
  if (typeof valor === 'object' && !Array.isArray(valor)) {
    const respuesta = valor as { opcion_ids?: unknown; otro_activo?: unknown; otro_texto?: unknown }
    return (!Array.isArray(respuesta.opcion_ids) || respuesta.opcion_ids.length === 0) &&
      !respuesta.otro_activo && !(typeof respuesta.otro_texto === 'string' && respuesta.otro_texto.trim())
  }
  return false
}

/** Validar en el servidor evita respuestas inventadas y opciones de otra encuesta. */
export function validarRespuestas(preguntas: Pregunta[], entrada: Record<string, unknown>): Record<string, string | number | boolean | string[] | { opcion_ids: string[]; otro_activo: boolean; otro_texto: string }> {
  const ids = new Set(preguntas.map(p => p.id))
  if (Object.keys(entrada).some(id => !ids.has(id))) {
    throw new EncuestaError('PREGUNTA_DESCONOCIDA', 'La encuesta cambió. Recarga el enlace e intenta otra vez')
  }
  const salida: Record<string, string | number | boolean | string[] | { opcion_ids: string[]; otro_activo: boolean; otro_texto: string }> = {}
  for (const p of preguntas) {
    const valor = entrada[p.id]
    if (valorVacio(valor)) {
      if (p.requerida) throw new EncuestaError('RESPUESTA_REQUERIDA', `Responde «${p.titulo}»`)
      continue
    }
    if (p.tipo === 'OPCION_UNICA') {
      if (p.permite_otro) {
        salida[p.id] = validarOpcionAbierta(p, valor, true)
        continue
      }
      if (typeof valor !== 'string' || !p.opciones.some(o => o.id === valor)) {
        throw new EncuestaError('OPCION_INVALIDA', `Opción inválida en «${p.titulo}»`)
      }
      salida[p.id] = valor
    } else if (p.tipo === 'OPCION_MULTIPLE') {
      if (p.permite_otro) {
        salida[p.id] = validarOpcionAbierta(p, valor, false)
        continue
      }
      const opciones = new Set(p.opciones.map(o => o.id))
      if (!Array.isArray(valor) || valor.length > opciones.size || new Set(valor).size !== valor.length ||
          valor.some(x => typeof x !== 'string' || !opciones.has(x))) {
        throw new EncuestaError('OPCION_INVALIDA', `Opciones inválidas en «${p.titulo}»`)
      }
      salida[p.id] = valor as string[]
    } else if (p.tipo === 'SI_NO') {
      if (typeof valor !== 'boolean') throw new EncuestaError('RESPUESTA_INVALIDA', `Responde sí o no en «${p.titulo}»`)
      salida[p.id] = valor
    } else if (p.tipo === 'ESCALA' || p.tipo === 'NPS') {
      const min = p.tipo === 'NPS' ? 0 : p.minimo ?? 1
      const max = p.tipo === 'NPS' ? 10 : p.maximo ?? 5
      if (typeof valor !== 'number' || !Number.isInteger(valor) || valor < min || valor > max) {
        throw new EncuestaError('RESPUESTA_INVALIDA', `Valor fuera de escala en «${p.titulo}»`)
      }
      salida[p.id] = valor
    } else if (p.tipo === 'NUMERO') {
      if (typeof valor !== 'number' || !Number.isFinite(valor) || Math.abs(valor) > 1_000_000_000) {
        throw new EncuestaError('RESPUESTA_INVALIDA', `Número inválido en «${p.titulo}»`)
      }
      salida[p.id] = valor
    } else if (p.tipo === 'FECHA') {
      const fecha = typeof valor === 'string' ? new Date(`${valor}T12:00:00Z`) : new Date(NaN)
      if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor) ||
          Number.isNaN(fecha.getTime()) || fecha.toISOString().slice(0, 10) !== valor) {
        throw new EncuestaError('RESPUESTA_INVALIDA', `Fecha inválida en «${p.titulo}»`)
      }
      salida[p.id] = valor
    } else {
      const max = p.tipo === 'TEXTO_LARGO' ? 4000 : 500
      if (typeof valor !== 'string' || valor.trim().length > max) {
        throw new EncuestaError('RESPUESTA_INVALIDA', `Texto inválido en «${p.titulo}»`)
      }
      const texto = valor.trim()
      if (!texto) {
        if (p.requerida) throw new EncuestaError('RESPUESTA_REQUERIDA', `Responde «${p.titulo}»`)
        continue
      }
      if (p.tipo === 'CORREO' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(texto)) {
        throw new EncuestaError('RESPUESTA_INVALIDA', `Correo inválido en «${p.titulo}»`)
      }
      salida[p.id] = texto
    }
  }
  return salida
}

function validarOpcionAbierta(p: Pregunta, valor: unknown, unica: boolean): { opcion_ids: string[]; otro_activo: boolean; otro_texto: string } {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) {
    throw new EncuestaError('OPCION_INVALIDA', `Respuesta inválida en «${p.titulo}»`)
  }
  const respuesta = valor as { opcion_ids?: unknown; otro_activo?: unknown; otro_texto?: unknown }
  const ids = respuesta.opcion_ids ?? []
  const activo = respuesta.otro_activo === true
  const texto = typeof respuesta.otro_texto === 'string' ? respuesta.otro_texto.trim() : ''
  const opcionesValidas = new Set(p.opciones.map(o => o.id))
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !opcionesValidas.has(id)) || new Set(ids).size !== ids.length) {
    throw new EncuestaError('OPCION_INVALIDA', `Opciones inválidas en «${p.titulo}»`)
  }
  if (unica && (ids.length > 1 || (ids.length > 0 && activo))) {
    throw new EncuestaError('OPCION_INVALIDA', `Elige una sola opción en «${p.titulo}»`)
  }
  if (typeof respuesta.otro_activo !== 'boolean' || (respuesta.otro_texto != null && typeof respuesta.otro_texto !== 'string') || texto.length > 500) {
    throw new EncuestaError('RESPUESTA_INVALIDA', `Texto inválido en «${p.titulo}»`)
  }
  if (activo && !texto) throw new EncuestaError('RESPUESTA_REQUERIDA', `Completa la respuesta abierta en «${p.titulo}»`)
  if (!activo && texto) throw new EncuestaError('RESPUESTA_INVALIDA', `Selecciona la opción abierta en «${p.titulo}»`)
  return { opcion_ids: ids as string[], otro_activo: activo, otro_texto: activo ? texto : '' }
}

async function obtener(id: string) {
  const encuesta = await prisma.encuesta.findFirst({
    where: { id, ...activa },
    include: { _count: { select: { respuestas: { where: { deleted_at: null } } } } }
  })
  if (!encuesta) throw new EncuestaError('ENCUESTA_NO_ENCONTRADA', 'Encuesta no encontrada', 404)
  return encuesta
}

export const EncuestasService = {
  async listar() {
    return prisma.encuesta.findMany({
      where: activa,
      orderBy: { created_at: 'desc' },
      include: { _count: { select: { respuestas: { where: { deleted_at: null } } } } }
    })
  },

  obtener,

  async crear(entrada: EncuestaInput, usuarioId: string | null) {
    const data = encuestaSchema.parse(entrada)
    return prisma.encuesta.create({
      data: {
        token: randomBytes(24).toString('base64url'),
        titulo: data.titulo,
        descripcion: data.descripcion || null,
        mensaje_final: data.mensaje_final || null,
        nombre_modo: data.nombre_modo,
        correo_modo: data.correo_modo,
        registrar_origen: data.registrar_origen,
        politica_origen: data.politica_origen,
        ...(data.audiencia !== undefined ? { audiencia: data.audiencia as unknown as Prisma.InputJsonValue } : {}),
        fecha_cierre: fechaCierre(data.fecha_cierre),
        preguntas: data.preguntas as unknown as Prisma.InputJsonValue,
        creado_por_id: usuarioId
      }
    })
  },

  async actualizar(id: string, entrada: EncuestaInput) {
    const encuesta = await obtener(id)
    if (!['BORRADOR', 'PUBLICADA', 'CERRADA'].includes(encuesta.estado)) throw new EncuestaError('ESTADO_INVALIDO', 'No se puede editar esta encuesta', 409)
    const data = encuestaSchema.parse(entrada)
    const actividad = await buscarActividad('ENCUESTA', id)
    const actualizada = await prisma.encuesta.update({
      where: { id },
      data: {
        titulo: data.titulo,
        descripcion: data.descripcion || null,
        mensaje_final: data.mensaje_final || null,
        nombre_modo: data.nombre_modo,
        correo_modo: data.correo_modo,
        registrar_origen: data.registrar_origen,
        politica_origen: data.politica_origen,
        audiencia: actividad?.seguimiento || data.audiencia === undefined
          ? undefined
          : data.audiencia as unknown as Prisma.InputJsonValue,
        fecha_cierre: fechaCierre(data.fecha_cierre),
        preguntas: data.preguntas as unknown as Prisma.InputJsonValue
      }
    })
    if (encuesta.estado !== 'BORRADOR') notificarActualizacion(actualizada)
    return actualizada
  },

  async publicar(id: string) {
    const encuesta = await obtener(id)
    if (encuesta.estado !== 'BORRADOR') throw new EncuestaError('ESTADO_INVALIDO', 'Solo se publican borradores', 409)
    if (preguntasDe(encuesta.preguntas).length === 0) {
      throw new EncuestaError('SIN_PREGUNTAS', 'Agrega al menos una pregunta antes de publicar')
    }
    if (encuesta.fecha_cierre && encuesta.fecha_cierre <= new Date()) {
      throw new EncuestaError('FECHA_CIERRE', 'La fecha de cierre debe ser futura')
    }
    const publicada = await prisma.$transaction(async (tx) => {
      const actualizada = await tx.encuesta.update({ where: { id }, data: { estado: 'PUBLICADA', publicado_at: new Date() } })
      if (encuesta.audiencia !== null && encuesta.audiencia !== undefined) {
        await crearActividadConDestinatarios(tx, { tipo: 'ENCUESTA', encuestaId: id, audiencia: encuesta.audiencia })
      }
      return actualizada
    })
    notificarActualizacion(publicada)
    void notificarEventoMovil({ clase: 'encuesta', id: publicada.id, token: publicada.token, titulo: publicada.titulo, descripcion: publicada.descripcion })
    return publicada
  },

  async disponibles(persona?: PersonaActividad) {
    const legado = await prisma.encuesta.findMany({
      where: {
        ...activa,
        estado: 'PUBLICADA',
        actividad_hseq: null,
        OR: [{ fecha_cierre: null }, { fecha_cierre: { gt: new Date() } }]
      },
      orderBy: [{ publicado_at: 'desc' }, { created_at: 'desc' }],
      select: { id: true, token: true, titulo: true, descripcion: true, fecha_cierre: true, publicado_at: true },
    })
    if (!persona) return legado

    const asignadas = await prisma.hseq_actividad_destinatario.findMany({
      where: {
        persona_tipo: persona.tipo,
        persona_id: persona.id,
        estado: 'PENDIENTE',
        actividad: {
          tipo: 'ENCUESTA',
          encuesta: { is: { ...activa, estado: 'PUBLICADA', OR: [{ fecha_cierre: null }, { fecha_cierre: { gt: new Date() } }] } }
        }
      },
      include: { actividad: { include: { encuesta: true } } },
      orderBy: { asignado_at: 'desc' }
    })
    const personalizadas = asignadas.flatMap((destinatario) => {
      const encuesta = destinatario.actividad.encuesta
      if (!encuesta || !destinatario.token_respuesta) return []
      return [{ id: encuesta.id, token: destinatario.token_respuesta, titulo: encuesta.titulo,
        descripcion: encuesta.descripcion, fecha_cierre: encuesta.fecha_cierre, publicado_at: encuesta.publicado_at }]
    })
    return [...personalizadas, ...legado]
  },

  async cerrar(id: string) {
    const encuesta = await obtener(id)
    if (encuesta.estado !== 'PUBLICADA') throw new EncuestaError('ESTADO_INVALIDO', 'La encuesta no está publicada', 409)
    const cerrada = await prisma.encuesta.update({ where: { id }, data: { estado: 'CERRADA' } })
    notificarActualizacion(cerrada)
    return cerrada
  },

  async abrir(id: string) {
    const encuesta = await obtener(id)
    if (encuesta.estado !== 'CERRADA') throw new EncuestaError('ESTADO_INVALIDO', 'Solo se pueden abrir encuestas cerradas', 409)
    if (encuesta.fecha_cierre && encuesta.fecha_cierre <= new Date()) {
      throw new EncuestaError('FECHA_CIERRE', 'Actualiza o elimina la fecha de cierre vencida antes de abrir la encuesta')
    }
    const abierta = await prisma.encuesta.update({ where: { id }, data: { estado: 'PUBLICADA' } })
    notificarActualizacion(abierta)
    void notificarEventoMovil({ clase: 'encuesta', id: abierta.id, token: abierta.token, titulo: abierta.titulo, descripcion: abierta.descripcion })
    return abierta
  },

  async duplicar(id: string, usuarioId: string | null) {
    const original = await obtener(id)
    return prisma.encuesta.create({
      data: {
        token: randomBytes(24).toString('base64url'),
        titulo: `${original.titulo} (copia)`.slice(0, 180),
        descripcion: original.descripcion,
        mensaje_final: original.mensaje_final,
        nombre_modo: original.nombre_modo,
        correo_modo: original.correo_modo,
        registrar_origen: original.registrar_origen,
        politica_origen: original.politica_origen,
        ...(original.audiencia !== null && original.audiencia !== undefined
          ? { audiencia: original.audiencia as Prisma.InputJsonValue }
          : {}),
        preguntas: original.preguntas as Prisma.InputJsonValue,
        creado_por_id: usuarioId
      }
    })
  },

  async archivar(id: string) {
    await obtener(id)
    const archivada = await prisma.encuesta.update({ where: { id }, data: { deleted_at: new Date(), estado: 'CERRADA' } })
    notificarActualizacion(archivada)
    return archivada
  },

  async publica(token: string) {
    const acceso = await accesoPorToken(token)
    const encuesta = acceso.encuesta
    return {
      id: encuesta.id,
      token,
      actualizada_at: encuesta.updated_at.toISOString(),
      titulo: encuesta.titulo,
      descripcion: encuesta.descripcion,
      mensaje_final: encuesta.mensaje_final,
      estado: encuesta.estado,
      abierta: (!acceso.destinatario || acceso.destinatario.estado === 'PENDIENTE') && encuesta.estado === 'PUBLICADA' && (!encuesta.fecha_cierre || encuesta.fecha_cierre > new Date()),
      nombre_modo: encuesta.nombre_modo,
      correo_modo: encuesta.correo_modo,
      audiencia_modo: (acceso.actividad?.audiencia as { modo?: string } | undefined)?.modo ?? null,
      registrar_origen: encuesta.registrar_origen,
      preguntas: preguntasDe(encuesta.preguntas)
    }
  },

  async intento(token: string, anterior?: string) {
    const acceso = await accesoPorToken(token)
    const encuesta = acceso.encuesta
    asegurarAbierta(encuesta)
    if (anterior) {
      const estado = leerIntento(encuesta.id, anterior)
      if (!estado) throw new EncuestaError('INTENTO_INVALIDO', 'Inicia nuevamente la encuesta', 409)
      return { intento: anterior, ...estado }
    }
    return { ...crearIntento(encuesta.id), vencido: false }
  },

  async responder(token: string, entrada: RespuestaInput, ip: string) {
    const acceso = await accesoPorToken(token)
    const encuesta = acceso.encuesta
    asegurarAbierta(encuesta)
    const intento = leerIntento(encuesta.id, entrada.intento)
    if (!intento) throw new EncuestaError('INTENTO_INVALIDO', 'Inicia nuevamente la encuesta', 409)
    /// El límite es una referencia de evaluación; se guarda el tiempo real y
    /// se aceptan respuestas completas aunque se haya superado.
    const tiempoRespuestaSegundos = Math.max(0, Math.floor((Date.now() - Date.parse(intento.iniciado_at)) / 1000))
    const nombre = entrada.nombre?.trim() || null
    const documento = documentoComparable(entrada.documento)
    const correo = entrada.correo?.trim().toLowerCase() || null
    if (encuesta.nombre_modo === 'OBLIGATORIO' && !nombre) throw new EncuestaError('NOMBRE_REQUERIDO', 'Escribe tu nombre')
    if (encuesta.correo_modo === 'OBLIGATORIO' && !correo) throw new EncuestaError('CORREO_REQUERIDO', 'Escribe tu correo')
    if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) throw new EncuestaError('CORREO_INVALIDO', 'Correo inválido')
    const respuestas = validarRespuestas(preguntasDe(encuesta.preguntas), entrada.respuestas)
    const ipHash = encuesta.registrar_origen ? huella(encuesta.id, 'ip', ip) : null
    const dispositivoHash = encuesta.registrar_origen && entrada.dispositivo
      ? huella(encuesta.id, 'dispositivo', entrada.dispositivo) : null

    const guardada = await prisma.$transaction(async tx => {
      /// El bloqueo serializa envíos simultáneos de la misma huella cuando la
      /// encuesta pide una respuesta por dispositivo. IP sola nunca bloquea:
      /// una oficina entera puede compartir conexión.
      if (encuesta.politica_origen === 'BLOQUEAR_HUELLA' && dispositivoHash) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${encuesta.id + dispositivoHash}))`
      }
      const comparar = encuesta.registrar_origen && encuesta.politica_origen !== 'PERMITIR'
      const [mismaIp, mismoDispositivo] = comparar
        ? await Promise.all([
            ipHash ? tx.encuesta_respuesta.findFirst({ where: { encuesta_id: encuesta.id, ip_hash: ipHash, deleted_at: null }, select: { id: true } }) : null,
            dispositivoHash ? tx.encuesta_respuesta.findFirst({ where: { encuesta_id: encuesta.id, dispositivo_hash: dispositivoHash, deleted_at: null }, select: { id: true } }) : null
          ])
        : [null, null]
      if (encuesta.politica_origen === 'BLOQUEAR_HUELLA' && mismoDispositivo) {
        throw new EncuestaError('HUELLA_REPETIDA', 'Este dispositivo ya respondió esta encuesta', 409)
      }
      if (acceso.destinatario) {
        const reclamo = await tx.hseq_actividad_destinatario.updateMany({
          where: { id: acceso.destinatario.id, estado: 'PENDIENTE' },
          data: { estado: 'RESPONDIDA', respondido_at: new Date() }
        })
        if (!reclamo.count) throw new EncuestaError('ENCUESTA_RESPONDIDA', 'Esta encuesta ya fue respondida desde esta invitación', 409)
      } else if (acceso.actividad?.seguimiento && (acceso.actividad.audiencia as { modo?: string })?.modo === 'TODOS' && (documento || nombre)) {
        const convocados = await tx.hseq_actividad_destinatario.findMany({
          where: { actividad_id: acceso.actividad.id },
          select: { id: true, estado: true, persona_documento: true, persona_nombre: true }
        })
        const coincidencias = documento
          ? convocados.filter((persona) => documentoComparable(persona.persona_documento) === documento)
          : convocados.filter((persona) => nombreComparable(persona.persona_nombre) === nombreComparable(nombre))
        if (coincidencias.length === 1 && coincidencias[0].estado === 'PENDIENTE') {
          await tx.hseq_actividad_destinatario.updateMany({
            where: { id: coincidencias[0].id, estado: 'PENDIENTE' },
            data: { estado: 'RESPONDIDA', respondido_at: new Date() }
          })
        }
      }
      return tx.encuesta_respuesta.create({
        data: {
          encuesta_id: encuesta.id,
          nombre: encuesta.nombre_modo === 'NO' ? null : nombre,
          correo: encuesta.correo_modo === 'NO' ? null : correo,
          respuestas: respuestas as Prisma.InputJsonValue,
          tiempo_respuesta_segundos: tiempoRespuestaSegundos,
          ip_hash: ipHash,
          dispositivo_hash: dispositivoHash,
          coincide_ip: !!mismaIp,
          coincide_dispositivo: !!mismoDispositivo
        }
      })
    })
    try { getIo().emit(EVENTOS_ENCUESTAS.respuesta, { encuestaId: encuesta.id, respuestaId: guardada.id, occurredAt: new Date().toISOString() }) } catch { /* API sin socket en desarrollo */ }
    return { id: guardada.id, mensaje: encuesta.mensaje_final || '¡Gracias por responder!' }
  },

  async resultados(id: string, pagina = 1) {
    const encuesta = await obtener(id)
    const preguntas = preguntasDe(encuesta.preguntas)
    const respuestas = await prisma.encuesta_respuesta.findMany({
      where: { encuesta_id: id, deleted_at: null },
      orderBy: { created_at: 'desc' },
      select: {
        id: true, nombre: true, correo: true, respuestas: true, coincide_ip: true,
        coincide_dispositivo: true, tiempo_respuesta_segundos: true, created_at: true
      }
    })
    const porDia = new Map<string, number>()
    let coincidenciasIp = 0
    let coincidenciasDispositivo = 0
    for (const r of respuestas) {
      const dia = r.created_at.toISOString().slice(0, 10)
      porDia.set(dia, (porDia.get(dia) || 0) + 1)
      if (r.coincide_ip) coincidenciasIp++
      if (r.coincide_dispositivo) coincidenciasDispositivo++
    }
    const analisis = preguntas.map(p => {
      const valores = respuestas.map(r => (r.respuestas as Record<string, unknown>)[p.id])
        .filter(v => !valorVacio(v))
      const opciones: Array<{ id: string; texto: string; total: number; porcentaje: number }> = []
      if (p.tipo === 'OPCION_UNICA' || p.tipo === 'OPCION_MULTIPLE') {
        for (const o of p.opciones) {
          const total = valores.filter(v => Array.isArray(v) ? v.includes(o.id) :
            v && typeof v === 'object' ? (v as any).opcion_ids?.includes(o.id) : v === o.id).length
          opciones.push({ id: o.id!, texto: o.texto!, total, porcentaje: valores.length ? Math.round(total / valores.length * 1000) / 10 : 0 })
        }
        if (p.permite_otro) {
          const total = valores.filter(v => !!v && typeof v === 'object' && (v as any).otro_activo && String((v as any).otro_texto || '').trim()).length
          opciones.push({ id: '__otro__', texto: p.otro_etiqueta || 'Otra (especificar)', total, porcentaje: valores.length ? Math.round(total / valores.length * 1000) / 10 : 0 })
        }
      } else if (p.tipo === 'SI_NO') {
        for (const [id, texto] of [['true', 'Sí'], ['false', 'No']]) {
          const total = valores.filter(v => String(v) === id).length
          opciones.push({ id, texto, total, porcentaje: valores.length ? Math.round(total / valores.length * 1000) / 10 : 0 })
        }
      } else if (p.tipo === 'ESCALA' || p.tipo === 'NPS') {
        const min = p.tipo === 'NPS' ? 0 : p.minimo ?? 1
        const max = p.tipo === 'NPS' ? 10 : p.maximo ?? 5
        for (let n = min; n <= max; n++) {
          const total = valores.filter(v => v === n).length
          opciones.push({ id: String(n), texto: String(n), total, porcentaje: valores.length ? Math.round(total / valores.length * 1000) / 10 : 0 })
        }
      }
      const numeros = valores.filter((v): v is number => typeof v === 'number')
      const promedio = numeros.length ? Math.round(numeros.reduce((a, b) => a + b, 0) / numeros.length * 100) / 100 : null
      const nps = p.tipo === 'NPS' && numeros.length
        ? Math.round((numeros.filter(n => n >= 9).length - numeros.filter(n => n <= 6).length) / numeros.length * 100)
        : null
      return {
        id: p.id, titulo: p.titulo, tipo: p.tipo, respondidas: valores.length,
        opciones, promedio, nps,
        textos: ['TEXTO_CORTO', 'TEXTO_LARGO', 'CORREO', 'FECHA', 'NUMERO'].includes(p.tipo)
          ? valores.slice(0, 12).map(String)
          : p.permite_otro ? valores.filter(v => !!v && typeof v === 'object' && (v as any).otro_activo).slice(0, 12).map(v => String((v as any).otro_texto)) : []
      }
    })
    const tamano = 50
    return {
      encuesta, total: respuestas.length, coincidencias_ip: coincidenciasIp,
      coincidencias_dispositivo: coincidenciasDispositivo,
      por_dia: [...porDia].sort(([a], [b]) => a.localeCompare(b)).map(([fecha, total]) => ({ fecha, total })),
      analisis,
      respuestas: respuestas.slice((pagina - 1) * tamano, pagina * tamano),
      pagina, paginas: Math.max(1, Math.ceil(respuestas.length / tamano))
    }
  },

  async todasLasRespuestas(id: string) {
    const encuesta = await obtener(id)
    const respuestas = await prisma.encuesta_respuesta.findMany({
      where: { encuesta_id: id, deleted_at: null }, orderBy: { created_at: 'desc' }
    })
    return { encuesta, respuestas, preguntas: preguntasDe(encuesta.preguntas) }
  }
}
