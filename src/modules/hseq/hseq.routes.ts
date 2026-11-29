import { FastifyInstance, FastifyRequest } from 'fastify'
import { randomUUID } from 'crypto'
import { authMiddleware } from '../../middlewares/auth.middleware'
import { requirePermission } from '../../middlewares/permissions.middleware'
import { prisma } from '../../config/prisma'
import {
  computeS3ObjectSha256,
  getS3DownloadUrl,
  getS3UploadUrl,
  headS3Object,
  sha256HexToBase64,
} from '../../config/aws'
import { emitNotificacion } from '../../sockets'
import { HseqError } from './hseq.errors'

const db = prisma as any
const MAX_FILE_BYTES = 50 * 1024 * 1024
const dateOnly = (value: string) => new Date(`${value}T00:00:00.000Z`)
const today = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '01'
  return new Date(`${part('year')}-${part('month')}-${part('day')}T00:00:00.000Z`)
}

function fail(message: string, statusCode = 400): never {
  throw new HseqError(statusCode === 404 ? 'HSEQ_NO_ENCONTRADO' : statusCode === 422 ? 'HSEQ_INTEGRIDAD_ARCHIVO' : 'HSEQ_DATOS_INVALIDOS', message)
}

function actor(request: FastifyRequest): string {
  return String((request as any).user?.id ?? '')
}

function cleanFileName(value: unknown): string {
  const name = String(value ?? 'archivo').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f]/g, '').trim()
  if (!name) return 'archivo'
  return name.slice(0, 255)
}

function nullableNumber(value: unknown): number | null {
  if (value === '' || value === null || value === undefined) return null
  const number = Number(value)
  if (!Number.isFinite(number)) fail('El valor del indicador debe ser numérico.')
  return number
}

async function audit(entidad: string, entidadId: string, accion: string, actorId: string, antes?: unknown, despues?: unknown) {
  await db.hseq_auditoria.create({
    data: { entidad, entidad_id: entidadId, accion, actor_id: actorId || null, antes: antes ?? undefined, despues: despues ?? undefined },
  })
}

export async function hseqRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HseqError) {
      return reply.status(error.statusCode).send({ success: false, code: error.code, message: error.message })
    }
    app.log.error({ err: error }, 'Error inesperado en el módulo HSEQ')
    return reply.status(500).send({ success: false, code: 'HSEQ_ERROR_INTERNO', message: 'No fue posible procesar la solicitud HSEQ.' })
  })
  app.addHook('onRequest', authMiddleware)
  const leer = requirePermission('acciones-correctivas', 'read')
  const escribir = requirePermission('acciones-correctivas', 'full')

  app.get('/hseq/generalidades', { preHandler: leer }, async (_request, reply) => {
    const perfil = await db.hseq_generalidades.upsert({ where: { id: 'empresa' }, create: { id: 'empresa' }, update: {} })
    return reply.send({ success: true, data: perfil })
  })

  app.put('/hseq/generalidades', { preHandler: escribir }, async (request, reply) => {
    const userId = actor(request)
    const actual = await db.hseq_generalidades.findUnique({ where: { id: 'empresa' } })
    const datos = request.body && typeof request.body === 'object' ? (request.body as any).datos : null
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) fail('Envía las generalidades como un objeto.')
    const perfil = await db.hseq_generalidades.upsert({
      where: { id: 'empresa' },
      create: { id: 'empresa', datos, actualizado_por_id: userId },
      update: { datos, actualizado_por_id: userId },
    })
    await audit('GENERALIDADES', 'empresa', 'ACTUALIZAR', userId, actual?.datos, datos)
    return reply.send({ success: true, data: perfil })
  })

  app.get('/hseq/requisitos', { preHandler: leer }, async (request, reply) => {
    const query = request.query as any
    const requisitos = await db.hseq_requisito.findMany({
      where: { activo: query.incluirInactivos === 'true' ? undefined : true },
      orderBy: [{ elemento: 'asc' }, { numeral: 'asc' }, { codigo: 'asc' }],
    })
    return reply.send({ success: true, data: requisitos })
  })

  app.get('/hseq/responsables', { preHandler: leer }, async (_request, reply) => {
    const [usuarios, conductores] = await Promise.all([
      db.usuarios.findMany({ where: { activo: true }, select: { id: true, nombre: true, correo: true, telefono: true, area: true }, orderBy: { nombre: 'asc' }, take: 500 }),
      db.conductores.findMany({ where: { estado: 'activo', deleted_at: null }, select: { id: true, nombre: true, apellido: true, email: true, telefono: true }, orderBy: [{ nombre: 'asc' }, { apellido: 'asc' }], take: 1000 }),
    ])
    return reply.send({ success: true, data: { usuarios, conductores } })
  })

  app.post('/hseq/requisitos', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const nombre = String(body?.nombre ?? '').trim()
    if (!nombre) fail('El requisito necesita un nombre.')
    const codigo = String(body.codigo ?? `CUSTOM-${randomUUID()}`).trim().slice(0, 100)
    const requisito = await db.hseq_requisito.create({
      data: {
        codigo, nombre, elemento: body.elemento ? String(body.elemento).slice(0, 100) : null,
        numeral: body.numeral ? String(body.numeral).slice(0, 120) : null,
        descripcion: body.descripcion ? String(body.descripcion) : null,
        normas: body.normas && typeof body.normas === 'object' ? body.normas : {},
        evidencias_esperadas: Array.isArray(body.evidencias_esperadas) ? body.evidencias_esperadas : [],
        tipo_evidencia: body.tipo_evidencia ? String(body.tipo_evidencia).slice(0, 100) : null,
        frecuencia: body.frecuencia ? String(body.frecuencia).slice(0, 100) : null,
        personalizado: true, creado_por_id: actor(request),
      },
    })
    return reply.status(201).send({ success: true, data: requisito })
  })

  app.get('/hseq/evidencias', { preHandler: leer }, async (request, reply) => {
    const query = request.query as any
    const vigencia = Number(query.vigencia) || new Date().getFullYear()
    const evidencias = await db.hseq_evidencia.findMany({
      where: { vigencia, deleted_at: null },
      include: { requisitos: { include: { requisito: true } }, ocurrencia: { select: { id: true, mes: true, fecha_vencimiento: true, actividad: { select: { actividad: true, plan: { select: { anio: true } } } } } }, archivos: { where: { estado: 'VERIFICADO' }, orderBy: { created_at: 'asc' } } },
      orderBy: [{ created_at: 'desc' }],
      take: 500,
    })
    return reply.send({ success: true, data: evidencias })
  })

  app.get('/hseq/plan-ocurrencias', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const ocurrencias = await db.plan_trabajo_ocurrencia.findMany({
      where: { actividad: { plan: { anio: vigencia } } },
      select: { id: true, mes: true, fecha_vencimiento: true, actividad: { select: { actividad: true } } },
      orderBy: [{ mes: 'asc' }, { fecha_vencimiento: 'asc' }],
    })
    const ids = ocurrencias.map((item: any) => item.id)
    const antiguas = ids.length ? await db.plan_trabajo_evidencia.findMany({
      where: { objetivo_tipo: 'OCURRENCIA', objetivo_id: { in: ids } },
      select: { id: true, objetivo_id: true, nombre_archivo: true, mime_type: true, tamano_bytes: true, created_at: true },
      orderBy: { created_at: 'desc' },
    }) : []
    const porOcurrencia = new Map<string, any[]>()
    for (const archivo of antiguas) porOcurrencia.set(archivo.objetivo_id, [...(porOcurrencia.get(archivo.objetivo_id) ?? []), archivo])
    return reply.send({ success: true, data: ocurrencias.map((item: any) => ({ ...item, evidencias_anteriores: porOcurrencia.get(item.id) ?? [] })) })
  })

  app.get('/hseq/plan-archivos/:id/descargar', { preHandler: leer }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const archivo = await db.plan_trabajo_evidencia.findFirst({ where: { id: request.params.id, objetivo_tipo: 'OCURRENCIA' }, select: { s3_key: true, nombre_archivo: true } })
    if (!archivo) fail('No se encontró el soporte anterior.', 404)
    return reply.send({ success: true, data: { url: await getS3DownloadUrl(archivo.s3_key, archivo.nombre_archivo) } })
  })

  app.post('/hseq/evidencias', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const actividad = String(body?.actividad ?? '').trim()
    const vigencia = Number(body?.vigencia)
    if (!actividad || !Number.isInteger(vigencia) || vigencia < 2000 || vigencia > 2200) fail('Indica una actividad y una vigencia válida.')
    const ids = Array.isArray(body.requisito_ids) ? [...new Set(body.requisito_ids.map(String))] : []
    if (ids.length && await db.hseq_requisito.count({ where: { id: { in: ids }, activo: true } }) !== ids.length) fail('Uno de los requisitos seleccionados no está disponible.')
    const fechaEjecucion = body.fecha_ejecucion ? String(body.fecha_ejecucion) : null
    if (fechaEjecucion && !/^\d{4}-\d{2}-\d{2}$/.test(fechaEjecucion)) fail('La fecha de ejecución no es válida.')
    const ocurrenciaId = body.ocurrencia_id ? String(body.ocurrencia_id) : null
    if (ocurrenciaId && !await db.plan_trabajo_ocurrencia.findFirst({ where: { id: ocurrenciaId, actividad: { plan: { anio: vigencia } } }, select: { id: true } })) fail('La ocurrencia del plan no existe en esta vigencia.', 404)
    const evidencia = await db.hseq_evidencia.create({
      data: {
        vigencia, actividad, fecha_ejecucion: fechaEjecucion ? dateOnly(fechaEjecucion) : null, ocurrencia_id: ocurrenciaId,
        sede: body.sede ? String(body.sede).slice(0, 120) : null,
        responsable: body.responsable ? String(body.responsable).slice(0, 255) : null,
        codigo_formato: body.codigo_formato ? String(body.codigo_formato).slice(0, 100) : null,
        descripcion: body.descripcion ? String(body.descripcion) : null,
        ubicacion: body.ubicacion ? String(body.ubicacion) : null,
        creado_por_id: actor(request), requisitos: { create: ids.map((requisito_id: string) => ({ requisito_id })) },
      },
      include: { requisitos: { include: { requisito: true } }, ocurrencia: { select: { id: true } }, archivos: true },
    })
    await audit('EVIDENCIA', evidencia.id, 'CREAR', actor(request), undefined, { actividad, vigencia, ocurrencia_id: ocurrenciaId })
    return reply.status(201).send({ success: true, data: evidencia })
  })

  app.post('/hseq/evidencias/:id/archivos/presign', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const body = request.body as any
    const name = cleanFileName(body?.nombre_archivo)
    const size = Number(body?.tamano_bytes)
    const rawMime = String(body?.mime_type || 'application/octet-stream').trim()
    const mime = /^[\w.+-]+\/[\w.+-]+(?:\s*;[^\r\n]*)?$/i.test(rawMime) ? rawMime.slice(0, 255) : 'application/octet-stream'
    const checksumHex = String(body?.checksum_sha256 ?? '').toLowerCase()
    if (!Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES) fail('Cada archivo debe pesar entre 1 byte y 50 MB.')
    if (!/^[0-9a-f]{64}$/.test(checksumHex)) fail('El SHA-256 del archivo no es válido.')
    const evidencia = await db.hseq_evidencia.findFirst({ where: { id: request.params.id, deleted_at: null }, select: { id: true } })
    if (!evidencia) fail('No se encontró la evidencia.', 404)
    const id = randomUUID()
    const key = `hseq/${evidencia.id}/${id}`
    const checksumBase64 = sha256HexToBase64(checksumHex)
    const url = await getS3UploadUrl(key, mime, size, checksumBase64)
    const archivo = await db.hseq_evidencia_archivo.create({
      data: { id, evidencia_id: evidencia.id, s3_key: key, nombre_archivo: name, mime_type: mime, tamano_bytes: size, checksum_sha256: checksumHex },
    })
    return reply.send({ success: true, data: { archivo_id: archivo.id, url, headers: { 'Content-Type': mime, 'x-amz-checksum-sha256': checksumBase64 } } })
  })

  app.post('/hseq/archivos/:id/confirmar', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const archivo = await db.hseq_evidencia_archivo.findUnique({ where: { id: request.params.id } })
    if (!archivo) fail('No se encontró el archivo.', 404)
    if (archivo.estado === 'VERIFICADO') return reply.send({ success: true, data: archivo })
    const metadata = await headS3Object(archivo.s3_key)
    const expectedB64 = sha256HexToBase64(archivo.checksum_sha256)
    if (!metadata || metadata.contentLength !== archivo.tamano_bytes || metadata.contentType !== archivo.mime_type) {
      await db.hseq_evidencia_archivo.update({ where: { id: archivo.id }, data: { estado: 'FALLIDO' } })
      fail('El archivo en S3 no coincide con el tamaño o tipo declarado.', 422)
    }
    let checksumValido = metadata.checksumSha256 === expectedB64
    if (!metadata.checksumSha256) {
      const comprobado = await computeS3ObjectSha256(archivo.s3_key, MAX_FILE_BYTES)
      checksumValido = !!comprobado && comprobado.byteLength === archivo.tamano_bytes && comprobado.sha256Hex === archivo.checksum_sha256
    }
    if (!checksumValido) {
      await db.hseq_evidencia_archivo.update({ where: { id: archivo.id }, data: { estado: 'FALLIDO' } })
      fail('La verificación SHA-256 del archivo falló.', 422)
    }
    const confirmado = await db.hseq_evidencia_archivo.update({ where: { id: archivo.id }, data: { estado: 'VERIFICADO', verificado_at: new Date() } })
    await audit('EVIDENCIA', archivo.evidencia_id, 'ADJUNTAR_ARCHIVO', actor(request), undefined, { nombre_archivo: archivo.nombre_archivo, tamano_bytes: archivo.tamano_bytes, checksum_sha256: archivo.checksum_sha256 })
    return reply.send({ success: true, data: confirmado })
  })

  app.get('/hseq/archivos/:id/descargar', { preHandler: leer }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const archivo = await db.hseq_evidencia_archivo.findFirst({
      where: { id: request.params.id, estado: 'VERIFICADO', evidencia: { deleted_at: null } },
    })
    if (!archivo) fail('No se encontró el archivo.', 404)
    return reply.send({ success: true, data: { url: await getS3DownloadUrl(archivo.s3_key, archivo.nombre_archivo) } })
  })

  app.patch('/hseq/evidencias/:id/revision', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const body = request.body as any
    const estado = String(body?.estado ?? '')
    if (!['APROBADA', 'REQUIERE_AJUSTE'].includes(estado)) fail('Selecciona aprobar o solicitar ajustes.')
    const actual = await db.hseq_evidencia.findFirst({ where: { id: request.params.id, deleted_at: null } })
    if (!actual) fail('No se encontró la evidencia.', 404)
    const actualizada = await db.hseq_evidencia.update({
      where: { id: actual.id }, data: { estado, observacion_revision: body.observacion ? String(body.observacion) : null, revisado_por_id: actor(request), revisado_at: new Date() },
    })
    await audit('EVIDENCIA', actual.id, 'REVISAR', actor(request), { estado: actual.estado }, { estado, observacion: actualizada.observacion_revision })
    return reply.send({ success: true, data: actualizada })
  })

  app.get('/hseq/indicadores', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const indicadores = await db.hseq_indicador.findMany({
      where: { activo: true }, orderBy: [{ programa: 'asc' }, { codigo: 'asc' }],
      include: { valores: { where: { vigencia }, include: { evidencias: { include: { evidencia: { select: { id: true, actividad: true, estado: true } } } } }, orderBy: { mes: 'asc' } } },
    })
    return reply.send({ success: true, data: indicadores.map((item: any) => ({ ...item, meta: item.meta === null ? null : Number(item.meta), valores: item.valores.map((value: any) => ({ ...value, numerador: value.numerador === null ? null : Number(value.numerador), denominador: value.denominador === null ? null : Number(value.denominador) })) })) })
  })

  app.put('/hseq/indicadores/:codigo/valores/:vigencia/:mes', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { codigo: string; vigencia: string; mes: string } }>, reply) => {
    const body = request.body as any
    const vigencia = Number(request.params.vigencia)
    const mes = Number(request.params.mes)
    if (!Number.isInteger(vigencia) || mes < 1 || mes > 12 || !Number.isInteger(mes)) fail('El periodo del indicador no es válido.')
    const estado = String(body?.estado ?? 'REGISTRADO')
    if (!['REGISTRADO', 'NO_APLICA', 'PENDIENTE'].includes(estado)) fail('El estado del indicador no es válido.')
    const indicador = await db.hseq_indicador.findUnique({ where: { codigo: request.params.codigo }, select: { codigo: true } })
    if (!indicador) fail('No se encontró el indicador.', 404)
    const valor = await db.hseq_indicador_valor.upsert({
      where: { indicador_codigo_vigencia_mes: { indicador_codigo: indicador.codigo, vigencia, mes } },
      create: { indicador_codigo: indicador.codigo, vigencia, mes, numerador: nullableNumber(body.numerador), denominador: nullableNumber(body.denominador), estado, observacion: body.observacion ? String(body.observacion) : null, actualizado_por_id: actor(request) },
      update: { numerador: nullableNumber(body.numerador), denominador: nullableNumber(body.denominador), estado, observacion: body.observacion ? String(body.observacion) : null, actualizado_por_id: actor(request) },
    })
    const evidenciaIds = Array.isArray(body.evidencia_ids) ? [...new Set(body.evidencia_ids.map(String))] : []
    if (evidenciaIds.length && await db.hseq_evidencia.count({ where: { id: { in: evidenciaIds }, deleted_at: null } }) !== evidenciaIds.length) fail('Una de las evidencias relacionadas no está disponible.')
    await db.$transaction([
      db.hseq_indicador_valor_evidencia.deleteMany({ where: { valor_id: valor.id } }),
      ...(evidenciaIds.length ? [db.hseq_indicador_valor_evidencia.createMany({ data: evidenciaIds.map((evidencia_id: string) => ({ valor_id: valor.id, evidencia_id })) })] : []),
    ])
    return reply.send({ success: true, data: valor })
  })

  app.get('/hseq/cronograma', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const filas = await db.hseq_cronograma.findMany({
      where: { deleted_at: null, fecha_programada: { gte: new Date(`${vigencia}-01-01`), lt: new Date(`${vigencia + 1}-01-01`) } },
      include: { requisito: true, asignaciones: true, evidencias: { include: { evidencia: { select: { id: true, actividad: true, estado: true } } } } },
      orderBy: [{ fecha_programada: 'asc' }, { created_at: 'asc' }],
    })
    return reply.send({ success: true, data: filas })
  })

  app.get('/hseq/auditoria', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const desde = new Date(`${vigencia}-01-01T00:00:00.000Z`)
    const hasta = new Date(`${vigencia + 1}-01-01T00:00:00.000Z`)
    const filas = await db.hseq_auditoria.findMany({
      where: { created_at: { gte: desde, lt: hasta } }, orderBy: { created_at: 'desc' }, take: 200,
    })
    const actores = [...new Set(filas.map((fila: any) => fila.actor_id).filter(Boolean))] as string[]
    const usuarios = actores.length ? await db.usuarios.findMany({ where: { id: { in: actores } }, select: { id: true, nombre: true } }) : []
    const nombres = new Map(usuarios.map((usuario: any) => [usuario.id, usuario.nombre]))
    return reply.send({ success: true, data: filas.map((fila: any) => ({ ...fila, actor_nombre: fila.actor_id ? nombres.get(fila.actor_id) ?? null : null })) })
  })

  app.post('/hseq/cronograma', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const actividad = String(body?.actividad ?? '').trim()
    if (!actividad || !/^\d{4}-\d{2}-\d{2}$/.test(String(body?.fecha_programada ?? ''))) fail('Indica una actividad y una fecha programada.')
    const assignees = Array.isArray(body.asignaciones) ? body.asignaciones : []
    const periodicidad = ['UNICA', 'MENSUAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL'].includes(body.periodicidad) ? body.periodicidad : 'UNICA'
    const inicio = new Date(`${body.fecha_programada}T00:00:00.000Z`)
    const fin = body.repetir_hasta ? new Date(`${body.repetir_hasta}T00:00:00.000Z`) : inicio
    if (periodicidad !== 'UNICA' && !body.repetir_hasta) fail('Indica hasta qué fecha debe repetirse la actividad.')
    if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime()) || fin < inicio) fail('El rango de repetición no es válido.')
    const pasos: Record<string, number> = { UNICA: 0, MENSUAL: 1, TRIMESTRAL: 3, SEMESTRAL: 6, ANUAL: 12 }
    const fechas: Date[] = []
    for (let indice = 0; indice < 120; indice++) {
      const mesObjetivo = inicio.getUTCMonth() + pasos[periodicidad] * indice
      const anioObjetivo = inicio.getUTCFullYear() + Math.floor(mesObjetivo / 12)
      const mesNormalizado = ((mesObjetivo % 12) + 12) % 12
      const ultimoDia = new Date(Date.UTC(anioObjetivo, mesNormalizado + 1, 0)).getUTCDate()
      const fecha = new Date(Date.UTC(anioObjetivo, mesNormalizado, Math.min(inicio.getUTCDate(), ultimoDia)))
      if (fecha > fin || (indice > 0 && periodicidad === 'UNICA')) break
      fechas.push(fecha)
      if (periodicidad === 'UNICA') break
    }
    if (!fechas.length) fail('No hay fechas en el rango de repetición.')
    const asignaciones = assignees.filter((a: any) => a?.destinatario_id).map((a: any) => ({ destinatario_tipo: a.destinatario_tipo === 'CONDUCTOR' ? 'CONDUCTOR' : 'ADMIN', destinatario_id: String(a.destinatario_id), rol: a.rol === 'COLABORADOR' ? 'COLABORADOR' : 'RESPONSABLE' }))
    const idsAdministrativos = [...new Set([...asignaciones.filter((a: any) => a.destinatario_tipo === 'ADMIN').map((a: any) => a.destinatario_id), ...(body.responsable_usuario_id ? [String(body.responsable_usuario_id)] : [])])]
    const idsConductores = [...new Set(asignaciones.filter((a: any) => a.destinatario_tipo === 'CONDUCTOR').map((a: any) => a.destinatario_id))]
    const [usuariosValidos, conductoresValidos] = await Promise.all([
      idsAdministrativos.length ? db.usuarios.count({ where: { id: { in: idsAdministrativos }, activo: true } }) : 0,
      idsConductores.length ? db.conductores.count({ where: { id: { in: idsConductores }, estado: 'activo', deleted_at: null } }) : 0,
    ])
    if (usuariosValidos !== idsAdministrativos.length || conductoresValidos !== idsConductores.length) fail('Una persona asignada ya no está activa o no existe.')
    const tareas = await db.$transaction(fechas.map((fecha) => db.hseq_cronograma.create({
      data: {
        actividad, programa: body.programa ? String(body.programa).slice(0, 255) : null,
        requisito_id: body.requisito_id || null, periodicidad,
      fecha_programada: fecha, repetir_hasta: periodicidad === 'UNICA' ? null : fin,
        responsable_usuario_id: body.responsable_usuario_id || null, responsable: body.responsable ? String(body.responsable).slice(0, 255) : null,
        sede: body.sede ? String(body.sede).slice(0, 120) : null, observacion: body.observacion ? String(body.observacion) : null,
        creado_por_id: actor(request), asignaciones: { create: asignaciones },
      }, include: { requisito: true, asignaciones: true },
    })))
    const tarea = tareas[0]
    const destinatarios = [...new Set([tarea.responsable_usuario_id, ...tarea.asignaciones.filter((a: any) => a.destinatario_tipo === 'ADMIN').map((a: any) => a.destinatario_id)].filter(Boolean))] as string[]
    for (const usuarioId of destinatarios) {
      const notificacion = await db.notificacion.create({ data: { usuario_id: usuarioId, tipo: 'GENERAL', titulo: 'Actividad HSEQ/PESV asignada', mensaje: `${tarea.actividad} · ${new Date(tarea.fecha_programada).toLocaleDateString('es-CO', { timeZone: 'UTC' })}`, referencia_id: tarea.id, referencia_tipo: 'HSEQ_CRONOGRAMA' } })
      emitNotificacion(notificacion)
    }
    await audit('CRONOGRAMA', tarea.id, 'CREAR', actor(request), undefined, { actividad: tarea.actividad, fecha_programada: tarea.fecha_programada, ocurrencias_creadas: tareas.length })
    return reply.status(201).send({ success: true, data: { ...tarea, ocurrencias_creadas: tareas.length } })
  })

  app.patch('/hseq/cronograma/:id', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const body = request.body as any
    const actual = await db.hseq_cronograma.findFirst({ where: { id: request.params.id, deleted_at: null } })
    if (!actual) fail('No se encontró la actividad.', 404)
    const estado = body?.estado ? String(body.estado) : actual.estado
    if (!['PROGRAMADA', 'EN_EJECUCION', 'EJECUTADA', 'REPROGRAMADA', 'CANCELADA'].includes(estado)) fail('El estado de la actividad no es válido.')
    const tarea = await db.hseq_cronograma.update({ where: { id: actual.id }, data: {
      estado,
      fecha_ejecucion: estado === 'EJECUTADA' ? (body.fecha_ejecucion ? dateOnly(String(body.fecha_ejecucion)) : today()) : actual.fecha_ejecucion,
      observacion: body.observacion === undefined ? actual.observacion : (body.observacion ? String(body.observacion) : null),
    } })
    await audit('CRONOGRAMA', tarea.id, 'ACTUALIZAR', actor(request), { estado: actual.estado }, { estado: tarea.estado, observacion: tarea.observacion })
    return reply.send({ success: true, data: tarea })
  })
}
