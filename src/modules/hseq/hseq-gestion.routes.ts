import { createHash } from 'crypto'
import type { FastifyInstance } from 'fastify'
import archiver from 'archiver'
import { PassThrough } from 'stream'
import { prisma } from '../../config/prisma'
import { getS3ObjectStream, getS3SignedUrl, getS3DownloadUrl } from '../../config/aws'
import { requirePermission } from '../../middlewares/permissions.middleware'
import { checkAccess } from '../../config/permissions'
import { emitNotificacion, emitirAvisoConductor } from '../../sockets'
import { assertEvidencePendingReview, HseqError } from './hseq.errors'
import { FRECUENCIAS_ASIGNACION, generarPeriodosAsignacion } from './frecuencia-asignaciones'
import { validarEvidenciasAsignacion } from './hseq-assignment-scope'

const db = prisma as any
const texto = (v: unknown) => String(v ?? '').trim()
const fecha = (v: string) => new Date(`${v}T00:00:00Z`)
const fechaValida = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(fecha(v).getTime()) && fecha(v).toISOString().slice(0, 10) === v
const error = (message: string): never => { throw new HseqError('HSEQ_DATOS_INVALIDOS', message) }
const clave = (r: any) => `${r.tipo ?? r.destinatario_tipo}:${r.destinatario_id || r.id || r.nombre}`

/** La fecha de carga nunca se presenta como fecha real del documento. */
export function nombreDocumental(file: any): string {
  const original = texto(file.nombre_archivo).split(/[\\/]/).pop() || 'Archivo'
  const ext = original.match(/\.[a-zA-Z0-9]{1,12}$/)?.[0] ?? ''
  const descripcion = texto(file.descripcion_corta || original.slice(0, ext ? -ext.length : undefined))
    .replace(/[_\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()
    .split(' ').map((p: string) => ['SST', 'PESV', 'HSEQ', 'ISO', 'PDF'].includes(p.toUpperCase()) ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ').slice(0, 170) || 'Archivo'
  const date = file.fecha_documento ? new Date(file.fecha_documento).toISOString().slice(0, 10) : 'Sin fecha verificada'
  return `${date}, ${descripcion}${ext}`
}

export async function avisarDestinatario(recipient: any, assignment: any, titulo: string, mensaje: string, tipo = 'HSEQ_ACTIVIDAD_ASIGNADA') {
  if (!recipient.destinatario_id) return
  if (recipient.destinatario_tipo === 'CONDUCTOR') {
    const datos = { type: tipo, assignment_id: assignment.id, assignment_code: assignment.codigo ?? assignment.id, route: '/actividades', mobile_route: '/actividades' }
    const n = await db.conductor_notification.create({ data: { conductor_id: recipient.destinatario_id, tipo, titulo, cuerpo: mensaje, datos } })
    emitirAvisoConductor(recipient.destinatario_id, { ...n, created_at: n.created_at.toISOString() })
  } else if (recipient.destinatario_tipo === 'ADMIN') {
    const n = await db.notificacion.create({ data: { usuario_id: recipient.destinatario_id, tipo: 'GENERAL', titulo, mensaje, referencia_id: assignment.id, referencia_tipo: 'HSEQ_MI_ACTIVIDAD' } })
    emitNotificacion(n)
  }
}

export async function notificarRevision(evidenceId: string) {
  const periods = await db.hseq_asignacion_seguimiento.findMany({ where: { evidencia_id: evidenceId, archivado_at: null }, include: { destinatario: { include: { asignacion: true } } } })
  for (const p of periods) {
    const rechazada = p.estado === 'REQUIERE_AJUSTE'
    await avisarDestinatario(p.destinatario, p.destinatario.asignacion, rechazada ? 'Tu evidencia requiere ajuste' : 'Revisión de evidencia', rechazada
      ? `${p.destinatario.asignacion.actividad} · ${p.periodo_nombre ?? p.vigencia}. Motivo: ${p.observacion}. Corrige o reemplaza el soporte y vuelve a enviarlo.`
      : `${p.destinatario.asignacion.actividad} · ${p.estado}${p.observacion ? ': ' + p.observacion : ''}`,
    rechazada ? 'HSEQ_ACTIVIDAD_RECHAZADA' : 'HSEQ_ACTIVIDAD_ASIGNADA')
  }
}

/** Una revisión modifica evidencia, vínculos y seguimiento en la misma transacción. */
export async function sincronizarRevision(tx: any, evidenceId: string, estado: string, observacion: string | null, actorId: string, actualizarVinculos = true) {
  if (estado === 'REQUIERE_AJUSTE' && !texto(observacion)) error('Escribe el motivo de la solicitud de ajuste.')
  await tx.hseq_evidencia.update({ where: { id: evidenceId }, data: { estado: ['PARCIAL','NO_APLICA'].includes(estado) ? 'CARGADA' : estado, observacion_revision: observacion, revisado_por_id: actorId, revisado_at: new Date() } })
  await tx.hseq_asignacion_seguimiento.updateMany({ where: { evidencia_id: evidenceId, archivado_at: null }, data: { estado: estado === 'CARGADA' || estado === 'PARCIAL' ? 'RECIBIDA' : estado, observacion } })
  if (actualizarVinculos && ['APROBADA','REQUIERE_AJUSTE','NO_APLICA'].includes(estado)) await tx.hseq_evidencia_requisito.updateMany({ where: { evidencia_id: evidenceId }, data: { veredicto: estado === 'APROBADA' ? 'CUMPLE' : estado === 'CARGADA' ? 'PENDIENTE' : estado, observacion, revisado_por_id: actorId, revisado_at: new Date() } })
}

export async function notificarEntrega(period: any) {
  const p = await db.hseq_asignacion_seguimiento.findUnique({ where: { id: period.id }, include: { destinatario: { include: { asignacion: true } } } })
  if (!p) return
  const usuarios = await db.usuarios.findMany({ where: { activo: true }, select: { id: true, area: true, permisos_rutas: true } })
  for (const u of usuarios) {
    if (!checkAccess(u.area, 'plan-trabajo', u.permisos_rutas, u.id).allowed || !u.area.some((area: string) => ['administracion', 'hseq'].includes(area))) continue
    const hash = createHash('sha256').update(`hseq-entrega:${p.id}:${p.evidencia_id}:${u.id}`).digest('hex').slice(0,32)
    const id = `${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20)}`
    const payload = { usuario_id: u.id, tipo: 'GENERAL', titulo: 'Evidencia recibida para revisión', mensaje: `${p.destinatario.destinatario_nombre} · ${p.destinatario.asignacion.actividad}`, referencia_id: p.destinatario.asignacion_id, referencia_tipo: 'HSEQ_REVISION' }
    const n = await db.notificacion.upsert({ where: { id }, create: { id, ...payload }, update: {} })
    emitNotificacion(n)
  }
}

export async function hseqGestionRoutes(app: FastifyInstance) {
  const leer = requirePermission('plan-trabajo', 'limited')
  const escribir = requirePermission('plan-trabajo', 'full')

  app.delete('/hseq/asignaciones/:id', { preHandler: escribir }, async (request: any, reply) => {
    const actual = await db.hseq_asignacion.findFirst({ where: { id: request.params.id, deleted_at: null } })
    if (!actual) throw new HseqError('HSEQ_NO_ENCONTRADO', 'No se encontró la asignación activa.')
    const data = await db.$transaction(async (tx: any) => {
      const updated = await tx.hseq_asignacion.update({ where: { id: actual.id }, data: { deleted_at: new Date() } })
      await tx.hseq_auditoria.create({ data: { entidad: 'ASIGNACION', entidad_id: actual.id, accion: 'RETIRAR', actor_id: request.user.id, antes: { deleted_at: null }, despues: { retirada: true } } })
      return updated
    })
    const recipients = await db.hseq_asignacion_destinatario.findMany({ where: { asignacion_id: actual.id, retirado_at: null } })
    for (const r of recipients) await avisarDestinatario(r, actual, 'Asignación retirada', `${actual.actividad} · Ya no requiere entrega.`)
    return reply.send({ success: true, data: { id: data.id, retirada: true } })
  })

  app.patch('/hseq/asignaciones/:id', { preHandler: escribir }, async (request: any, reply) => {
    const b = request.body || {}
    const actual = await db.hseq_asignacion.findFirst({ where: { id: request.params.id, deleted_at: null }, include: { requisitos: true, destinatarios: { include: { seguimientos: true } } } })
    if (!actual) throw new HseqError('HSEQ_NO_ENCONTRADO', 'No se encontró la asignación.')
    const requisitoIds = [...new Set((Array.isArray(b.requisito_ids) ? b.requisito_ids : []).map(String))] as string[]
    if (!texto(b.actividad) || !texto(b.documento) || !requisitoIds.length || !Array.isArray(b.destinatarios) || !b.destinatarios.length) error('Completa la actividad, documento, requisitos y destinatarios.')
    if (await db.hseq_requisito.count({ where: { id: { in: requisitoIds }, activo: true } }) !== requisitoIds.length) error('Hay requisitos que ya no están activos.')
    const evidenciasPorRequisito = await validarEvidenciasAsignacion(db, b.requisito_items, requisitoIds, error)
    const vigencia = Number(b.vigencia)
    if (!Number.isInteger(vigencia) || vigencia < 2000 || vigencia > 2200 || !FRECUENCIAS_ASIGNACION.includes(b.frecuencia)) error('Revisa la vigencia y frecuencia.')
    const fechaInicioActual = actual.fecha_inicio instanceof Date ? actual.fecha_inicio.toISOString().slice(0, 10) : String(actual.fecha_inicio ?? '').slice(0, 10)
    const fechaInicio = b.fecha_inicio == null || String(b.fecha_inicio).trim() === '' ? fechaInicioActual : String(b.fecha_inicio)
    if (!fechaValida(fechaInicio) || Number(fechaInicio.slice(0, 4)) !== vigencia) error('La fecha de inicio debe ser válida y pertenecer a la vigencia seleccionada.')
    if (b.fecha_limite && !fechaValida(b.fecha_limite)) error('La fecha límite debe ser una fecha válida YYYY-MM-DD.')
    const recipients = b.destinatarios.map((r: any) => ({ ...r, destinatario_id: r.destinatario_id || r.id }))
    if (recipients.some((r: any) => !['ADMIN','CONDUCTOR'].includes(r.tipo) || !texto(r.nombre))) error('Revisa los destinatarios.')
    if (new Set(recipients.map(clave)).size !== recipients.length) error('Hay destinatarios repetidos.')
    const adminIds = [...new Set(recipients.filter((r: any) => r.tipo === 'ADMIN').map((r: any) => r.destinatario_id))]
    const driverIds = [...new Set(recipients.filter((r: any) => r.tipo === 'CONDUCTOR').map((r: any) => r.destinatario_id))]
    const [admins, drivers] = await Promise.all([
      adminIds.length ? db.usuarios.count({ where: { id: { in: adminIds }, activo: true } }) : 0,
      driverIds.length ? db.conductores.count({ where: { id: { in: driverIds }, deleted_at: null, estado: { notIn: ['inactivo', 'suspendido', 'retirado', 'desvinculado'] } } }) : 0,
    ])
    if (admins !== adminIds.length || drivers !== driverIds.length) error('Una persona seleccionada ya no está activa o no existe.')
    const cambioPeriodos = actual.vigencia !== vigencia || actual.frecuencia !== b.frecuencia || fechaInicioActual !== fechaInicio
    const periodos = generarPeriodosAsignacion(vigencia, b.frecuencia, fechaInicio)
    // El usuario ve este conflicto antes de que se archive o cree algún periodo.
    if (cambioPeriodos && actual.destinatarios.some((r: any) => r.seguimientos.some((p: any) => p.evidencia_id || p.fecha_entrega))) error('Esta asignación tiene entregas. Conserva la frecuencia y vigencia; crea otra asignación para el nuevo calendario.')
    const data = await db.$transaction(async (tx: any) => {
      const updated = await tx.hseq_asignacion.update({ where: { id: actual.id }, data: { actividad: texto(b.actividad), documento: texto(b.documento), codigo_formato: texto(b.codigo_formato) || null, instrucciones: texto(b.instrucciones) || null, solicitante: texto(b.solicitante) || null, medio_entrega: texto(b.medio_entrega) || 'APLICACION_MOVIL', fecha_inicio: fecha(fechaInicio), fecha_limite: b.fecha_limite ? fecha(b.fecha_limite) : null, frecuencia: b.frecuencia, vigencia, requisito_id: requisitoIds[0] } })
      await tx.hseq_asignacion_requisito.deleteMany({ where: { asignacion_id: actual.id } })
      await tx.hseq_asignacion_requisito.createMany({ data: requisitoIds.map(requisito_id => ({ asignacion_id: actual.id, requisito_id })) })
      const selectedItems = requisitoIds.flatMap((requisito_id) => (evidenciasPorRequisito[requisito_id] ?? []).map((requisito_item_id) => ({ asignacion_id: actual.id, requisito_id, requisito_item_id })))
      if (selectedItems.length) await tx.hseq_asignacion_requisito_item.createMany({ data: selectedItems })
      for (const old of actual.destinatarios) if (!recipients.some((r: any) => clave(r) === clave(old))) {
        await tx.hseq_asignacion_destinatario.update({ where: { id: old.id }, data: { retirado_at: new Date() } })
      }
      for (const r of recipients) {
        const old = actual.destinatarios.find((v: any) => clave(v) === clave(r))
        const fields = { destinatario_tipo: r.tipo, destinatario_id: r.destinatario_id, destinatario_nombre: texto(r.nombre), sede_id: r.sede_id || null, retirado_at: null }
        const recipient = old ? await tx.hseq_asignacion_destinatario.update({ where: { id: old.id }, data: fields }) : await tx.hseq_asignacion_destinatario.create({ data: { ...fields, asignacion_id: actual.id } })
        if (!old || cambioPeriodos) {
          // Los pendientes archivados conservan su identidad y se recuperan por clave al reprogramar.
          if (old) await tx.hseq_asignacion_seguimiento.updateMany({ where: { destinatario_id: old.id }, data: { archivado_at: new Date() } })
          for (const p of periodos) {
            const values = { ...p, periodo_desde: fecha(p.periodo_desde), periodo_hasta: fecha(p.periodo_hasta), estado: 'PENDIENTE', archivado_at: null }
            await tx.hseq_asignacion_seguimiento.upsert({ where: { destinatario_id_vigencia_periodo_numero: { destinatario_id: recipient.id, vigencia, periodo_numero: p.periodo_numero } }, create: { ...values, vigencia, destinatario_id: recipient.id }, update: values })
          }
        }
      }
      await tx.hseq_auditoria.create({ data: { entidad: 'ASIGNACION', entidad_id: actual.id, accion: 'EDITAR', actor_id: request.user.id, antes: JSON.parse(JSON.stringify(actual)), despues: b } })
      return updated
    })
    const targets = await db.hseq_asignacion_destinatario.findMany({ where: { asignacion_id: data.id } })
    for (const r of targets) await avisarDestinatario(r, data, r.retirado_at ? 'Asignación retirada' : 'Asignación actualizada', `${data.actividad} · ${data.documento}`)
    return reply.send({ success: true, data })
  })

  app.get('/hseq/evidencias/:id/detalle', { preHandler: leer }, async (request: any, reply) => {
    const data = await db.hseq_evidencia.findFirst({ where: { id: request.params.id, deleted_at: null }, include: { archivos: { where: { estado: 'VERIFICADO' } }, requisitos: { include: { requisito: true } } } })
    if (!data) throw new HseqError('HSEQ_NO_ENCONTRADO', 'No se encontró la evidencia.')
    const archivos = await Promise.all(data.archivos.map(async (f: any) => ({ ...f, nombre_descarga: nombreDocumental(f), url: await getS3SignedUrl(f.s3_key, 300), descarga_url: await getS3DownloadUrl(f.s3_key, nombreDocumental(f)) })))
    const historial = await db.hseq_auditoria.findMany({ where: { entidad_id: data.id }, orderBy: { created_at: 'desc' }, take: 100 })
    return reply.send({ success: true, data: { ...data, archivos, historial } })
  })

  app.patch('/hseq/archivos/:id/metadatos', { preHandler: escribir }, async (request: any, reply) => {
    const b = request.body || {}
    if (b.fecha_documento && !fechaValida(b.fecha_documento)) error('La fecha real del documento debe tener formato YYYY-MM-DD.')
    const f = await db.hseq_evidencia_archivo.findFirst({ where: { id: request.params.id, estado: 'VERIFICADO', evidencia: { deleted_at: null } }, include: { evidencia: { select: { estado: true } } } })
    if (!f) throw new HseqError('HSEQ_NO_ENCONTRADO', 'No se encontró el archivo.')
    assertEvidencePendingReview(f.evidencia)
    const data = await db.$transaction(async (tx: any) => {
      const updated = await tx.hseq_evidencia_archivo.update({ where: { id: f.id }, data: { fecha_documento: b.fecha_documento ? fecha(b.fecha_documento) : null, descripcion_corta: texto(b.descripcion_corta).slice(0,200) || null } })
      await tx.hseq_auditoria.create({ data: { entidad: 'EVIDENCIA', entidad_id: f.evidencia_id, accion: 'METADATOS_ARCHIVO', actor_id: request.user.id, antes: { archivo_id: f.id, fecha_documento: f.fecha_documento?.toISOString().slice(0,10) ?? null, descripcion_corta: f.descripcion_corta }, despues: b } })
      return updated
    })
    return reply.send({ success: true, data: { ...data, nombre_descarga: nombreDocumental(data) } })
  })

  app.post('/hseq/archivos/:id/descartar', { preHandler: escribir }, async (request: any, reply) => {
    const motivo = texto(request.body?.motivo)
    if (!motivo) error('Escribe el motivo para descartar el archivo.')
    const file = await db.hseq_evidencia_archivo.findFirst({ where: { id: request.params.id, estado: 'VERIFICADO', evidencia: { deleted_at: null } }, include: { evidencia: { select: { estado: true } } } })
    if (!file) throw new HseqError('HSEQ_NO_ENCONTRADO', 'No se encontró el archivo activo.')
    assertEvidencePendingReview(file.evidencia)
    const sinArchivos = await db.$transaction(async (tx: any) => {
      await tx.hseq_evidencia_archivo.update({ where: { id: file.id }, data: { estado: 'DESCARTADO' } })
      await tx.hseq_auditoria.create({ data: { entidad: 'EVIDENCIA', entidad_id: file.evidencia_id, accion: 'DESCARTAR_ARCHIVO', actor_id: request.user.id, antes: { archivo_id: file.id, estado: file.estado }, despues: { archivo_id: file.id, estado: 'DESCARTADO', motivo } } })
      const restantes = await tx.hseq_evidencia_archivo.count({ where: { evidencia_id: file.evidencia_id, estado: 'VERIFICADO' } })
      if (!restantes) await sincronizarRevision(tx, file.evidencia_id, 'REQUIERE_AJUSTE', motivo, request.user.id)
      return !restantes
    })
    if (sinArchivos) await notificarRevision(file.evidencia_id)
    return reply.send({ success: true, data: { id: file.id, estado: 'DESCARTADO', requiere_ajuste: sinArchivos } })
  })

  app.get('/hseq/exportar.zip', { preHandler: leer }, async (request: any, reply) => {
    const q = request.query || {}
    if (!Number.isInteger(Number(q.vigencia))) error('Selecciona una vigencia para descargar.')
    const files = await db.hseq_evidencia_archivo.findMany({ where: { estado: 'VERIFICADO', evidencia: { deleted_at: null, vigencia: Number(q.vigencia), ...(q.evidencia_id ? { id: q.evidencia_id } : {}) } }, include: { evidencia: { select: { id: true } } }, orderBy: [{ created_at: 'asc' }, { id: 'asc' }] })
    if (!files.length) error('No hay archivos verificados para descargar.')
    const archive = archiver('zip', { zlib: { level: 6 } })
    const output = new PassThrough()
    archive.on('error', (err: Error) => output.destroy(err))
    archive.on('warning', (err: Error) => output.destroy(err))
    archive.pipe(output)
    reply.header('Content-Type', 'application/zip').header('Content-Disposition', `attachment; filename="Evidencias-PESV-${Number(q.vigencia)}.zip"`)
    const used = new Set<string>()
    void (async () => {
      try {
        for (const file of files) {
          const stream = await getS3ObjectStream(file.s3_key)
          if (!stream) throw new Error('No fue posible recuperar un archivo del almacenamiento.')
          const original = nombreDocumental(file)
          let name = original, n = 2
          const ext = original.match(/\.[a-zA-Z0-9]{1,12}$/)?.[0] || ''
          while (used.has(name.toLowerCase())) name = `${original.slice(0, ext ? -ext.length : undefined)} (${n++})${ext}`
          used.add(name.toLowerCase())
          archive.append(stream as any, { name })
        }
        await archive.finalize()
      } catch (err) { archive.abort(); output.destroy(err as Error) }
    })()
    return reply.send(output)
  })
}
