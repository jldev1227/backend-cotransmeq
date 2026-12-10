import { hseqGestionRoutes, notificarRevision, sincronizarRevision } from './hseq-gestion.routes'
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
import { emitNotificacion, emitirAvisoConductor } from '../../sockets'
import { assertEvidencePendingReview, HseqError } from './hseq.errors'
import { FRECUENCIAS_ASIGNACION, generarPeriodosAsignacion } from './frecuencia-asignaciones'
import { validarEvidenciasAsignacion } from './hseq-assignment-scope'

const db = prisma as any
const MAX_FILE_BYTES = 50 * 1024 * 1024
const ESTADOS_VINCULO = ['POR_REVISAR', 'REQUIERE_AJUSTE', 'CUMPLE', 'NO_APLICA']
const ESTADOS_CRONOGRAMA = ['PROGRAMADA', 'EN_EJECUCION', 'EJECUTADA', 'REPROGRAMADA', 'CANCELADA']
const PERIODICIDADES = ['UNICA', 'DIARIA', 'SEMANAL', 'BIMENSUAL', 'BIMESTRAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL']
const ESTADOS_CONDUCTOR_ASIGNABLES = ['inactivo', 'suspendido', 'retirado', 'desvinculado']
const dateOnly = (value: string) => new Date(`${value}T00:00:00.000Z`)
const fechaValida = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dateOnly(value).getTime()) && dateOnly(value).toISOString().slice(0, 10) === value
const fechaHoyBogota = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())
const fechaInicioPorDefecto = (vigencia: number) => fechaHoyBogota().startsWith(`${vigencia}-`) ? fechaHoyBogota() : `${vigencia}-01-01`
const normalizarMeses = (value: unknown) => [...new Set((Array.isArray(value) ? value : []).map(Number).filter((mes) => Number.isInteger(mes) && mes >= 1 && mes <= 12))].sort((a, b) => a - b)

function fail(message: string, statusCode = 400): never {
  throw new HseqError(statusCode === 404 ? 'HSEQ_NO_ENCONTRADO' : statusCode === 422 ? 'HSEQ_INTEGRIDAD_ARCHIVO' : 'HSEQ_DATOS_INVALIDOS', message)
}

function actor(request: FastifyRequest): string {
  return String((request as any).user?.id ?? '')
}

function cleanFileName(value: unknown): string {
  const name = String(value ?? 'archivo').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f]/g, '').trim()
  return name ? name.slice(0, 255) : 'archivo'
}

function nullableNumber(value: unknown): number | null {
  if (value === '' || value === null || value === undefined) return null
  const number = Number(value)
  if (!Number.isFinite(number)) fail('El valor del indicador debe ser numérico.')
  return number
}

function calculate(indicador: any, numerador: number | null, denominador: number | null) {
  if (numerador === null) return null
  if (indicador.formula === 'valor') return numerador
  if (indicador.formula === 'ratio' || indicador.formula === 'porcentaje') {
    return denominador ? (numerador / denominador) * 100 : null
  }
  return denominador ? numerador / denominador : null
}

async function audit(entidad: string, entidadId: string, accion: string, actorId: string, antes?: unknown, despues?: unknown) {
  await db.hseq_auditoria.create({
    data: { entidad, entidad_id: entidadId, accion, actor_id: actorId || null, antes: antes ?? undefined, despues: despues ?? undefined },
  })
}

function generarFechas(inicio: Date, fin: Date, periodicidad: string): Date[] {
  const pasoDias: Record<string, number> = { DIARIA: 1, SEMANAL: 7 }
  const pasoMeses: Record<string, number> = { BIMENSUAL: 1, BIMESTRAL: 2, TRIMESTRAL: 3, SEMESTRAL: 6, ANUAL: 12 }
  const fechas: Date[] = []
  if (periodicidad === 'UNICA') return [inicio]
  if (pasoDias[periodicidad]) {
    for (let fecha = new Date(inicio), n = 0; fecha <= fin && n < 366; fecha.setUTCDate(fecha.getUTCDate() + pasoDias[periodicidad]), n++) fechas.push(new Date(fecha))
    return fechas
  }
  const paso = pasoMeses[periodicidad] ?? 0
  if (!paso) return [inicio]
  for (let n = 0; n < 120; n++) {
    const objetivo = inicio.getUTCMonth() + paso * n
    const anio = inicio.getUTCFullYear() + Math.floor(objetivo / 12)
    const mes = ((objetivo % 12) + 12) % 12
    const dia = Math.min(inicio.getUTCDate(), new Date(Date.UTC(anio, mes + 1, 0)).getUTCDate())
    const fecha = new Date(Date.UTC(anio, mes, dia))
    if (fecha > fin) break
    fechas.push(fecha)
  }
  return fechas
}

export async function hseqRoutes(app: FastifyInstance) {
  await hseqGestionRoutes(app)

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HseqError) return reply.status(error.statusCode).send({ success: false, code: error.code, message: error.message })
    app.log.error({ err: error }, 'Error inesperado en el Centro de evidencias')
    return reply.status(500).send({ success: false, code: 'HSEQ_ERROR_INTERNO', message: 'No fue posible procesar la solicitud HSEQ.' })
  })
  app.addHook('onRequest', authMiddleware)
  const leer = requirePermission('plan-trabajo', 'limited')
  const escribir = requirePermission('plan-trabajo', 'full')
  const cargar = requirePermission('plan-trabajo', 'limited')

  app.get('/hseq/generalidades', { preHandler: leer }, async (_request, reply) => {
    const perfil = await db.hseq_generalidades.upsert({ where: { id: 'empresa' }, create: { id: 'empresa' }, update: {} })
    return reply.send({ success: true, data: perfil })
  })

  app.put('/hseq/generalidades', { preHandler: escribir }, async (request, reply) => {
    const userId = actor(request)
    const actual = await db.hseq_generalidades.findUnique({ where: { id: 'empresa' } })
    const datos = (request.body as any)?.datos
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) fail('Envía las generalidades como un objeto.')
    const perfil = await db.hseq_generalidades.upsert({
      where: { id: 'empresa' },
      create: { id: 'empresa', datos, actualizado_por_id: userId },
      update: { datos, actualizado_por_id: userId },
    })
    await audit('GENERALIDADES', 'empresa', 'ACTUALIZAR', userId, actual?.datos, datos)
    return reply.send({ success: true, data: perfil })
  })

  app.get('/hseq/sedes', { preHandler: leer }, async (_request, reply) => {
    const sedes = await db.hseq_sede.findMany({ where: { activa: true }, orderBy: [{ nombre: 'asc' }] })
    return reply.send({ success: true, data: sedes })
  })

  app.post('/hseq/sedes', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const nombre = String(body?.nombre ?? '').trim()
    if (!nombre) fail('Escribe el nombre de la sede.')
    const sede = await db.hseq_sede.create({ data: {
      nombre, codigo: body.codigo ? String(body.codigo).trim().slice(0, 40) : null,
      direccion: body.direccion ? String(body.direccion).trim().slice(0, 300) : null,
      ciudad: body.ciudad ? String(body.ciudad).trim().slice(0, 120) : null,
      departamento: body.departamento ? String(body.departamento).trim().slice(0, 120) : null,
    } })
    await audit('SEDE', sede.id, 'CREAR', actor(request), undefined, { nombre: sede.nombre })
    return reply.status(201).send({ success: true, data: sede })
  })

  app.get('/hseq/responsables', { preHandler: leer }, async (_request, reply) => {
    const [usuarios, conductores] = await Promise.all([
      db.usuarios.findMany({ where: { activo: true }, select: { id: true, nombre: true, correo: true, telefono: true, area: true, cargo: true }, orderBy: { nombre: 'asc' }, take: 500 }),
      db.conductores.findMany({ where: { estado: { notIn: ESTADOS_CONDUCTOR_ASIGNABLES }, deleted_at: null }, select: { id: true, nombre: true, apellido: true, email: true, telefono: true, sede_trabajo: true }, orderBy: [{ nombre: 'asc' }, { apellido: 'asc' }], take: 1000 }),
    ])
    return reply.send({ success: true, data: { usuarios, conductores } })
  })

  app.get('/hseq/requisitos', { preHandler: leer }, async (request, reply) => {
    const query = request.query as any
    const where: any = { activo: query.incluirInactivos === 'true' ? undefined : true }
    if (query.elemento) where.elemento = String(query.elemento)
    if (query.q) where.OR = ['codigo', 'numeral', 'nombre', 'descripcion'].map((field) => ({ [field]: { contains: String(query.q), mode: 'insensitive' } }))
    const requisitos = await db.hseq_requisito.findMany({
      where, include: { items: { where: { activo: true }, orderBy: [{ orden: 'asc' }, { nombre: 'asc' }] }, normas: { include: { norma: true } } },
      orderBy: [{ elemento: 'asc' }, { numeral: 'asc' }, { codigo: 'asc' }],
    })
    return reply.send({ success: true, data: requisitos })
  })

  app.post('/hseq/requisitos', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const nombre = String(body?.nombre ?? '').trim()
    if (!nombre) fail('El requisito necesita un nombre.')
    const codigo = String(body.codigo ?? `CUSTOM-${randomUUID()}`).trim().slice(0, 100)
    const expected = Array.isArray(body.items) ? body.items : Array.isArray(body.evidencias_esperadas) ? body.evidencias_esperadas.map((nombre: string) => ({ nombre })) : []
    const referenciasNorma = new Map<string, string>(Object.entries(body.normas && typeof body.normas === 'object' && !Array.isArray(body.normas) ? body.normas : {})
      .map(([codigo, referencia]) => [codigo.trim(), String(referencia ?? '').trim()] as [string, string])
      .filter(([codigo, referencia]) => Boolean(codigo && referencia)))
    const normaCodes = [...referenciasNorma.keys()]
    if (normaCodes.length && await db.hseq_norma.count({ where: { codigo: { in: normaCodes }, activa: true } }) !== normaCodes.length) fail('Una norma seleccionada no está disponible.')
    const requisito = await db.hseq_requisito.create({
      data: {
        codigo, nombre, elemento: body.elemento ? String(body.elemento).slice(0, 100) : null,
        numeral: body.numeral ? String(body.numeral).slice(0, 120) : null,
        descripcion: body.descripcion ? String(body.descripcion) : null,
        tipo_evidencia: body.tipo_evidencia ? String(body.tipo_evidencia).slice(0, 100) : null,
        frecuencia: body.frecuencia ? String(body.frecuencia).slice(0, 100) : null,
        personalizado: true, creado_por_id: actor(request),
        items: { create: expected.map((item: any, orden: number) => ({ nombre: String(item.nombre ?? item).trim(), tipo_evidencia: item.tipo_evidencia ?? body.tipo_evidencia ?? null, orden })).filter((item: any) => item.nombre) },
        normas: { create: [...referenciasNorma].map(([norma_codigo, referencia]) => ({ norma_codigo, referencia })) },
      }, include: { items: { orderBy: { orden: 'asc' } }, normas: { include: { norma: true } } },
    })
    await audit('REQUISITO', requisito.id, 'CREAR', actor(request), undefined, { codigo, nombre })
    return reply.status(201).send({ success: true, data: requisito })
  })

  app.patch('/hseq/requisitos/:id', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const body = request.body as any
    const requisito = await db.$transaction(async (tx: any) => {
      const actual = await tx.hseq_requisito.findUnique({
        where: { id: request.params.id },
        include: { items: true, normas: true },
      })
      if (!actual) fail('No se encontró el requisito.', 404)

      const nombre = body?.nombre === undefined ? actual.nombre : String(body.nombre).trim()
      if (!nombre) fail('El requisito necesita un nombre.')
      const updated = await tx.hseq_requisito.update({
        where: { id: actual.id },
        data: {
          elemento: body?.elemento === undefined ? actual.elemento : (String(body.elemento).trim().slice(0, 100) || null),
          numeral: body?.numeral === undefined ? actual.numeral : (String(body.numeral).trim().slice(0, 120) || null),
          nombre,
          descripcion: body?.descripcion === undefined ? actual.descripcion : (String(body.descripcion).trim() || null),
          tipo_evidencia: body?.tipo_evidencia === undefined ? actual.tipo_evidencia : (String(body.tipo_evidencia).trim().slice(0, 100) || null),
          frecuencia: body?.frecuencia === undefined ? actual.frecuencia : (String(body.frecuencia).trim().slice(0, 100) || null),
          activo: body?.activo === undefined ? actual.activo : Boolean(body.activo),
        },
      })

      if (Array.isArray(body?.items)) {
        const expected = body.items.map((item: any, orden: number) => ({
          id: item && typeof item === 'object' ? String(item.id ?? '') : '',
          nombre: String(item && typeof item === 'object' ? item.nombre ?? '' : item ?? '').trim(),
          tipo_evidencia: String(item && typeof item === 'object' ? item.tipo_evidencia ?? body.tipo_evidencia ?? '' : body.tipo_evidencia ?? '').trim().slice(0, 100) || null,
          orden,
        })).filter((item: any) => item.nombre)
        if (!expected.length) fail('Agrega al menos una evidencia esperada.')
        const names = expected.map((item: any) => item.nombre.toLocaleLowerCase('es'))
        if (new Set(names).size !== names.length) fail('No repitas evidencias esperadas en el mismo requisito.')

        const existing = actual.items as any[]
        const usados = new Set<string>()
        const conservar: Array<{ item: any; id: string }> = []
        const crear: any[] = []
        for (const item of expected) {
          let match: any
          if (item.id) {
            match = existing.find((row) => row.id === item.id)
            if (!match) fail('Una evidencia no pertenece al requisito seleccionado.')
          } else {
            match = existing.find((row) => !usados.has(row.id) && row.nombre === item.nombre)
          }
          if (match) {
            usados.add(match.id)
            conservar.push({ item, id: match.id })
          } else crear.push(item)
        }

        await tx.hseq_requisito_item.updateMany({
          where: { requisito_id: updated.id, id: { notIn: [...usados] } },
          data: { activo: false },
        })
        for (const { item, id } of conservar) {
          await tx.hseq_requisito_item.update({
            where: { id },
            data: { nombre: item.nombre, tipo_evidencia: item.tipo_evidencia, orden: item.orden, activo: true },
          })
        }
        if (crear.length) {
          await tx.hseq_requisito_item.createMany({
            data: crear.map((item: any) => ({ requisito_id: updated.id, nombre: item.nombre, tipo_evidencia: item.tipo_evidencia, orden: item.orden })),
          })
        }
      }

      if (body?.normas !== undefined || Array.isArray(body?.norma_codigos)) {
        const referencias = new Map<string, string>()
        if (Array.isArray(body?.norma_codigos)) {
          for (const codigo of body.norma_codigos) referencias.set(String(codigo).trim(), '')
        } else if (body.normas && typeof body.normas === 'object' && !Array.isArray(body.normas)) {
          for (const [codigo, referencia] of Object.entries(body.normas)) referencias.set(String(codigo).trim(), String(referencia ?? '').trim())
        }
        for (const [codigo, referencia] of [...referencias]) if (!codigo) referencias.delete(codigo)
        const codigos = [...referencias.keys()]
        if (codigos.length && await tx.hseq_norma.count({ where: { codigo: { in: codigos }, activa: true } }) !== codigos.length) fail('Una norma seleccionada no está disponible.')
        await tx.hseq_requisito_norma.deleteMany({ where: { requisito_id: updated.id } })
        if (codigos.length) {
          await tx.hseq_requisito_norma.createMany({
            data: codigos.map((norma_codigo) => ({ requisito_id: updated.id, norma_codigo, referencia: referencias.get(norma_codigo) || null })),
          })
        }
      }

      const result = await tx.hseq_requisito.findUnique({
        where: { id: updated.id },
        include: { items: { where: { activo: true }, orderBy: [{ orden: 'asc' }, { nombre: 'asc' }] }, normas: { include: { norma: true } } },
      })
      await tx.hseq_auditoria.create({
        data: { entidad: 'REQUISITO', entidad_id: updated.id, accion: 'ACTUALIZAR', actor_id: actor(request) || null, antes: actual, despues: result },
      })
      return result
    })
    return reply.send({ success: true, data: requisito })
  })

  app.get('/hseq/evidencias', { preHandler: leer }, async (request, reply) => {
    const query = request.query as any
    const vigencia = Number(query.vigencia) || new Date().getFullYear()
    const where: any = { vigencia, deleted_at: null }
    if (query.estado && query.estado !== 'TODAS') where.estado = String(query.estado)
    if (query.q) where.OR = [{ actividad: { contains: String(query.q), mode: 'insensitive' } }, { descripcion: { contains: String(query.q), mode: 'insensitive' } }]
    if (query.requisito_id) where.requisitos = { some: { requisito_id: String(query.requisito_id) } }
    const evidencias = await db.hseq_evidencia.findMany({
      where,
      include: {
        requisitos: { include: { requisito: { select: { codigo: true, nombre: true, elemento: true, numeral: true } }, item: true } },
        sedes: { include: { sede: true } },
        archivos: { where: { estado: 'VERIFICADO' }, orderBy: { created_at: 'asc' } },
      },
      orderBy: [{ fecha_ejecucion: 'desc' }, { created_at: 'desc' }], take: 1000,
    })
    return reply.send({ success: true, data: evidencias })
  })

  app.post('/hseq/evidencias', { preHandler: cargar }, async (request, reply) => {
    const body = request.body as any
    const actividad = String(body?.actividad ?? '').trim()
    const vigencia = Number(body?.vigencia)
    if (!actividad || !Number.isInteger(vigencia) || vigencia < 2000 || vigencia > 2200) fail('Indica una actividad y una vigencia válida.')
    const fechaEjecucion = body.fecha_ejecucion ? String(body.fecha_ejecucion) : null
    if (fechaEjecucion && !fechaValida(fechaEjecucion)) fail('La fecha de ejecución no es válida.')
    const sedes = [...new Set((Array.isArray(body.sede_ids) ? body.sede_ids : []).map(String))]
    if (sedes.length && await db.hseq_sede.count({ where: { id: { in: sedes }, activa: true } }) !== sedes.length) fail('Una de las sedes seleccionadas ya no está disponible.')
    const links = Array.isArray(body.vinculos) ? body.vinculos : (Array.isArray(body.requisito_ids) ? body.requisito_ids.map((requisito_id: string) => ({ requisito_id })) : [])
    const normalizedLinks: Array<{ requisito_id: string; item_id: string | null }> = []
    for (const link of links) {
      const requisitoId = String(link.requisito_id ?? '')
      const itemIds = [...new Set((Array.isArray(link.item_ids) ? link.item_ids : link.item_id ? [link.item_id] : []).map(String))]
      const requisito = await db.hseq_requisito.findFirst({ where: { id: requisitoId, activo: true }, include: { items: { where: { id: { in: itemIds }, activo: true }, select: { id: true } } } })
      if (!requisito) fail('Uno de los requisitos seleccionados no está disponible.')
      if (requisito.items.length !== itemIds.length) fail('Uno de los ítems esperados no pertenece al requisito seleccionado.')
      if (!itemIds.length) normalizedLinks.push({ requisito_id: requisitoId, item_id: null })
      else for (const item_id of itemIds) normalizedLinks.push({ requisito_id: requisitoId, item_id: String(item_id) })
    }
    const evidencia = await db.hseq_evidencia.create({
      data: {
        vigencia, actividad, fecha_ejecucion: fechaEjecucion ? dateOnly(fechaEjecucion) : null,
        tipo_evidencia: body.tipo_evidencia ? String(body.tipo_evidencia).slice(0, 100) : null,
        responsable: body.responsable ? String(body.responsable).slice(0, 255) : null,
        codigo_formato: body.codigo_formato ? String(body.codigo_formato).slice(0, 100) : null,
        descripcion: body.descripcion ? String(body.descripcion) : null,
        ubicacion: body.ubicacion ? String(body.ubicacion) : null,
        datos_indicador: body.datos_indicador && typeof body.datos_indicador === 'object' ? body.datos_indicador : undefined,
        creado_por_id: actor(request),
      },
    })
    await db.$transaction([
      ...(normalizedLinks.length ? [db.hseq_evidencia_requisito.createMany({ data: normalizedLinks.map((link) => ({ evidencia_id: evidencia.id, ...link })) })] : []),
      ...(sedes.length ? [db.hseq_evidencia_sede.createMany({ data: sedes.map((sede_id: string) => ({ evidencia_id: evidencia.id, sede_id })) })] : []),
    ])
    await audit('EVIDENCIA', evidencia.id, 'CREAR', actor(request), undefined, { actividad, vigencia, vinculos: normalizedLinks.length, sedes })
    return reply.status(201).send({ success: true, data: evidencia })
  })

  app.post('/hseq/evidencias/:id/archivos/presign', { preHandler: cargar }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const body = request.body as any
    const name = cleanFileName(body?.nombre_archivo)
    const size = Number(body?.tamano_bytes)
    const rawMime = String(body?.mime_type || 'application/octet-stream').trim()
    const mime = /^[\w.+-]+\/[\w.+-]+(?:\s*;[^\r\n]*)?$/i.test(rawMime) ? rawMime.slice(0, 255) : 'application/octet-stream'
    const checksumHex = String(body?.checksum_sha256 ?? '').toLowerCase()
    if (!Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES) fail('Cada archivo debe pesar entre 1 byte y 50 MB.')
    if (!/^[0-9a-f]{64}$/.test(checksumHex)) fail('El SHA-256 del archivo no es válido.')
    const evidencia = await db.hseq_evidencia.findFirst({ where: { id: request.params.id, deleted_at: null }, select: { id: true, creado_por_id: true, estado: true } })
    if (!evidencia) fail('No se encontró la evidencia.', 404)
    assertEvidencePendingReview(evidencia)
    if ((request as any).accessLevel === 'limited' && evidencia.creado_por_id !== actor(request)) fail('Solo puedes adjuntar archivos a evidencias que hayas creado.', 403)
    const id = randomUUID()
    const key = `hseq/${evidencia.id}/${id}`
    const checksumBase64 = sha256HexToBase64(checksumHex)
    const url = await getS3UploadUrl(key, mime, size, checksumBase64)
    const archivo = await db.hseq_evidencia_archivo.create({
      data: { id, evidencia_id: evidencia.id, s3_key: key, nombre_archivo: name, mime_type: mime, tamano_bytes: size, checksum_sha256: checksumHex, ubicacion: body.ubicacion ? String(body.ubicacion) : null },
    })
    return reply.send({ success: true, data: { archivo_id: archivo.id, url, headers: { 'Content-Type': mime, 'x-amz-checksum-sha256': checksumBase64 } } })
  })

  app.post('/hseq/archivos/:id/confirmar', { preHandler: cargar }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const archivo = await db.hseq_evidencia_archivo.findUnique({ where: { id: request.params.id }, include: { evidencia: { select: { estado: true, creado_por_id: true } } } })
    if (!archivo) fail('No se encontró el archivo.', 404)
    if ((request as any).accessLevel === 'limited' && archivo.evidencia?.creado_por_id !== actor(request)) fail('Solo puedes completar archivos de evidencias que hayas creado.', 403)
    if (archivo.estado === 'VERIFICADO') {
      const { evidencia: _evidencia, ...existente } = archivo
      return reply.send({ success: true, data: existente })
    }
    assertEvidencePendingReview(archivo.evidencia)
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
    await audit('EVIDENCIA', archivo.evidencia_id, 'ADJUNTAR_ARCHIVO', actor(request), undefined, { nombre_archivo: archivo.nombre_archivo, tamano_bytes: archivo.tamano_bytes })
    return reply.send({ success: true, data: confirmado })
  })

  app.get('/hseq/archivos/:id/descargar', { preHandler: leer }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const archivo = await db.hseq_evidencia_archivo.findFirst({ where: { id: request.params.id, estado: 'VERIFICADO', evidencia: { deleted_at: null } } })
    if (!archivo) fail('No se encontró el archivo.', 404)
    return reply.send({ success: true, data: { url: await getS3DownloadUrl(archivo.s3_key, archivo.nombre_archivo) } })
  })

  app.patch('/hseq/evidencias/:id/vinculos/:linkId', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string; linkId: string } }>, reply) => {
    const body = request.body as any
    const veredicto = String(body.veredicto ?? '')
    if (!ESTADOS_VINCULO.includes(veredicto)) fail('El veredicto de ese ítem no es válido.')
    const link = await db.hseq_evidencia_requisito.findFirst({ where: { id: request.params.linkId, evidencia_id: request.params.id } })
    if (!link) fail('No se encontró la relación de evidencia con el requisito.', 404)
    if (veredicto === 'REQUIERE_AJUSTE' && !String(body.observacion ?? '').trim()) fail('Escribe el motivo de la solicitud de ajuste.')
    const updated = await db.$transaction(async (tx: any) => {
      const row = await tx.hseq_evidencia_requisito.update({ where: { id: link.id }, data: { veredicto, observacion: body.observacion || null, revisado_por_id: actor(request), revisado_at: new Date() } })
      const links = await tx.hseq_evidencia_requisito.findMany({ where: { evidencia_id: link.evidencia_id } })
      const estado = links.some((item: any) => item.veredicto === 'REQUIERE_AJUSTE') ? 'REQUIERE_AJUSTE' : links.every((item: any) => ['CUMPLE','NO_APLICA'].includes(item.veredicto)) ? 'APROBADA' : 'CARGADA'
      const motivo = links.filter((item: any) => item.veredicto === 'REQUIERE_AJUSTE').map((item: any) => item.observacion).filter(Boolean).join('; ') || body.observacion || null
      await sincronizarRevision(tx, link.evidencia_id, estado, motivo, actor(request), false)
      await tx.hseq_auditoria.create({ data: { entidad: 'EVIDENCIA', entidad_id: link.evidencia_id, accion: 'VEREDICTO_ITEM', actor_id: actor(request), antes: { veredicto: link.veredicto }, despues: { veredicto, observacion: row.observacion } } })
      return row
    })
    await notificarRevision(link.evidencia_id)
    return reply.send({ success: true, data: updated })
  })

  app.patch('/hseq/evidencias/:id/revision', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const body = request.body as any
    const estado = String(body?.estado ?? '')
    if (!['APROBADA', 'REQUIERE_AJUSTE'].includes(estado)) fail('Selecciona aprobar o solicitar ajustes.')
    const actual = await db.hseq_evidencia.findFirst({ where: { id: request.params.id, deleted_at: null } })
    if (!actual) fail('No se encontró la evidencia.', 404)
    await db.$transaction(async (tx: any) => sincronizarRevision(tx, actual.id, estado, body.observacion || null, actor(request)))
    const actualizada = await db.hseq_evidencia.findUnique({ where: { id: actual.id } })
    await notificarRevision(actual.id)
    await audit('EVIDENCIA', actual.id, 'REVISAR', actor(request), { estado: actual.estado }, { estado, observacion: actualizada.observacion_revision })
    return reply.send({ success: true, data: actualizada })
  })

  app.get('/hseq/indicadores', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const indicadores = await db.hseq_indicador.findMany({
      where: { activo: true }, orderBy: [{ programa: 'asc' }, { codigo: 'asc' }],
      include: { valores: { where: { vigencia }, include: { evidencias: { include: { evidencia: { select: { id: true, actividad: true, estado: true } } } } }, orderBy: { mes: 'asc' } } },
    })
    return reply.send({ success: true, data: indicadores.map((item: any) => ({ ...item, meta: item.meta === null ? null : Number(item.meta), valores: item.valores.map((value: any) => ({ ...value, numerador: value.numerador === null ? null : Number(value.numerador), denominador: value.denominador === null ? null : Number(value.denominador), resultado: value.resultado === null ? null : Number(value.resultado), meta_aplicada: value.meta_aplicada === null ? null : Number(value.meta_aplicada) })) })) })
  })

  app.put('/hseq/indicadores/:codigo/valores/:vigencia/:mes', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { codigo: string; vigencia: string; mes: string } }>, reply) => {
    const body = request.body as any
    const vigencia = Number(request.params.vigencia)
    const mes = Number(request.params.mes)
    if (!Number.isInteger(vigencia) || mes < 1 || mes > 12 || !Number.isInteger(mes)) fail('El periodo del indicador no es válido.')
    const estado = String(body?.estado ?? 'REGISTRADO')
    if (!['REGISTRADO', 'NO_APLICA', 'PENDIENTE'].includes(estado)) fail('El estado del indicador no es válido.')
    const indicador = await db.hseq_indicador.findUnique({ where: { codigo: request.params.codigo } })
    if (!indicador) fail('No se encontró el indicador.', 404)
    const numerador = nullableNumber(body.numerador)
    const denominador = nullableNumber(body.denominador)
    const evidenciaIds = Array.isArray(body.evidencia_ids) ? [...new Set(body.evidencia_ids.map(String))] : []
    if (evidenciaIds.length && await db.hseq_evidencia.count({ where: { id: { in: evidenciaIds }, deleted_at: null } }) !== evidenciaIds.length) fail('Una de las evidencias relacionadas no está disponible.')
    const valor = await db.$transaction(async (tx: any) => {
      const saved = await tx.hseq_indicador_valor.upsert({
        where: { indicador_codigo_vigencia_mes: { indicador_codigo: indicador.codigo, vigencia, mes } },
        create: { indicador_codigo: indicador.codigo, vigencia, mes, numerador, denominador, meta_aplicada: Number(indicador.meta ?? 0) || null, resultado: calculate(indicador, numerador, denominador), estado, observacion: body.observacion ? String(body.observacion) : null, actualizado_por_id: actor(request) },
        update: { numerador, denominador, meta_aplicada: Number(indicador.meta ?? 0) || null, resultado: calculate(indicador, numerador, denominador), estado, observacion: body.observacion ? String(body.observacion) : null, actualizado_por_id: actor(request) },
      })
      await tx.hseq_indicador_valor_evidencia.deleteMany({ where: { valor_id: saved.id } })
      if (evidenciaIds.length) await tx.hseq_indicador_valor_evidencia.createMany({ data: evidenciaIds.map((evidencia_id: string) => ({ valor_id: saved.id, evidencia_id })) })
      return saved
    })
    await audit('INDICADOR', `${indicador.codigo}:${vigencia}:${mes}`, 'ACTUALIZAR', actor(request), undefined, { numerador, denominador, estado, evidencia_ids: evidenciaIds })
    return reply.send({ success: true, data: valor })
  })

  app.get('/hseq/cronograma', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const mes = Number((request.query as any)?.mes) || null
    const desde = new Date(Date.UTC(vigencia, mes ? mes - 1 : 0, 1))
    const hasta = new Date(Date.UTC(vigencia, mes ? mes : 12, 1))
    const filas = await db.hseq_cronograma.findMany({
      where: { deleted_at: null, fecha_programada: { gte: desde, lt: hasta } },
      include: { requisito: { include: { items: true } }, sedes: { include: { sede: true } }, asignaciones: true, evidencias: { include: { evidencia: { select: { id: true, actividad: true, estado: true } } } }, historial: { orderBy: { created_at: 'desc' }, take: 10 } },
      orderBy: [{ fecha_programada: 'asc' }, { created_at: 'asc' }],
    })
    return reply.send({ success: true, data: filas })
  })

  app.post('/hseq/cronograma', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const actividad = String(body?.actividad ?? '').trim()
    const date = String(body?.fecha_programada ?? '')
    const periodicidad = PERIODICIDADES.includes(body.periodicidad) ? body.periodicidad : 'UNICA'
    if (!actividad || !fechaValida(date)) fail('Indica una actividad y una fecha programada válida.')
    const inicio = dateOnly(date)
    const hastaTexto = body.repetir_hasta ? String(body.repetir_hasta) : date
    if (periodicidad !== 'UNICA' && !fechaValida(hastaTexto)) fail('Indica hasta qué fecha se repite la actividad.')
    const fin = dateOnly(hastaTexto)
    if (fin < inicio) fail('La fecha final debe ser posterior al inicio.')
    const fechas = generarFechas(inicio, fin, periodicidad)
    if (!fechas.length || fechas.length > 366) fail('La recurrencia excede un año de actividades; reduce el intervalo.')
    const sedes = [...new Set((Array.isArray(body.sede_ids) ? body.sede_ids : []).map(String))]
    if (sedes.length && await db.hseq_sede.count({ where: { id: { in: sedes }, activa: true } }) !== sedes.length) fail('Una de las sedes seleccionadas no está disponible.')
    const assignees = Array.isArray(body.asignaciones) ? body.asignaciones.filter((item: any) => item?.destinatario_id) : []
    const normalized = assignees.map((item: any) => ({ destinatario_tipo: item.destinatario_tipo === 'CONDUCTOR' ? 'CONDUCTOR' : 'ADMIN', destinatario_id: String(item.destinatario_id), rol: item.rol === 'COLABORADOR' ? 'COLABORADOR' : 'RESPONSABLE' }))
    const adminIds = [...new Set([...normalized.filter((a: any) => a.destinatario_tipo === 'ADMIN').map((a: any) => a.destinatario_id), ...(body.responsable_usuario_id ? [String(body.responsable_usuario_id)] : [])])]
    const driverIds = [...new Set(normalized.filter((a: any) => a.destinatario_tipo === 'CONDUCTOR').map((a: any) => a.destinatario_id))]
    const [usersCount, driversCount] = await Promise.all([
      adminIds.length ? db.usuarios.count({ where: { id: { in: adminIds }, activo: true } }) : 0,
      driverIds.length ? db.conductores.count({ where: { id: { in: driverIds }, estado: 'activo', deleted_at: null } }) : 0,
    ])
    if (usersCount !== adminIds.length || driversCount !== driverIds.length) fail('Una persona asignada ya no está activa o no existe.')
    const tareas = await db.$transaction(fechas.map((fecha) => db.hseq_cronograma.create({
      data: {
        actividad, programa: body.programa ? String(body.programa).slice(0, 255) : null,
        requisito_id: body.requisito_id || null, periodicidad, fecha_programada: fecha,
        repetir_hasta: periodicidad === 'UNICA' ? null : fin,
        responsable_usuario_id: body.responsable_usuario_id || null,
        responsable: body.responsable ? String(body.responsable).slice(0, 255) : null,
        sede: body.sede ? String(body.sede).slice(0, 120) : null,
        observacion: body.observacion ? String(body.observacion) : null,
        creado_por_id: actor(request),
        sedes: { create: sedes.map((sede_id: string) => ({ sede_id })) },
        asignaciones: { create: normalized },
        historial: { create: { estado: 'PROGRAMADA', fecha_programada: fecha, actor_id: actor(request), observacion: 'Actividad creada' } },
      }, include: { requisito: true, sedes: { include: { sede: true } }, asignaciones: true },
    })))
    const usuarioIds = [...new Set([...adminIds, ...(body.responsable_usuario_id ? [String(body.responsable_usuario_id)] : [])])]
    const tarea = tareas[0]
    for (const usuarioId of usuarioIds) {
      const notification = await db.notificacion.create({ data: { usuario_id: usuarioId, tipo: 'GENERAL', titulo: 'Actividad HSEQ/PESV asignada', mensaje: `${tarea.actividad} · ${date}`, referencia_id: tarea.id, referencia_tipo: 'HSEQ_CRONOGRAMA' } })
      emitNotificacion(notification)
    }
    await audit('CRONOGRAMA', tarea.id, 'CREAR', actor(request), undefined, { actividad, periodicidad, fechas: fechas.length })
    return reply.status(201).send({ success: true, data: { ...tarea, ocurrencias_creadas: tareas.length } })
  })

  app.patch('/hseq/cronograma/:id', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const body = request.body as any
    const actual = await db.hseq_cronograma.findFirst({ where: { id: request.params.id, deleted_at: null } })
    if (!actual) fail('No se encontró la actividad.', 404)
    const estado = body?.estado ? String(body.estado) : actual.estado
    if (!ESTADOS_CRONOGRAMA.includes(estado)) fail('El estado de la actividad no es válido.')
    const nuevaFecha = body.nueva_fecha ? String(body.nueva_fecha) : null
    if (nuevaFecha && !fechaValida(nuevaFecha)) fail('La nueva fecha no es válida.')
    const fechaEjecucion = body.fecha_ejecucion ? String(body.fecha_ejecucion) : estado === 'EJECUTADA' ? new Date().toISOString().slice(0, 10) : null
    if (fechaEjecucion && !fechaValida(fechaEjecucion)) fail('La fecha de ejecución no es válida.')
    const updated = await db.hseq_cronograma.update({ where: { id: actual.id }, data: {
      estado,
      fecha_programada: estado === 'REPROGRAMADA' && nuevaFecha ? dateOnly(nuevaFecha) : actual.fecha_programada,
      nueva_fecha: estado === 'REPROGRAMADA' ? (nuevaFecha ? dateOnly(nuevaFecha) : actual.nueva_fecha) : null,
      fecha_ejecucion: estado === 'EJECUTADA' ? dateOnly(fechaEjecucion!) : actual.fecha_ejecucion,
      observacion: body.observacion === undefined ? actual.observacion : body.observacion ? String(body.observacion) : null,
    } })
    await db.hseq_cronograma_historial.create({ data: { cronograma_id: updated.id, estado: updated.estado, fecha_programada: updated.fecha_programada, fecha_ejecucion: updated.fecha_ejecucion, nueva_fecha: updated.nueva_fecha, observacion: updated.observacion, actor_id: actor(request) } })
    await audit('CRONOGRAMA', updated.id, 'ACTUALIZAR', actor(request), { estado: actual.estado, fecha_programada: actual.fecha_programada }, { estado: updated.estado, fecha_programada: updated.fecha_programada, fecha_ejecucion: updated.fecha_ejecucion, nueva_fecha: updated.nueva_fecha })
    return reply.send({ success: true, data: updated })
  })

  app.get('/hseq/asignaciones/sugerencias', { preHandler: leer }, async (_request, reply) => {
    const [asignaciones, evidencias] = await Promise.all([
      db.hseq_asignacion.findMany({ where: { deleted_at: null }, select: { documento: true, codigo_formato: true, solicitante: true }, orderBy: { created_at: 'desc' }, take: 500 }),
      db.hseq_evidencia.findMany({ where: { deleted_at: null }, select: { responsable: true, codigo_formato: true }, orderBy: { created_at: 'desc' }, take: 500 }),
    ])
    const values = (items: any[], key: string) => [...new Set(items.map((item) => String(item[key] ?? '').trim()).filter(Boolean))]
    return reply.send({ success: true, data: { documentos: values(asignaciones, 'documento'), formatos: values(asignaciones, 'codigo_formato'), solicitantes: values(asignaciones, 'solicitante'), responsables: values(evidencias, 'responsable'), codigosFormato: values(evidencias, 'codigo_formato') } })
  })

  app.get('/hseq/asignaciones', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const filas = await db.hseq_asignacion.findMany({
      where: { vigencia, deleted_at: null }, include: {
        requisito: { include: { items: { where: { activo: true }, orderBy: { orden: 'asc' } } } },
        requisitos: { include: { requisito: { select: { id: true, codigo: true, nombre: true } }, items: { include: { item: true } } } },
        cronograma: true,
        destinatarios: {
          include: {
            sede: true,
            seguimientos: {
              where: { archivado_at: null },
              include: {
                evidencia: {
                  select: {
                    id: true,
                    actividad: true,
                    estado: true,
                    archivos: {
                      where: { estado: 'VERIFICADO' },
                      select: { id: true, nombre_archivo: true },
                      orderBy: { created_at: 'asc' },
                    },
                  },
                },
              },
              orderBy: [{ vigencia: 'asc' }, { periodo_numero: 'asc' }],
            },
          },
        },
      }, orderBy: [{ fecha_limite: 'asc' }, { created_at: 'desc' }],
    })
    const visibles = filas.map((asignacion: any) => {
      const inicio = asignacion.fecha_inicio instanceof Date ? asignacion.fecha_inicio.toISOString().slice(0, 10) : String(asignacion.fecha_inicio ?? '').slice(0, 10)
      return { ...asignacion, destinatarios: asignacion.destinatarios.map((recipient: any) => ({
        ...recipient,
        seguimientos: recipient.seguimientos.filter((period: any) => {
          const hasta = period.periodo_hasta instanceof Date ? period.periodo_hasta.toISOString().slice(0, 10) : String(period.periodo_hasta ?? '').slice(0, 10)
          return !inicio || !hasta || hasta >= inicio
        }),
      })) }
    })
    return reply.send({ success: true, data: visibles })
  })

  app.post('/hseq/asignaciones', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const actividad = String(body?.actividad ?? '').trim()
    const documento = String(body?.documento ?? body?.documento_requerido ?? '').trim()
    const vigencia = Number(body?.vigencia) || new Date().getFullYear()
    if (!actividad || !documento || !Number.isInteger(vigencia)) fail('Completa la actividad, el documento solicitado y la vigencia.')
    if (vigencia < 2000 || vigencia > 2200) fail('La vigencia debe estar entre 2000 y 2200.')
    const fechaInicio = body.fecha_inicio == null || String(body.fecha_inicio).trim() === '' ? fechaInicioPorDefecto(vigencia) : String(body.fecha_inicio)
    if (!fechaValida(fechaInicio) || Number(fechaInicio.slice(0, 4)) !== vigencia) fail('La fecha de inicio debe ser válida y pertenecer a la vigencia seleccionada.')
    const fecha = body.fecha_limite ? String(body.fecha_limite) : null
    if (fecha && !fechaValida(fecha)) fail('La fecha límite no es válida.')
    const requisitoIds = [...new Set((Array.isArray(body.requisito_ids) ? body.requisito_ids : body.requisito_id ? [body.requisito_id] : []).map(String).filter(Boolean))] as string[]
    if (!requisitoIds.length) fail('Selecciona al menos un requisito relacionado.')
    if (await db.hseq_requisito.count({ where: { id: { in: requisitoIds }, activo: true } }) !== requisitoIds.length) fail('Uno de los requisitos seleccionados ya no está activo.', 404)
    const evidenciasPorRequisito = await validarEvidenciasAsignacion(db, body.requisito_items, requisitoIds, fail)
    const frecuencia = String(body.frecuencia ?? 'MENSUAL')
    if (!FRECUENCIAS_ASIGNACION.includes(frecuencia as any)) fail('La frecuencia de la asignación no es válida.')
    const cronogramaId = body.cronograma_id ? String(body.cronograma_id) : null
    if (cronogramaId && !await db.hseq_cronograma.findFirst({ where: { id: cronogramaId, deleted_at: null }, select: { id: true } })) fail('No se encontró la actividad del cronograma.', 404)
    const sedesIds = [...new Set((Array.isArray(body.sede_ids) ? body.sede_ids : []).map(String))]
    if (sedesIds.length && await db.hseq_sede.count({ where: { id: { in: sedesIds }, activa: true } }) !== sedesIds.length) fail('Una sede seleccionada ya no está activa.')
    const destinatarios = Array.isArray(body.destinatarios) ? body.destinatarios : []
    if (!destinatarios.length) fail('Agrega al menos una persona responsable.')
    const idsUsuarios = [...new Set(destinatarios.filter((r: any) => r.tipo !== 'CONDUCTOR').map((r: any) => String(r.id)))]
    const idsConductores = [...new Set(destinatarios.filter((r: any) => r.tipo === 'CONDUCTOR').map((r: any) => String(r.id)))]
    const [usuariosCount, conductoresCount] = await Promise.all([
      idsUsuarios.length ? db.usuarios.count({ where: { id: { in: idsUsuarios }, activo: true } }) : 0,
      idsConductores.length ? db.conductores.count({ where: { id: { in: idsConductores }, estado: { notIn: ESTADOS_CONDUCTOR_ASIGNABLES }, deleted_at: null } }) : 0,
    ])
    if (usuariosCount !== idsUsuarios.length || conductoresCount !== idsConductores.length) fail('Una persona seleccionada ya no está activa o no existe.')
    const sedesPorDestinatario = (recipient: any) => Array.isArray(recipient.sede_ids) ? recipient.sede_ids.map(String) : recipient.sede_id ? [String(recipient.sede_id)] : sedesIds
    const meses = normalizarMeses(body.meses)
    const periodos = meses.length && !body.frecuencia
      ? meses.map((month, index) => ({ periodo_numero: index + 1, periodo_nombre: new Date(Date.UTC(vigencia, month - 1, 1)).toLocaleDateString('es-CO', { month: 'long', timeZone: 'UTC' }) + ` ${vigencia}`, periodo_desde: `${vigencia}-${String(month).padStart(2, '0')}-01`, periodo_hasta: new Date(Date.UTC(vigencia, month, 0)).toISOString().slice(0, 10), mes: month })).filter((periodo) => periodo.periodo_hasta >= fechaInicio).map((periodo, index) => ({ ...periodo, periodo_numero: index + 1, periodo_desde: periodo.periodo_desde < fechaInicio ? fechaInicio : periodo.periodo_desde }))
      : generarPeriodosAsignacion(vigencia, frecuencia as any, fechaInicio)
    const fila = await db.hseq_asignacion.create({
      data: {
        requisito_id: requisitoIds[0], requisitos: { create: requisitoIds.map((requisito_id: string) => ({ requisito_id, items: { create: (evidenciasPorRequisito[requisito_id] ?? []).map((requisito_item_id) => ({ requisito_item_id })) } })) }, cronograma_id: cronogramaId, actividad, documento, vigencia, frecuencia, fecha_inicio: dateOnly(fechaInicio),
        codigo_formato: body.codigo_formato ? String(body.codigo_formato).slice(0, 100) : null,
        fecha_limite: fecha ? dateOnly(fecha) : null,
        medio_entrega: ['CORREO', 'WHATSAPP', 'ONEDRIVE', 'FISICO', 'APLICACION_MOVIL'].includes(body.medio_entrega) ? body.medio_entrega : 'OTRO',
        instrucciones: body.instrucciones ? String(body.instrucciones) : null,
        solicitante: body.solicitante ? String(body.solicitante).slice(0, 255) : null,
        creado_por_id: actor(request),
        destinatarios: { create: destinatarios.flatMap((recipient: any) => {
          const tipo = recipient.tipo === 'CONDUCTOR' ? 'CONDUCTOR' : 'ADMIN'
          const id = String(recipient.id ?? '')
          const recipientSedes = sedesPorDestinatario(recipient)
          const targets = recipientSedes.length ? recipientSedes : [null]
          return targets.map((sede_id: string | null) => ({
            destinatario_tipo: tipo, destinatario_id: id,
            destinatario_nombre: recipient.nombre ? String(recipient.nombre).slice(0, 255) : null,
            sede_id,
            seguimientos: { create: periodos.map((periodo) => ({ ...periodo, vigencia, periodo_desde: dateOnly(periodo.periodo_desde), periodo_hasta: dateOnly(periodo.periodo_hasta), estado: 'PENDIENTE' })) },
          }))
        }) },
      }, include: { requisito: true, requisitos: { include: { requisito: true } }, destinatarios: { include: { sede: true, seguimientos: true } } },
    })
    await audit('ASIGNACION', fila.id, 'CREAR', actor(request), undefined, { actividad, documento, frecuencia, requisitos: requisitoIds, personas: fila.destinatarios.length, periodos: periodos.length })
    const destinatariosUnicos = new Map<string, any>()
    for (const recipient of fila.destinatarios as any[]) destinatariosUnicos.set(`${recipient.destinatario_tipo}:${recipient.destinatario_id}`, recipient)
    for (const recipient of destinatariosUnicos.values() as Iterable<any>) {
      try {
        const fechaEntrega = fila.fecha_limite ? ` · entrega antes de ${new Date(fila.fecha_limite).toLocaleDateString('es-CO', { timeZone: 'UTC' })}` : ''
        const mensaje = `${fila.actividad} · ${fila.documento}${fechaEntrega}`
        if (recipient.destinatario_tipo === 'CONDUCTOR') {
          const codigo = fila.codigo_formato ?? fila.id.slice(0, 8).toUpperCase()
          const datos = { type: 'HSEQ_ACTIVIDAD_ASIGNADA', assignment_id: fila.id, assignment_code: codigo, route: '/actividades', mobile_route: '/actividades' }
          const aviso = await db.conductor_notification.create({ data: { conductor_id: recipient.destinatario_id, tipo: 'HSEQ_ACTIVIDAD_ASIGNADA', titulo: 'Nueva actividad HSEQ/PESV', cuerpo: mensaje, datos } })
          emitirAvisoConductor(recipient.destinatario_id, { id: aviso.id, tipo: aviso.tipo, titulo: aviso.titulo, cuerpo: aviso.cuerpo, datos, created_at: aviso.created_at.toISOString() })
        } else {
          const notificacion = await db.notificacion.create({ data: { usuario_id: recipient.destinatario_id, tipo: 'GENERAL', titulo: 'Nueva actividad HSEQ/PESV asignada', mensaje, referencia_id: fila.id, referencia_tipo: 'HSEQ_ASIGNACION' } })
          emitNotificacion(notificacion)
        }
      } catch (error) {
        app.log.error({ err: error, assignmentId: fila.id, recipientId: recipient.destinatario_id }, 'No fue posible emitir la notificación de la asignación HSEQ/PESV')
      }
    }
    return reply.status(201).send({ success: true, data: fila })
  })

  app.patch('/hseq/asignaciones/:id/seguimientos/:seguimientoId', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string; seguimientoId: string } }>, reply) => {
    const body = request.body as any
    const estado = String(body.estado ?? '')
    if (estado === 'REQUIERE_AJUSTE' && !String(body.observacion ?? '').trim()) fail('Escribe el motivo de la solicitud de ajuste.')
    if (!['PENDIENTE', 'SOLICITADA', 'RECIBIDA', 'POR_REVISAR', 'APROBADA', 'REQUIERE_AJUSTE', 'NO_APLICA'].includes(estado)) fail('El estado de seguimiento no es válido.')
    const actual = await db.hseq_asignacion_seguimiento.findFirst({ where: { id: request.params.seguimientoId, destinatario: { asignacion_id: request.params.id } } })
    if (!actual) fail('No se encontró el periodo asignado.', 404)
    if (actual.archivado_at) fail('Este periodo fue archivado y no admite cambios.')
    const destinatarioActual = await db.hseq_asignacion_destinatario.findUnique({ where: { id: actual.destinatario_id } })
    if (destinatarioActual?.retirado_at) fail('Este destinatario fue retirado de la asignación.')
    const updated = await db.$transaction(async (tx: any) => {
      const seguimiento = await tx.hseq_asignacion_seguimiento.update({ where: { id: actual.id }, data: {
        estado, fecha_entrega: body.fecha_entrega ? new Date(body.fecha_entrega) : ['RECIBIDA', 'APROBADA'].includes(estado) ? new Date() : null,
        evidencia_id: body.evidencia_id ? String(body.evidencia_id) : null,
        observacion: body.observacion === undefined ? actual.observacion : body.observacion ? String(body.observacion) : null,
      } })
      if (actual.evidencia_id && ['APROBADA', 'REQUIERE_AJUSTE'].includes(estado)) {
        await sincronizarRevision(tx, actual.evidencia_id, estado, seguimiento.observacion, actor(request))
      }
      return seguimiento
    })
    if (actual.evidencia_id) await notificarRevision(actual.evidencia_id)
    await audit('ASIGNACION', request.params.id, 'ACTUALIZAR_SEGUIMIENTO', actor(request), { estado: actual.estado }, { estado, vigencia: actual.vigencia, mes: actual.mes })
    return reply.send({ success: true, data: updated })
  })

  app.get('/hseq/normas', { preHandler: leer }, async (_request, reply) => {
    const normas = await db.hseq_norma.findMany({ where: { activa: true }, include: { _count: { select: { analisis: true } } }, orderBy: [{ nombre: 'asc' }] })
    return reply.send({ success: true, data: normas })
  })

  app.post('/hseq/normas', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const nombre = String(body?.nombre ?? '').trim()
    if (!nombre) fail('Escribe el nombre de la norma.')
    const codigo = String(body.codigo ?? `NORMA-${randomUUID()}`).trim().slice(0, 100)
    const norma = await db.hseq_norma.create({ data: {
      codigo, nombre, entidad_emisora: body.entidad_emisora ? String(body.entidad_emisora).slice(0, 255) : null,
      tipo: body.tipo ? String(body.tipo).slice(0, 80) : null,
      fecha_expedicion: body.fecha_expedicion && fechaValida(body.fecha_expedicion) ? dateOnly(body.fecha_expedicion) : null,
      descripcion: body.descripcion ? String(body.descripcion) : null,
      texto: body.texto ? String(body.texto) : null,
    } })
    await audit('NORMA', norma.codigo, 'CREAR', actor(request), undefined, { nombre })
    return reply.status(201).send({ success: true, data: norma })
  })

  app.get('/hseq/analisis-normativo', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const [analisis, requisitos, normas] = await Promise.all([
      db.hseq_analisis_normativo.findMany({ where: { vigencia }, include: { requisito: { include: { items: { where: { activo: true } } } }, normas: { include: { norma: true } } } }),
      db.hseq_requisito.findMany({ where: { activo: true }, include: { items: { where: { activo: true } } }, orderBy: [{ elemento: 'asc' }, { numeral: 'asc' }] }),
      db.hseq_norma.findMany({ where: { activa: true }, orderBy: { nombre: 'asc' } }),
    ])
    const existentes = new Set(analisis.map((item: any) => item.requisito_id).filter(Boolean))
    return reply.send({ success: true, data: { analisis, requisitos_sin_analisis: requisitos.filter((item: any) => !existentes.has(item.id)), normas } })
  })

  app.put('/hseq/analisis-normativo/:requisitoId', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { requisitoId: string } }>, reply) => {
    const body = request.body as any
    const requisitoId = request.params.requisitoId === 'general' ? null : request.params.requisitoId
    const vigencia = Number(body.vigencia) || new Date().getFullYear()
    const aplicabilidad = String(body.aplicabilidad ?? 'PENDIENTE')
    if (!['APLICA', 'NO_APLICA', 'PENDIENTE', 'EN_REVISION'].includes(aplicabilidad)) fail('La aplicabilidad no es válida.')
    if (requisitoId && !await db.hseq_requisito.findFirst({ where: { id: requisitoId, activo: true }, select: { id: true } })) fail('No se encontró el requisito.', 404)
    const normaCodes = [...new Set((Array.isArray(body.normas) ? body.normas : []).map(String))]
    if (normaCodes.length && await db.hseq_norma.count({ where: { codigo: { in: normaCodes }, activa: true } }) !== normaCodes.length) fail('Una norma seleccionada no está disponible.')
    let analisis = await db.hseq_analisis_normativo.findFirst({ where: { requisito_id: requisitoId, vigencia } })
    analisis = analisis ? await db.hseq_analisis_normativo.update({ where: { id: analisis.id }, data: { aplicabilidad, justificacion: body.justificacion ? String(body.justificacion) : null, observacion: body.observacion ? String(body.observacion) : null, actualizado_por_id: actor(request) } }) : await db.hseq_analisis_normativo.create({ data: { requisito_id: requisitoId, vigencia, aplicabilidad, justificacion: body.justificacion ? String(body.justificacion) : null, observacion: body.observacion ? String(body.observacion) : null, actualizado_por_id: actor(request) } })
    await db.$transaction([
      db.hseq_analisis_normativo_norma.deleteMany({ where: { analisis_id: analisis.id } }),
      ...(normaCodes.length ? [db.hseq_analisis_normativo_norma.createMany({ data: normaCodes.map((norma_codigo: string) => ({ analisis_id: analisis.id, norma_codigo })) })] : []),
    ])
    await audit('ANALISIS_NORMATIVO', analisis.id, 'ACTUALIZAR', actor(request), undefined, { aplicabilidad, normas: normaCodes })
    return reply.send({ success: true, data: analisis })
  })

  app.get('/hseq/divulgaciones', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const data = await db.hseq_divulgacion.findMany({
      where: { vigencia, deleted_at: null }, orderBy: { created_at: 'desc' },
      include: { archivos: { where: { estado: 'VERIFICADO' }, orderBy: { created_at: 'asc' } }, destinatarios: { orderBy: { destinatario_nombre: 'asc' } } },
    })
    return reply.send({ success: true, data: data.map((row: any) => ({ ...row, total_destinatarios: row.destinatarios.length, total_leidos: row.destinatarios.filter((recipient: any) => recipient.leido_at).length })) })
  })

  app.post('/hseq/divulgaciones', { preHandler: escribir }, async (request, reply) => {
    const body = request.body as any
    const titulo = String(body?.titulo ?? '').trim()
    const vigencia = Number(body?.vigencia) || new Date().getFullYear()
    if (!titulo) fail('Escribe un título para la divulgación.')
    const ids = [...new Set((Array.isArray(body?.destinatario_ids) ? body.destinatario_ids : []).map(String).filter(Boolean))]
    const recipientWhere = { estado: { notIn: ESTADOS_CONDUCTOR_ASIGNABLES }, deleted_at: null }
    const recipients = body?.todos_conductores
      ? await db.conductores.findMany({ where: recipientWhere, select: { id: true, nombre: true, apellido: true, sede_trabajo: true }, orderBy: [{ nombre: 'asc' }, { apellido: 'asc' }] })
      : ids.length ? await db.conductores.findMany({ where: { ...recipientWhere, id: { in: ids } }, select: { id: true, nombre: true, apellido: true, sede_trabajo: true } }) : []
    if (!recipients.length) fail('Selecciona uno o más conductores para la divulgación.')
    const data = await db.hseq_divulgacion.create({ data: {
      titulo: titulo.slice(0, 180), resumen: body.resumen == null ? null : String(body.resumen).trim().slice(0, 500),
      contenido: body.contenido == null ? null : String(body.contenido).trim(), vigencia, estado: 'BORRADOR', creado_por_id: actor(request),
      destinatarios: { create: recipients.map((person: any) => ({ destinatario_tipo: 'CONDUCTOR', destinatario_id: person.id, destinatario_nombre: `${person.nombre} ${person.apellido ?? ''}`.trim(), sede_nombre: person.sede_trabajo || null })) },
    }, include: { archivos: true, destinatarios: true } })
    await audit('DIVULGACION', data.id, 'CREAR', actor(request), undefined, { titulo: data.titulo, destinatarios: recipients.length })
    return reply.status(201).send({ success: true, data })
  })

  app.post('/hseq/divulgaciones/:id/archivos/presign', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const disclosure = await db.hseq_divulgacion.findFirst({ where: { id: request.params.id, deleted_at: null, estado: 'BORRADOR' }, select: { id: true } })
    if (!disclosure) fail('Solo se pueden adjuntar archivos a una divulgación en borrador.', 404)
    const body = request.body as any
    const name = cleanFileName(body?.nombre_archivo)
    const mime = String(body?.mime_type ?? 'application/octet-stream').slice(0, 255)
    const size = Number(body?.tamano_bytes)
    const checksum = String(body?.checksum_sha256 ?? '').toLowerCase()
    if (!Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES) fail('El archivo debe pesar entre 1 byte y 50 MB.')
    if (!/^[0-9a-f]{64}$/.test(checksum)) fail('El SHA-256 del archivo no tiene un formato válido.')
    const key = `hseq/divulgaciones/${disclosure.id}/${randomUUID()}-${name}`
    const checksumBase64 = sha256HexToBase64(checksum)
    const url = await getS3UploadUrl(key, mime, size, checksumBase64)
    const file = await db.hseq_divulgacion_archivo.create({ data: { divulgacion_id: disclosure.id, s3_key: key, nombre_archivo: name, mime_type: mime, tamano_bytes: size, checksum_sha256: checksum, estado: 'PENDIENTE' } })
    return reply.send({ success: true, data: { archivo_id: file.id, url, headers: { 'Content-Type': mime, 'x-amz-checksum-sha256': checksumBase64 } } })
  })

  app.post('/hseq/divulgaciones/archivos/:id/confirmar', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const file = await db.hseq_divulgacion_archivo.findFirst({ where: { id: request.params.id, divulgacion: { deleted_at: null, estado: 'BORRADOR' } } })
    if (!file) fail('No se encontró el adjunto pendiente.', 404)
    if (file.estado === 'VERIFICADO') return reply.send({ success: true, data: file })
    const metadata = await headS3Object(file.s3_key)
    if (!metadata || metadata.contentLength !== Number(file.tamano_bytes)) {
      await db.hseq_divulgacion_archivo.update({ where: { id: file.id }, data: { estado: 'FALLIDO' } })
      fail('El archivo no está completo en el almacenamiento privado.', 422)
    }
    const checksum = metadata.checksumSha256 ? Buffer.from(metadata.checksumSha256, 'base64').toString('hex') : (await computeS3ObjectSha256(file.s3_key, Number(file.tamano_bytes)))?.sha256Hex
    if (checksum !== file.checksum_sha256) {
      await db.hseq_divulgacion_archivo.update({ where: { id: file.id }, data: { estado: 'FALLIDO' } })
      fail('El archivo no superó la verificación de integridad.', 422)
    }
    const verified = await db.hseq_divulgacion_archivo.update({ where: { id: file.id }, data: { estado: 'VERIFICADO', verificado_at: new Date() } })
    return reply.send({ success: true, data: verified })
  })

  app.get('/hseq/divulgaciones/:id/archivos/:archivoId/descargar', { preHandler: leer }, async (request: FastifyRequest<{ Params: { id: string; archivoId: string } }>, reply) => {
    const file = await db.hseq_divulgacion_archivo.findFirst({ where: { id: request.params.archivoId, divulgacion_id: request.params.id, estado: 'VERIFICADO', divulgacion: { deleted_at: null } } })
    if (!file) fail('No se encontró el adjunto verificado.', 404)
    return reply.send({ success: true, data: { url: await getS3DownloadUrl(file.s3_key, file.nombre_archivo) } })
  })

  app.post('/hseq/divulgaciones/:id/publicar', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const current = await db.hseq_divulgacion.findFirst({ where: { id: request.params.id, deleted_at: null }, include: { archivos: { where: { estado: 'VERIFICADO' } }, destinatarios: true } })
    if (!current) fail('No se encontró la divulgación.', 404)
    if (current.estado !== 'BORRADOR') fail('La divulgación ya fue publicada o cerrada.')
    if (!current.destinatarios.length) fail('La divulgación no tiene destinatarios.')
    if (!String(current.contenido ?? '').trim() && !current.archivos.length) fail('Agrega contenido o al menos un archivo antes de publicar.')
    const data = await db.hseq_divulgacion.update({ where: { id: current.id }, data: { estado: 'PUBLICADA', publicado_at: new Date() }, include: { destinatarios: true, archivos: { where: { estado: 'VERIFICADO' } } } })
    for (const recipient of data.destinatarios) {
      if (recipient.destinatario_tipo !== 'CONDUCTOR') continue
      const notification = await db.conductor_notification.create({ data: { conductor_id: recipient.destinatario_id, tipo: 'HSEQ_DIVULGACION_NUEVA', titulo: 'Nueva divulgación HSEQ', cuerpo: data.titulo, datos: { divulgacion_id: data.id, route: '/divulgaciones', mobile_route: `/divulgaciones?id=${data.id}` } } })
      emitirAvisoConductor(recipient.destinatario_id, { ...notification, created_at: notification.created_at.toISOString() })
      await db.hseq_divulgacion_destinatario.update({ where: { id: recipient.id }, data: { notificado_at: new Date() } })
    }
    await audit('DIVULGACION', data.id, 'PUBLICAR', actor(request), { estado: current.estado }, { estado: data.estado, destinatarios: data.destinatarios.length })
    return reply.send({ success: true, data })
  })

  app.post('/hseq/divulgaciones/:id/cerrar', { preHandler: escribir }, async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const current = await db.hseq_divulgacion.findFirst({ where: { id: request.params.id, deleted_at: null } })
    if (!current) fail('No se encontró la divulgación.', 404)
    const data = await db.hseq_divulgacion.update({ where: { id: current.id }, data: { estado: 'CERRADA' } })
    await audit('DIVULGACION', data.id, 'CERRAR', actor(request), { estado: current.estado }, { estado: data.estado })
    return reply.send({ success: true, data })
  })

  app.get('/hseq/auditoria', { preHandler: leer }, async (request, reply) => {
    const vigencia = Number((request.query as any)?.vigencia) || new Date().getFullYear()
    const desde = new Date(`${vigencia}-01-01T00:00:00.000Z`)
    const hasta = new Date(`${vigencia + 1}-01-01T00:00:00.000Z`)
    const filas = await db.hseq_auditoria.findMany({ where: { created_at: { gte: desde, lt: hasta } }, orderBy: { created_at: 'desc' }, take: 300 })
    const actores = [...new Set(filas.map((fila: any) => fila.actor_id).filter(Boolean))] as string[]
    const usuarios = actores.length ? await db.usuarios.findMany({ where: { id: { in: actores } }, select: { id: true, nombre: true } }) : []
    const nombres = new Map(usuarios.map((usuario: any) => [usuario.id, usuario.nombre]))
    return reply.send({ success: true, data: filas.map((fila: any) => ({ ...fila, actor_nombre: fila.actor_id ? nombres.get(fila.actor_id) ?? null : null })) })
  })
}
