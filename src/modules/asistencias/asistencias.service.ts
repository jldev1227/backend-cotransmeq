import { Prisma } from '@prisma/client'
import { prisma } from '../../config/prisma'
import crypto from 'crypto'
import type { CreateFormularioAsistenciaInput, UpdateFormularioAsistenciaInput, CreateRespuestaAsistenciaInput } from './asistencias.schema'
import { AudienciaError, buscarActividad, crearActividadConDestinatarios, normalizarAudiencia } from '../audiencias/audiencias.service'

/** Filtros del listado: los mismos para la tabla, «Seleccionar todos» y «Descargar todas». */
export interface FiltrosFormularios {
  search?: string
  filterActivo?: 'all' | 'activo' | 'inactivo'
  /** Fechas del evento, `YYYY-MM-DD`, ambas inclusive. */
  desde?: string
  hasta?: string
}

const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/

export class AsistenciasService {
  /**
   * El `where` del listado en un solo sitio. Antes la tabla, los ids y el ZIP
   * armaban cada uno el suyo y no buscaban en los mismos campos: «Descargar
   * todas» podía traer menos formularios de los que la tabla mostraba.
   */
  static construirWhere(filtros: FiltrosFormularios = {}) {
    const where: any = { deleted_at: null }
    const { search, filterActivo, desde, hasta } = filtros

    if (search) {
      where.OR = [
        { tematica: { contains: search, mode: 'insensitive' } },
        { objetivo: { contains: search, mode: 'insensitive' } },
        { tipo_evento: { contains: search, mode: 'insensitive' } },
        { tipo_evento_otro: { contains: search, mode: 'insensitive' } },
        { lugar_sede: { contains: search, mode: 'insensitive' } },
        { nombre_instructor: { contains: search, mode: 'insensitive' } }
      ]
    }

    if (filterActivo === 'activo') where.activo = true
    else if (filterActivo === 'inactivo') where.activo = false

    // `fecha` es @db.Date: la medianoche UTC del día la compara tal cual.
    const fecha: any = {}
    if (desde && FECHA_ISO.test(desde)) fecha.gte = new Date(`${desde}T00:00:00.000Z`)
    if (hasta && FECHA_ISO.test(hasta)) fecha.lte = new Date(`${hasta}T00:00:00.000Z`)
    if (fecha.gte || fecha.lte) where.fecha = fecha

    return where
  }


  /**
   * Generar un token único para el formulario
   */
  private static generateToken(): string {
    return crypto.randomBytes(32).toString('hex')
  }

  /**
   * Calcular duración en minutos entre dos horas en formato HH:mm
   */
  private static calcularDuracion(horaInicio?: string, horaFin?: string): number | undefined {
    if (!horaInicio || !horaFin) return undefined

    const [horaIni, minIni] = horaInicio.split(':').map(Number)
    const [horaFinal, minFinal] = horaFin.split(':').map(Number)

    const minutosInicio = horaIni * 60 + minIni
    const minutosFin = horaFinal * 60 + minFinal

    // Si la hora final es menor que la inicial, asumimos que cruza medianoche
    if (minutosFin < minutosInicio) {
      return (24 * 60 - minutosInicio) + minutosFin
    }

    return minutosFin - minutosInicio
  }

  /**
   * Crear un nuevo formulario de asistencia
   */
  static async crear(data: CreateFormularioAsistenciaInput, creadoPorId: string) {
    const token = this.generateToken()
    const duracion = this.calcularDuracion(data.hora_inicio, data.hora_finalizacion)

    const formulario = await prisma.$transaction(async (tx) => {
      const registro = await tx.formularios_asistencia.create({
        data: {
        tematica: data.tematica,
        objetivo: data.objetivo,
        fecha: new Date(data.fecha),
        hora_inicio: data.hora_inicio,
        hora_finalizacion: data.hora_finalizacion,
        duracion_minutos: duracion,
        tipo_evento: data.tipo_evento,
        tipo_evento_otro: data.tipo_evento_otro,
        lugar_sede: data.lugar_sede,
        nombre_instructor: data.nombre_instructor,
        observaciones: data.observaciones,
        ...(data.audiencia !== undefined ? { audiencia: data.audiencia as unknown as Prisma.InputJsonValue } : {}),
        token,
        creado_por_id: creadoPorId
        },
        include: {
        creado_por: {
          select: {
            id: true,
            nombre: true,
            correo: true
          }
        },
        _count: {
          select: {
            respuestas: true
          }
        }
        }
      })
      if (data.audiencia !== undefined) {
        await crearActividadConDestinatarios(tx, { tipo: 'ASISTENCIA', asistenciaId: registro.id, audiencia: data.audiencia })
      }
      return registro
    })

    // Serializar fechas a ISO strings
    return {
      ...formulario,
      fecha: formulario.fecha.toISOString(),
      created_at: formulario.created_at.toISOString(),
      updated_at: formulario.updated_at.toISOString()
    }
  }

  /**
   * Obtener todos los formularios de asistencia con paginación
   */
  static async obtenerTodos(params: FiltrosFormularios & {
    page: number;
    limit: number;
    sortBy?: 'fecha' | 'tematica' | 'respuestas';
    sortOrder?: 'asc' | 'desc';
  }) {
    const { page, limit, sortBy, sortOrder } = params;

    const where = this.construirWhere(params);

    const orderBy: any = {};
    if (sortBy === 'fecha') orderBy.fecha = sortOrder;
    else if (sortBy === 'tematica') orderBy.tematica = sortOrder;
    else orderBy.created_at = sortOrder;

    const [total, formularios] = await Promise.all([
      prisma.formularios_asistencia.count({ where }),
      prisma.formularios_asistencia.findMany({
        where,
        include: {
          creado_por: {
            select: {
              id: true,
              nombre: true,
              correo: true
            }
          },
          _count: {
            select: {
              respuestas: true
            }
          }
        },
        orderBy,
        skip: (page - 1) * limit,
        take: limit
      })
    ]);

    return {
      data: formularios.map(f => ({
        ...f,
        fecha: f.fecha.toISOString(),
        created_at: f.created_at.toISOString(),
        updated_at: f.updated_at.toISOString()
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    };
  }
  /**
   * Obtener un formulario por ID
   */
  static async obtenerPorId(id: string) {
    const formulario = await prisma.formularios_asistencia.findFirst({
      where: { id, deleted_at: null },
      include: {
        creado_por: {
          select: {
            id: true,
            nombre: true,
            correo: true
          }
        },
        respuestas: {
          orderBy: {
            created_at: 'desc'
          }
        },
        _count: {
          select: {
            respuestas: true
          }
        }
      }
    })

    if (!formulario) return null

    // Serializar fechas a ISO strings
    return {
      ...formulario,
      fecha: formulario.fecha.toISOString(),
      created_at: formulario.created_at.toISOString(),
      updated_at: formulario.updated_at.toISOString(),
      respuestas: formulario.respuestas.map(r => ({
        ...r,
        created_at: r.created_at.toISOString()
      }))
    }
  }

  /**
   * Obtener un formulario por token (público)
   */
  static async obtenerPorToken(token: string) {
    const formulario = await prisma.formularios_asistencia.findFirst({
      where: { token, deleted_at: null }
    })

    if (!formulario) return null

    // Devolver todos los campos necesarios para mostrar en el formulario público
    return {
      id: String(formulario.id),
      token: String(token),
      tematica: String(formulario.tematica),
      objetivo: formulario.objetivo ? String(formulario.objetivo) : null,
      fecha: formulario.fecha.toISOString(),
      hora_inicio: formulario.hora_inicio,
      hora_finalizacion: formulario.hora_finalizacion,
      duracion_minutos: formulario.duracion_minutos,
      tipo_evento: formulario.tipo_evento,
      tipo_evento_otro: formulario.tipo_evento_otro,
      lugar_sede: formulario.lugar_sede,
      nombre_instructor: formulario.nombre_instructor,
      activo: Boolean(formulario.activo),
      created_at: formulario.created_at.toISOString()
    }
  }

  /**
   * Actualizar un formulario de asistencia
   */
  static async actualizar(id: string, data: UpdateFormularioAsistenciaInput) {
    // Calcular duración si se proporcionan ambas horas
    let duracion: number | undefined
    if (data.hora_inicio && data.hora_finalizacion) {
      duracion = this.calcularDuracion(data.hora_inicio, data.hora_finalizacion)
    }

    const formulario = await prisma.$transaction(async (tx) => {
      const anterior = data.audiencia !== undefined
        ? await tx.formularios_asistencia.findUnique({ where: { id }, select: { audiencia: true } })
        : null
      const audienciaCambio = data.audiencia !== undefined && JSON.stringify(anterior?.audiencia) !== JSON.stringify(data.audiencia)
      if (audienciaCambio) {
        const [firmas, actividad] = await Promise.all([
          tx.respuestas_asistencia.count({ where: { formulario_id: id } }),
          buscarActividad('ASISTENCIA', id, tx)
        ])
        if (firmas) throw new AudienciaError('La convocatoria ya tiene firmas y no puede cambiarse', 409)
        if (actividad && await tx.hseq_actividad_destinatario.count({ where: { actividad_id: actividad.id, estado: { not: 'PENDIENTE' } } })) {
          throw new AudienciaError('La convocatoria ya tiene seguimiento registrado y no puede cambiarse', 409)
        }
      }
      const actualizado = await tx.formularios_asistencia.update({
      where: { id },
      data: {
        ...(data.tematica && { tematica: data.tematica }),
        ...(data.objetivo !== undefined && { objetivo: data.objetivo }),
        ...(data.fecha && { fecha: new Date(data.fecha) }),
        ...(data.hora_inicio !== undefined && { hora_inicio: data.hora_inicio }),
        ...(data.hora_finalizacion !== undefined && { hora_finalizacion: data.hora_finalizacion }),
        ...(duracion !== undefined && { duracion_minutos: duracion }),
        ...(data.tipo_evento && { tipo_evento: data.tipo_evento }),
        ...(data.tipo_evento_otro !== undefined && { tipo_evento_otro: data.tipo_evento_otro }),
        ...(data.lugar_sede !== undefined && { lugar_sede: data.lugar_sede }),
        ...(data.nombre_instructor !== undefined && { nombre_instructor: data.nombre_instructor }),
        ...(data.observaciones !== undefined && { observaciones: data.observaciones }),
        ...(data.activo !== undefined && { activo: data.activo }),
        ...(data.audiencia !== undefined && { audiencia: data.audiencia as unknown as Prisma.InputJsonValue })
      },
      include: {
        creado_por: {
          select: {
            id: true,
            nombre: true,
            correo: true
          }
        },
        _count: {
          select: {
            respuestas: true
          }
        }
      }
      })
      if (audienciaCambio) {
        await crearActividadConDestinatarios(tx, { tipo: 'ASISTENCIA', asistenciaId: id, audiencia: data.audiencia })
      }
      return actualizado
    })

    return {
      ...formulario,
      fecha: formulario.fecha.toISOString(),
      created_at: formulario.created_at.toISOString(),
      updated_at: formulario.updated_at.toISOString()
    }
  }

  /**
   * Eliminar un formulario de asistencia (soft delete)
   */
  static async eliminar(id: string) {
    await prisma.formularios_asistencia.update({
      where: { id },
      data: { deleted_at: new Date() }
    });
  }

  /**
   * Eliminar respuestas individuales de asistencia
   */
  static async eliminarRespuestas(ids: string[]) {
    const result = await prisma.respuestas_asistencia.deleteMany({
      where: { id: { in: ids } }
    })
    return { deleted: result.count }
  }

  /**
   * Verificar si un dispositivo ya respondió este formulario
   */
  static async verificarRespuestaExistente(formularioId: string, deviceFingerprint: string) {
    /// Antes registraba en consola la huella y el nombre de quien firmó en cada
    /// consulta de la ruta pública `verificar`: datos personales en los logs.
    return prisma.respuestas_asistencia.findUnique({
      where: {
        formulario_id_device_fingerprint: {
          formulario_id: formularioId,
          device_fingerprint: deviceFingerprint
        }
      }
    })
  }

  /**
   * Crear una respuesta de asistencia (público)
   */
  static async crearRespuesta(
    formularioId: string,
    data: CreateRespuestaAsistenciaInput,
    ipAddress: string,
    userAgent: string
  ) {
    // Verificar que el formulario existe y está activo
    const formulario = await prisma.formularios_asistencia.findFirst({
      where: { id: formularioId, deleted_at: null }
    })

    if (!formulario) {
      throw new Error('Formulario no encontrado')
    }

    if (!formulario.activo) {
      throw new Error('Este formulario ya no está disponible')
    }

    // Verificar si ya existe una respuesta de este dispositivo
    const respuestaExistente = await this.verificarRespuestaExistente(
      formularioId,
      data.device_fingerprint
    )

    if (respuestaExistente) {
      throw new Error('Ya has enviado una respuesta para este formulario')
    }

    const actividad = await buscarActividad('ASISTENCIA', formularioId)
    let destinatarioId: string | null = null
    if (actividad?.seguimiento) {
      const documento = data.numero_documento.replace(/\D/g, '')
      const candidatos = await prisma.hseq_actividad_destinatario.findMany({
        where: { actividad_id: actividad.id, estado: 'PENDIENTE', persona_documento: { not: null } },
        select: { id: true, persona_documento: true }
      })
      const coincidencias = candidatos.filter((x) => (x.persona_documento ?? '').replace(/\D/g, '') === documento)
      if (coincidencias.length > 1) throw new Error('La identificación coincide con más de un destinatario; firma desde la app con tu sesión')
      if (!coincidencias.length && normalizarAudiencia(actividad.audiencia).modo !== 'TODOS') {
        throw new Error('Tu identificación no está entre los convocados a esta asistencia. Consulta el grupo destinatario con quien la organizó.')
      }
      destinatarioId = coincidencias[0]?.id ?? null
    }

    const respuesta = await prisma.$transaction(async (tx) => {
      if (destinatarioId) {
        const actualizado = await tx.hseq_actividad_destinatario.updateMany({
          where: { id: destinatarioId, estado: 'PENDIENTE' },
          data: { estado: 'ASISTIO', respondido_at: new Date() }
        })
        if (!actualizado.count) throw new Error('Esta asistencia ya fue registrada para tu convocatoria')
      }
      return tx.respuestas_asistencia.create({
        data: {
          formulario_id: formularioId,
          nombre_completo: data.nombre_completo,
          numero_documento: data.numero_documento,
          cargo: data.cargo,
          numero_telefono: data.numero_telefono,
          pertenece_comite: data.pertenece_comite ?? null,
          firma: data.firma,
          ip_address: ipAddress,
          user_agent: userAgent,
          device_fingerprint: data.device_fingerprint
        }
      })
    })

    return respuesta
  }

  /**
   * Obtener respuestas de un formulario
   */
  static async obtenerRespuestas(formularioId: string) {
    const respuestas = await prisma.respuestas_asistencia.findMany({
      where: { formulario_id: formularioId },
      orderBy: {
        created_at: 'desc'
      }
    })

    return respuestas
  }

  /**
   * Obtener mi respuesta (por device fingerprint)
   */
  static async obtenerMiRespuesta(formularioId: string, deviceFingerprint: string) {
    const respuesta = await this.verificarRespuestaExistente(formularioId, deviceFingerprint)
    return respuesta
  }

  /**
   * Exportar respuestas a Excel
   */
  static async exportarRespuestas(
    formularioId: string,
    opciones: { incluirFirmas?: boolean } = {},
  ) {
    const formulario = await prisma.formularios_asistencia.findFirst({
      where: { id: formularioId, deleted_at: null },
      include: {
        respuestas: {
          orderBy: {
            created_at: 'asc'
          }
        }
      }
    })

    if (!formulario) {
      throw new Error('Formulario no encontrado')
    }

    return {
      formulario: {
        tematica: formulario.tematica,
        objetivo: formulario.objetivo ?? undefined,
        fecha: formulario.fecha.toISOString(),
        hora_inicio: formulario.hora_inicio ?? undefined,
        hora_finalizacion: formulario.hora_finalizacion ?? undefined,
        duracion_minutos: formulario.duracion_minutos ?? undefined,
        tipo_evento: formulario.tipo_evento,
        tipo_evento_otro: formulario.tipo_evento_otro ?? undefined,
        lugar_sede: formulario.lugar_sede ?? undefined,
        nombre_instructor: formulario.nombre_instructor ?? undefined,
        observaciones: formulario.observaciones ?? undefined
      },
      respuestas: formulario.respuestas.map(r => ({
        nombre_completo: r.nombre_completo,
        numero_documento: r.numero_documento,
        cargo: r.cargo,
        numero_telefono: r.numero_telefono,
        pertenece_comite: r.pertenece_comite,
        fecha_respuesta: r.created_at.toISOString(),
        ...(opciones.incluirFirmas ? { firma: r.firma } : {})
      }))
    }
  }

  /**
   * Obtener todos los formularios con respuestas (sin paginar) para exportación masiva
   */
  static async obtenerTodosConRespuestas(filters?: FiltrosFormularios) {
    const where = this.construirWhere(filters)

    return prisma.formularios_asistencia.findMany({
      where,
      include: {
        respuestas: { orderBy: { created_at: 'asc' } }
      },
      orderBy: { fecha: 'desc' }
    })
  }

  /**
   * Obtener formularios específicos por IDs (para exportación selectiva)
   */
  static async obtenerPorIds(ids: string[]) {
    return prisma.formularios_asistencia.findMany({
      where: {
        id: { in: ids },
        deleted_at: null
      },
      include: {
        respuestas: { orderBy: { created_at: 'asc' } }
      },
      orderBy: { fecha: 'desc' }
    })
  }

  /**
   * Obtener solo los IDs de los formularios que coinciden con los filtros
   */
  static async obtenerIdsFiltrados(filters?: FiltrosFormularios) {
    const where = this.construirWhere(filters)

    return prisma.formularios_asistencia.findMany({
      where,
      select: { id: true, activo: true },
      orderBy: { fecha: 'desc' }
    })
  }

  /**
   * Activa o cierra varios formularios de una vez. Devuelve cuántos cambió:
   * los que ya estaban en ese estado no cuentan.
   */
  static async cambiarEstado(ids: string[], activo: boolean) {
    const { count } = await prisma.formularios_asistencia.updateMany({
      where: { id: { in: ids }, deleted_at: null, activo: !activo },
      data: { activo }
    })
    return count
  }
}
