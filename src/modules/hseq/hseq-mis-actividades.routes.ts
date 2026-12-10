import { notificarEntrega } from './hseq-gestion.routes'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import jwt from 'jsonwebtoken'
import { createHash, randomUUID } from 'crypto'
import { prisma } from '../../config/prisma'
import {
  computeS3ObjectSha256,
  getS3DownloadUrl,
  getS3UploadUrl,
  headS3Object,
  sha256HexToBase64,
  uploadToS3,
} from '../../config/aws'
import { env } from '../../config/env'
import { authMiddleware } from '../../middlewares/auth.middleware'
import { requirePermission } from '../../middlewares/permissions.middleware'
import { tokenPortalRegistrado } from '../conductor-portal/portal-token.service'

const db = prisma as any
const MAX_FILE_BYTES = 50 * 1024 * 1024
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const dateOnly = (value: string) => new Date(`${value}T00:00:00.000Z`)
const optionalText = (value: unknown, max = 10000) => value == null || String(value).trim() === '' ? null : String(value).trim().slice(0, max)

type Actor = { kind: 'ADMIN' | 'CONDUCTOR'; id: string; nombre: string }

class ActivityError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message)
    this.name = 'ActivityError'
  }
}

function fail(status: number, code: string, message: string): never {
  throw new ActivityError(status, code, message)
}

function actorAdmin(request: FastifyRequest): Actor {
  const user = (request as any).user
  return { kind: 'ADMIN', id: String(user?.id ?? ''), nombre: String(user?.nombre ?? user?.name ?? user?.correo ?? 'Personal administrativo') }
}

function actorPortal(request: FastifyRequest): Actor {
  return (request as any).hseqPortalActor
}

function nombreArchivo(value: unknown): string {
  const name = String(value ?? 'archivo').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f]/g, '').trim()
  return (name || 'archivo').slice(0, 255)
}

function fechaBogota(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '01'
  return `${part('year')}-${part('month')}-${part('day')}`
}

function anioBogota(): number {
  return Number(new Intl.DateTimeFormat('en', { timeZone: 'America/Bogota', year: 'numeric' }).format(new Date()))
}

const ESTADOS_PENDIENTES = new Set(['PENDIENTE', 'SOLICITADA', 'REQUIERE_AJUSTE', 'RECIBIDA'])

function diaISO(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10)
  const match = String(value ?? '').match(/^(\d{4}-\d{2}-\d{2})/)
  return match?.[1] ?? null
}

function fechasPeriodoFallback(period: any, frecuencia: string | null | undefined): [string | null, string | null] {
  const year = Number(period.vigencia)
  if (!Number.isInteger(year) || year < 1) return [null, null]
  const numero = Math.max(1, Number(period.periodo_numero) || 1)
  const iso = (date: Date) => date.toISOString().slice(0, 10)
  const inicioAnio = new Date(Date.UTC(year, 0, 1))
  const finAnio = new Date(Date.UTC(year, 11, 31))

  if (frecuencia === 'UNICA' || frecuencia === 'ANUAL') return [iso(inicioAnio), iso(finAnio)]
  if (frecuencia === 'DIARIA' || frecuencia === 'SEMANAL') {
    const paso = frecuencia === 'DIARIA' ? 1 : 7
    const desde = new Date(Date.UTC(year, 0, 1 + (numero - 1) * paso))
    const hasta = new Date(Math.min(finAnio.getTime(), desde.getTime() + (paso - 1) * 86400000))
    return [iso(desde), iso(hasta)]
  }

  const month = Number(period.mes)
  if (frecuencia === 'QUINCENAL') {
    const mes = Number.isInteger(month) && month >= 1 && month <= 12 ? month : Math.ceil(numero / 2)
    const segundaQuincena = numero % 2 === 0
    const ultimoDia = new Date(Date.UTC(year, mes, 0)).getUTCDate()
    return [iso(new Date(Date.UTC(year, mes - 1, segundaQuincena ? 16 : 1))), iso(new Date(Date.UTC(year, mes - 1, segundaQuincena ? ultimoDia : 15)))]
  }

  const span = frecuencia === 'BIMESTRAL' ? 2 : frecuencia === 'TRIMESTRAL' ? 3 : frecuencia === 'SEMESTRAL' ? 6 : 1
  const mesInicio = Number.isInteger(month) && month >= 1 && month <= 12 ? month : (numero - 1) * span + 1
  const mesFin = Math.min(12, mesInicio + span - 1)
  const ultimoDia = new Date(Date.UTC(year, mesFin, 0)).getUTCDate()
  return [iso(new Date(Date.UTC(year, mesInicio - 1, 1))), iso(new Date(Date.UTC(year, mesFin - 1, ultimoDia)))]
}

/** Evita mostrar periodos futuros y conserva los periodos vencidos que aún requieren entrega. */
function periodoVisible(period: any, frecuencia: string | null | undefined, hoy: string, fechaInicio?: string | null): boolean {
  const [inicioFallback, finFallback] = fechasPeriodoFallback(period, frecuencia)
  const desde = diaISO(period.periodo_desde) ?? inicioFallback
  const hasta = diaISO(period.periodo_hasta) ?? finFallback

  // Si una fila antigua no permite inferir sus fechas, no ocultamos su acceso.
  if (!desde) return true
  if (fechaInicio && hasta && hasta < fechaInicio) return false
  if (desde > hoy) return false
  return !(hasta && hasta < hoy) || ESTADOS_PENDIENTES.has(String(period.estado))
}

function actorWhere(actor: Actor) {
  return { destinatario: { destinatario_tipo: actor.kind, destinatario_id: actor.id } }
}

/** Busca el periodo bajo su propio destinatario para impedir IDs de otra persona. */
async function periodoPropio(id: string, actor: Actor) {
  const period = await db.hseq_asignacion_seguimiento.findFirst({
    where: { id, archivado_at: null, ...actorWhere(actor), destinatario: { ...actorWhere(actor).destinatario, retirado_at: null, asignacion: { deleted_at: null } } },
    include: {
      destinatario: {
        include: {
          sede: { select: { id: true, nombre: true } },
          asignacion: { include: { requisito: { select: { id: true, codigo: true, nombre: true } }, requisitos: { include: { requisito: { select: { id: true, codigo: true, nombre: true } }, items: true } } } },
        },
      },
      evidencia: { select: { id: true, estado: true } },
    },
  })
  if (!period) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró esta actividad asignada.')
  return period
}

async function evidenciaPropia(periodId: string, evidenceId: string, actor: Actor) {
  const period = await periodoPropio(periodId, actor)
  if (period.evidencia_id !== evidenceId) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró la evidencia de esta actividad.')
  const evidence = await db.hseq_evidencia.findFirst({ where: { id: evidenceId, deleted_at: null } })
  if (!evidence) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró la evidencia de esta actividad.')
  return { period, evidence }
}

function asegurarPeriodoAbierto(period: any) {
  if (['APROBADA', 'NO_APLICA'].includes(period.estado)) {
    fail(409, 'HSEQ_ENTREGA_CERRADA', 'Esta actividad ya tiene un veredicto y no permite modificar sus soportes.')
  }
  if (period.estado === 'RECIBIDA' && period.evidencia?.estado !== 'CARGADA') {
    fail(409, 'HSEQ_ENTREGA_CERRADA', 'Esta evidencia ya tiene un veredicto y no permite modificar sus soportes.')
  }
}

function incluirActividades(vigencia?: number) {
  return {
    where: {
      ...(vigencia ? { vigencia } : {}), archivado_at: null,
      destinatario: {
        retirado_at: null, asignacion: { deleted_at: null },
      },
    },
    include: {
      destinatario: {
        include: {
          sede: { select: { id: true, nombre: true } },
          asignacion: {
            include: { requisito: { select: { id: true, codigo: true, nombre: true } }, requisitos: { include: { requisito: { select: { id: true, codigo: true, nombre: true } }, items: true } } },
          },
        },
      },
      evidencia: {
        select: {
          id: true,
          actividad: true,
          estado: true,
          archivos: {
            where: { estado: 'VERIFICADO' },
            select: { id: true, nombre_archivo: true, mime_type: true, tamano_bytes: true, created_at: true },
            orderBy: { created_at: 'asc' },
          },
        },
      },
    },
    orderBy: [{ vigencia: 'desc' as const }, { periodo_numero: 'asc' as const }],
  }
}

async function listarActividades(actor: Actor, vigencia?: number) {
  const hoy = fechaBogota()
  const destinatarios = await db.hseq_asignacion_destinatario.findMany({
    where: {
      destinatario_tipo: actor.kind, retirado_at: null,
      destinatario_id: actor.id,
      asignacion: { deleted_at: null },
    },
    include: {
      asignacion: { include: { requisito: { select: { id: true, codigo: true, nombre: true } }, requisitos: { include: { requisito: { select: { id: true, codigo: true, nombre: true } }, items: true } } } },
      sede: { select: { id: true, nombre: true } },
      seguimientos: incluirActividades(vigencia),
    },
    orderBy: { created_at: 'desc' },
  })
  return destinatarios.flatMap((recipient: any) => recipient.seguimientos
    .filter((period: any) => periodoVisible(period, recipient.asignacion.frecuencia, hoy, diaISO(recipient.asignacion.fecha_inicio)))
    .map((period: any) => ({
    id: period.id,
    vigencia: period.vigencia,
    mes: period.mes,
    periodo_numero: period.periodo_numero,
    periodo_nombre: period.periodo_nombre,
    periodo_desde: period.periodo_desde,
    periodo_hasta: period.periodo_hasta,
    estado: period.estado,
    fecha_entrega: period.fecha_entrega,
    observacion: period.observacion,
    evidencia: period.evidencia,
    destinatario: {
      id: recipient.id,
      nombre: recipient.destinatario_nombre ?? 'Personal asignado',
      sede_id: recipient.sede_id,
      sede_nombre: recipient.sede?.nombre ?? null,
    },
    asignacion: {
      id: recipient.asignacion.id,
      codigo: recipient.asignacion.codigo_formato ?? recipient.asignacion.id.slice(0, 8).toUpperCase(),
      actividad: recipient.asignacion.actividad,
      documento: recipient.asignacion.documento,
      formato: recipient.asignacion.codigo_formato,
      fecha_inicio: recipient.asignacion.fecha_inicio,
      fecha_limite: recipient.asignacion.fecha_limite,
      instrucciones: recipient.asignacion.instrucciones,
      requisito: recipient.asignacion.requisito,
      requisitos: (recipient.asignacion.requisitos ?? []).map((link: any) => link.requisito),
      frecuencia: recipient.asignacion.frecuencia,
    },
    })))
}

async function iniciarEntrega(periodId: string, actor: Actor, observacion?: unknown) {
  const period = await periodoPropio(periodId, actor)
  if (period.estado === 'RECIBIDA' && period.evidencia_id && period.evidencia?.estado === 'CARGADA') {
    return { evidencia_id: period.evidencia_id, reanudada: true }
  }
  if (['RECIBIDA', 'APROBADA', 'NO_APLICA'].includes(period.estado)) {
    fail(409, 'HSEQ_ENTREGA_CERRADA', 'Esta actividad ya tiene un veredicto y no permite modificar sus soportes.')
  }

  /// Una actividad que requiere ajustes recibe una ficha nueva; el soporte anterior
  /// permanece en el historial y no se borra al reemplazar la entrega.
  if (period.evidencia_id && period.estado !== 'REQUIERE_AJUSTE') {
    return { evidencia_id: period.evidencia_id, reanudada: true }
  }

  const recipient = period.destinatario
  const assignment = recipient.asignacion
  const evidence = await db.$transaction(async (tx: any) => {
    const created = await tx.hseq_evidencia.create({ data: {
      vigencia: period.vigencia,
      actividad: `${assignment.actividad} · ${assignment.documento}`.slice(0, 500),
      fecha_ejecucion: dateOnly(fechaBogota()),
      tipo_evidencia: 'Entrega de actividad HSEQ/PESV',
      responsable: recipient.destinatario_nombre ?? 'Personal asignado',
      codigo_formato: assignment.codigo_formato,
      descripcion: optionalText(observacion),
      estado: 'CARGADA',
      creado_por_id: actor.id,
    } })
    const requisitoIds = [...new Set([...(assignment.requisitos ?? []).map((link: any) => link.requisito_id), assignment.requisito_id].filter(Boolean))]
    for (const requisito_id of requisitoIds) {
      const selectedItems = assignment.requisitos?.find((link: any) => link.requisito_id === requisito_id)?.items ?? []
      for (const item of (selectedItems.length ? selectedItems : [null])) await tx.hseq_evidencia_requisito.create({ data: {
        evidencia_id: created.id,
        requisito_id,
        requisito_item_id: item?.requisito_item_id ?? null,
        veredicto: 'POR_REVISAR',
      } })
    }
    if (recipient.sede_id) {
      await tx.hseq_evidencia_sede.create({ data: { evidencia_id: created.id, sede_id: recipient.sede_id } })
    }
    await tx.hseq_asignacion_seguimiento.update({ where: { id: period.id }, data: { evidencia_id: created.id, ...(period.estado === 'REQUIERE_AJUSTE' ? { estado: 'SOLICITADA' } : {}) } })
    await tx.hseq_auditoria.create({ data: {
      entidad: 'ASIGNACION_SEGUIMIENTO', entidad_id: period.id, accion: 'INICIAR_ENTREGA', actor_id: actor.id,
      antes: { estado: period.estado, evidencia_id: period.evidencia_id }, despues: { evidencia_id: created.id },
    } })
    return created
  })
  return { evidencia_id: evidence.id, reanudada: false }
}

async function crearTicket(actor: Actor, periodId: string, evidenceId: string, body: any) {
  const { period } = await evidenciaPropia(periodId, evidenceId, actor)
  asegurarPeriodoAbierto(period)
  const name = nombreArchivo(body?.nombre_archivo)
  const mime = optionalText(body?.mime_type, 255) || 'application/octet-stream'
  const size = Number(body?.tamano_bytes)
  const checksum = String(body?.checksum_sha256 ?? '').toLowerCase()
  if (!Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES) fail(400, 'HSEQ_DATOS_INVALIDOS', 'El archivo debe pesar entre 1 byte y 50 MB.')
  if (!/^[0-9a-f]{64}$/.test(checksum)) fail(400, 'HSEQ_DATOS_INVALIDOS', 'El SHA-256 del archivo no tiene un formato válido.')
  const key = `hseq/evidencias/${evidenceId}/${randomUUID()}-${name}`
  const checksumBase64 = sha256HexToBase64(checksum)
  const url = await getS3UploadUrl(key, mime, size, checksumBase64)
  const file = await db.hseq_evidencia_archivo.create({ data: {
    evidencia_id: evidenceId, s3_key: key, nombre_archivo: name, mime_type: mime,
    tamano_bytes: size, checksum_sha256: checksum, ubicacion: optionalText(body?.ubicacion), estado: 'PENDIENTE',
  } })
  return { archivo_id: file.id, url, headers: { 'Content-Type': mime, 'x-amz-checksum-sha256': checksumBase64 } }
}

/** Respaldo de la subida firmada para redes que bloquean el dominio del bucket. */
async function cargarArchivoPorApi(actor: Actor, periodId: string, evidenceId: string, fileId: string, request: FastifyRequest) {
  const { period } = await evidenciaPropia(periodId, evidenceId, actor)
  asegurarPeriodoAbierto(period)
  const file = await db.hseq_evidencia_archivo.findFirst({ where: { id: fileId, evidencia_id: evidenceId } })
  if (!file) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró el archivo de esta entrega.')
  if (file.estado === 'VERIFICADO') return { archivo_id: file.id, cargado: true, ya_cargado: true }

  try {
    const parte = await (request as any).file({ limits: { files: 1, fileSize: MAX_FILE_BYTES } })
    if (!parte) fail(400, 'HSEQ_DATOS_INVALIDOS', 'Adjunta un archivo para continuar.')
    const buffer: Buffer = await parte.toBuffer()
    if (parte.file?.truncated || buffer.length !== file.tamano_bytes) {
      fail(422, 'HSEQ_INTEGRIDAD_ARCHIVO', 'El tamaño del archivo recibido no coincide con el declarado.')
    }
    const checksum = createHash('sha256').update(buffer).digest('hex')
    if (checksum !== file.checksum_sha256) fail(422, 'HSEQ_INTEGRIDAD_ARCHIVO', 'El archivo no coincide con su huella de integridad.')
    await uploadToS3(file.s3_key, buffer, file.mime_type)
    return { archivo_id: file.id, cargado: true, ya_cargado: false }
  } catch (error: any) {
    if (error instanceof ActivityError) throw error
    if (error?.code === 'FST_REQ_FILE_TOO_LARGE') fail(413, 'HSEQ_ARCHIVO_DEMASIADO_GRANDE', 'El archivo supera el límite de 50 MB.')
    throw error
  }
}

async function confirmarArchivo(actor: Actor, periodId: string, evidenceId: string, fileId: string) {
  const { period } = await evidenciaPropia(periodId, evidenceId, actor)
  asegurarPeriodoAbierto(period)
  const file = await db.hseq_evidencia_archivo.findFirst({ where: { id: fileId, evidencia_id: evidenceId } })
  if (!file) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró el archivo de esta entrega.')
  if (file.estado === 'VERIFICADO') return file
  const metadata = await headS3Object(file.s3_key)
  if (!metadata || metadata.contentLength !== file.tamano_bytes) {
    await db.hseq_evidencia_archivo.update({ where: { id: file.id }, data: { estado: 'FALLIDO' } })
    fail(422, 'HSEQ_INTEGRIDAD_ARCHIVO', 'El archivo no está completo en el almacenamiento privado.')
  }
  const checksum = metadata.checksumSha256
    ? Buffer.from(metadata.checksumSha256, 'base64').toString('hex')
    : (await computeS3ObjectSha256(file.s3_key, file.tamano_bytes))?.sha256Hex
  if (checksum !== file.checksum_sha256) {
    await db.hseq_evidencia_archivo.update({ where: { id: file.id }, data: { estado: 'FALLIDO' } })
    fail(422, 'HSEQ_INTEGRIDAD_ARCHIVO', 'El archivo no superó la verificación de integridad.')
  }
  const verified = await db.hseq_evidencia_archivo.update({ where: { id: file.id }, data: { estado: 'VERIFICADO', verificado_at: new Date() } })
  await db.hseq_auditoria.create({ data: {
    entidad: 'ARCHIVO', entidad_id: file.id, accion: 'VERIFICAR_ENTREGA', actor_id: actor.id,
    despues: { nombre_archivo: file.nombre_archivo, tamano_bytes: file.tamano_bytes },
  } })
  return verified
}

async function finalizarEntrega(periodId: string, evidenceId: string, actor: Actor, body: any) {
  const { period } = await evidenciaPropia(periodId, evidenceId, actor)
  /// El teléfono puede perder la respuesta después de guardar. Repetir el envío
  /// de la misma evidencia debe confirmar el resultado y no parecer un fallo.
  if (period.estado === 'RECIBIDA' && period.evidencia_id === evidenceId) {
    if (body?.actualizar === true) {
      asegurarPeriodoAbierto(period)
      const count = await db.hseq_evidencia_archivo.count({ where: { evidencia_id: evidenceId, estado: 'VERIFICADO' } })
      if (!count) fail(422, 'HSEQ_INTEGRIDAD_ARCHIVO', 'La entrega debe conservar al menos un archivo verificado.')
      const today = fechaBogota()
      const updated = await db.$transaction(async (tx: any) => {
        const next = await tx.hseq_asignacion_seguimiento.update({ where: { id: periodId }, data: {
          fecha_entrega: dateOnly(today), observacion: body?.observacion === undefined ? period.observacion : optionalText(body.observacion),
        } })
        await tx.hseq_evidencia.update({ where: { id: evidenceId }, data: { descripcion: optionalText(body?.observacion) ?? undefined } })
        await tx.hseq_auditoria.create({ data: {
          entidad: 'ASIGNACION_SEGUIMIENTO', entidad_id: periodId, accion: 'ACTUALIZAR_ENTREGA', actor_id: actor.id,
          antes: { estado: period.estado, fecha_entrega: period.fecha_entrega }, despues: { estado: 'RECIBIDA', fecha_entrega: today, evidencia_id: evidenceId, archivos: count },
        } })
        return next
      })
      await notificarEntrega(updated)
      return { ...updated, archivos_verificados: count, actualizada: true }
    }
    const count = await db.hseq_evidencia_archivo.count({ where: { evidencia_id: evidenceId, estado: 'VERIFICADO' } })
    await notificarEntrega(period)
    return { ...period, archivos_verificados: count }
  }
  asegurarPeriodoAbierto(period)
  const count = await db.hseq_evidencia_archivo.count({ where: { evidencia_id: evidenceId, estado: 'VERIFICADO' } })
  if (!count) fail(422, 'HSEQ_INTEGRIDAD_ARCHIVO', 'Adjunta al menos un archivo verificado antes de enviar la actividad.')
  const today = fechaBogota()
  const updated = await db.$transaction(async (tx: any) => {
    const next = await tx.hseq_asignacion_seguimiento.update({ where: { id: periodId }, data: {
      estado: 'RECIBIDA', fecha_entrega: dateOnly(today), observacion: body?.observacion === undefined ? period.observacion : optionalText(body.observacion),
    } })
    await tx.hseq_evidencia.update({ where: { id: evidenceId }, data: { estado: 'CARGADA', descripcion: optionalText(body?.observacion) ?? undefined } })
    await tx.hseq_auditoria.create({ data: {
      entidad: 'ASIGNACION_SEGUIMIENTO', entidad_id: periodId, accion: 'ENTREGAR', actor_id: actor.id,
      antes: { estado: period.estado }, despues: { estado: 'RECIBIDA', fecha_entrega: today, evidencia_id: evidenceId, archivos: count },
    } })
    return next
  })
  await notificarEntrega(updated)
  return { ...updated, archivos_verificados: count }
}

async function descargarArchivo(actor: Actor, periodId: string, evidenceId: string, fileId: string) {
  await evidenciaPropia(periodId, evidenceId, actor)
  const file = await db.hseq_evidencia_archivo.findFirst({ where: { id: fileId, evidencia_id: evidenceId, estado: 'VERIFICADO' } })
  if (!file) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró el archivo verificado.')
  return { url: await getS3DownloadUrl(file.s3_key, file.nombre_archivo) }
}

async function retirarArchivo(actor: Actor, periodId: string, evidenceId: string, fileId: string) {
  const { period } = await evidenciaPropia(periodId, evidenceId, actor)
  asegurarPeriodoAbierto(period)
  const file = await db.hseq_evidencia_archivo.findFirst({ where: { id: fileId, evidencia_id: evidenceId, estado: 'VERIFICADO' } })
  if (!file) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró el archivo activo de esta entrega.')
  const remaining = await db.hseq_evidencia_archivo.count({ where: { evidencia_id: evidenceId, estado: 'VERIFICADO', id: { not: fileId } } })
  if (!remaining) fail(409, 'HSEQ_ENTREGA_CERRADA', 'Adjunta y verifica un reemplazo antes de retirar el único soporte de la entrega.')
  await db.$transaction(async (tx: any) => {
    await tx.hseq_evidencia_archivo.update({ where: { id: fileId }, data: { estado: 'DESCARTADO' } })
    await tx.hseq_auditoria.create({ data: {
      entidad: 'ARCHIVO', entidad_id: fileId, accion: 'RETIRAR_ARCHIVO_ENTREGA', actor_id: actor.id,
      antes: { estado: 'VERIFICADO', evidencia_id: evidenceId }, despues: { estado: 'DESCARTADO', motivo: 'Retirado por la persona asignada mientras la entrega estaba en revisión.' },
    } })
  })
  return { archivo_id: fileId, retirado: true }
}

async function portalAuth(request: FastifyRequest, reply: FastifyReply) {
  const authorization = request.headers.authorization
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!token) return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Token del portal no proporcionado.' } })
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as any
    if (payload.tipo !== 'conductor_portal' || typeof payload.sub !== 'string' || !(await tokenPortalRegistrado(token))) {
      return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Tu acceso al portal venció o fue revocado.' } })
    }
    ;(request as any).hseqPortalActor = { kind: 'CONDUCTOR', id: payload.sub, nombre: String(payload.nombre ?? 'Conductor') } satisfies Actor
  } catch {
    return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Token inválido o expirado.' } })
  }
}

function registerSelfRoutes(app: FastifyInstance, base: string, options: Record<string, unknown>, resolveActor: (request: FastifyRequest) => Actor) {
  app.get(base, options as any, async (request, reply) => {
    const query = request.query as any
    const vigencia = query?.vigencia == null ? anioBogota() : Number(query.vigencia)
    if (vigencia !== undefined && (!Number.isInteger(vigencia) || vigencia < 2000 || vigencia > 2200)) fail(400, 'HSEQ_DATOS_INVALIDOS', 'La vigencia no es válida.')
    reply.header('Cache-Control', 'no-store')
    return reply.send({ success: true, data: await listarActividades(resolveActor(request), vigencia) })
  })

  app.post(`${base}/:seguimientoId/evidencia`, options as any, async (request, reply) => {
    const { seguimientoId } = request.params as { seguimientoId: string }
    return reply.send({ success: true, data: await iniciarEntrega(seguimientoId, resolveActor(request), (request.body as any)?.observacion) })
  })

  app.post(`${base}/:seguimientoId/evidencia/:evidenciaId/archivos/presign`, options as any, async (request, reply) => {
    const { seguimientoId, evidenciaId } = request.params as { seguimientoId: string; evidenciaId: string }
    const data = await crearTicket(resolveActor(request), seguimientoId, evidenciaId, request.body)
    return reply.send({ success: true, data })
  })

  app.put(`${base}/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/contenido`, options as any, async (request, reply) => {
    const { seguimientoId, evidenciaId, archivoId } = request.params as { seguimientoId: string; evidenciaId: string; archivoId: string }
    const data = await cargarArchivoPorApi(resolveActor(request), seguimientoId, evidenciaId, archivoId, request)
    return reply.send({ success: true, data })
  })

  app.post(`${base}/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/confirmar`, options as any, async (request, reply) => {
    const { seguimientoId, evidenciaId, archivoId } = request.params as { seguimientoId: string; evidenciaId: string; archivoId: string }
    const data = await confirmarArchivo(resolveActor(request), seguimientoId, evidenciaId, archivoId)
    return reply.send({ success: true, data })
  })

  app.post(`${base}/:seguimientoId/evidencia/:evidenciaId/finalizar`, options as any, async (request, reply) => {
    const { seguimientoId, evidenciaId } = request.params as { seguimientoId: string; evidenciaId: string }
    const data = await finalizarEntrega(seguimientoId, evidenciaId, resolveActor(request), request.body)
    return reply.send({ success: true, data })
  })

  app.post(`${base}/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/retirar`, options as any, async (request, reply) => {
    const { seguimientoId, evidenciaId, archivoId } = request.params as { seguimientoId: string; evidenciaId: string; archivoId: string }
    return reply.send({ success: true, data: await retirarArchivo(resolveActor(request), seguimientoId, evidenciaId, archivoId) })
  })

  app.get(`${base}/:seguimientoId/evidencia/:evidenciaId/archivos/:archivoId/descargar`, options as any, async (request, reply) => {
    const { seguimientoId, evidenciaId, archivoId } = request.params as { seguimientoId: string; evidenciaId: string; archivoId: string }
    return reply.send({ success: true, data: await descargarArchivo(resolveActor(request), seguimientoId, evidenciaId, archivoId) })
  })
}

export async function hseqMisActividadesRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ActivityError) return reply.status(error.statusCode).send({ success: false, code: error.code, message: error.message })
    app.log.error({ err: error, url: request.url }, 'Error en Mis actividades HSEQ/PESV')
    return reply.status(500).send({ success: false, code: 'HSEQ_ERROR_INTERNO', message: 'No fue posible procesar la actividad asignada.' })
  })

  const usuario = {
    onRequest: authMiddleware,
    preHandler: requirePermission('mis-actividades', 'read'),
  }
  const conductor = { onRequest: portalAuth }
  registerSelfRoutes(app, '/hseq/mis-actividades', usuario, actorAdmin)
  registerSelfRoutes(app, '/conductor-portal/mis-actividades', conductor, actorPortal)

  app.get('/conductor-portal/divulgaciones', conductor as any, async (request, reply) => {
    const who = actorPortal(request)
    const assigned = await db.hseq_divulgacion_destinatario.findMany({
      where: { destinatario_tipo: who.kind, destinatario_id: who.id, divulgacion: { estado: 'PUBLICADA', deleted_at: null } },
      include: { divulgacion: { include: { archivos: { where: { estado: 'VERIFICADO' }, orderBy: { created_at: 'asc' } } } } },
      orderBy: { asignado_at: 'desc' },
    })
    const data = assigned.map((row: any) => ({
      id: row.divulgacion.id, titulo: row.divulgacion.titulo, resumen: row.divulgacion.resumen, contenido: row.divulgacion.contenido,
      vigencia: row.divulgacion.vigencia, publicado_at: row.divulgacion.publicado_at, leido_at: row.leido_at,
	  archivos: row.divulgacion.archivos.map((file: any) => ({ id: file.id, nombre_archivo: file.nombre_archivo, mime_type: file.mime_type, tamano_bytes: file.tamano_bytes })),
	}))
    return reply.send({ success: true, data })
  })

  app.post('/conductor-portal/divulgaciones/:id/leida', conductor as any, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const who = actorPortal(request)
    const row = await db.hseq_divulgacion_destinatario.findFirst({ where: { divulgacion_id: request.params.id, destinatario_tipo: who.kind, destinatario_id: who.id, divulgacion: { estado: 'PUBLICADA', deleted_at: null } } })
    if (!row) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró esta divulgación.')
    const updated = row.leido_at ? row : await db.hseq_divulgacion_destinatario.update({ where: { id: row.id }, data: { leido_at: new Date() } })
    return reply.send({ success: true, data: { divulgacion_id: request.params.id, leido_at: updated.leido_at } })
  })

  app.get('/conductor-portal/divulgaciones/:id/archivos/:archivoId/descargar', conductor as any, async (request: FastifyRequest<{ Params: { id: string; archivoId: string } }>, reply) => {
    const who = actorPortal(request)
    const assigned = await db.hseq_divulgacion_destinatario.findFirst({ where: { divulgacion_id: request.params.id, destinatario_tipo: who.kind, destinatario_id: who.id, divulgacion: { estado: 'PUBLICADA', deleted_at: null } }, select: { id: true } })
    if (!assigned) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró esta divulgación.')
    const file = await db.hseq_divulgacion_archivo.findFirst({ where: { id: request.params.archivoId, divulgacion_id: request.params.id, estado: 'VERIFICADO' } })
    if (!file) fail(404, 'HSEQ_NO_ENCONTRADO', 'No se encontró el adjunto.')
    return reply.send({ success: true, data: { url: await getS3DownloadUrl(file.s3_key, file.nombre_archivo) } })
  })
}
