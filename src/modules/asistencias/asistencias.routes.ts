import type { FastifyInstance } from 'fastify'
import { AsistenciasController } from './asistencias.controller'
import { authMiddleware } from '../../middlewares/auth.middleware'
import { permisoPorMetodo } from '../../middlewares/permissions.middleware'
import { crearLimitador, MINUTO, preHandlerLimite } from '../../utils/limitador'

/// `verificar` es abierta y responde con el nombre de quien firmó: se limita
/// por IP para que no sirva de oráculo. Holgado, porque en una charla el salón
/// entero abre el QR desde el wifi de la sede, que sale por una sola IP.
const limiteVerificar = { porIp: crearLimitador({ max: 120, ventanaMs: 15 * MINUTO }) }

export async function asistenciasRoutes(app: FastifyInstance) {
  /// Las rutas del equipo solo pedían sesión: cualquiera borraba respuestas de
  /// asistencia (`DELETE /asistencias/respuestas`). Ahora exigen el módulo
  /// `asistencias`; las públicas del QR (`/public/...`) siguen abiertas.
  app.addHook('preHandler', permisoPorMetodo('asistencias', {}, { excepto: (patron) => patron.startsWith('/public/') }))

  // ============================================
  // RUTAS PROTEGIDAS (requieren autenticación)
  // ============================================

  // Crear formulario
  app.post('/asistencias/formularios', {
    onRequest: authMiddleware,
    schema: {
      description: 'Crear un nuevo formulario de asistencia',
      tags: ['asistencias'],
      body: {
        type: 'object',
        required: ['tematica', 'fecha'],
        properties: {
          tematica: { type: 'string' },
          objetivo: { type: 'string' },
          fecha: { type: 'string', format: 'date-time' },
          hora_inicio: { type: 'string', pattern: '^([0-1][0-9]|2[0-3]):([0-5][0-9])$' },
          hora_finalizacion: { type: 'string', pattern: '^([0-1][0-9]|2[0-3]):([0-5][0-9])$' },
          tipo_evento: { 
            type: 'string', 
            enum: ['capacitacion', 'asesoria', 'charla', 'induccion', 'reunion', 'divulgacion', 'otro']
          },
          tipo_evento_otro: { type: 'string' },
          lugar_sede: { type: 'string' },
          nombre_instructor: { type: 'string' }
        }
      },
      response: {
        201: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            data: { type: 'object' }
          }
        }
      }
    }
  }, AsistenciasController.crear)

  // Obtener todos los formularios
  app.get('/asistencias/formularios', {
    onRequest: authMiddleware,
    schema: {
      description: 'Obtener todos los formularios de asistencia',
      tags: ['asistencias'],
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: true
              }
            },
            meta: {
              type: 'object',
              properties: {
                total: { type: 'number' },
                page: { type: 'number' },
                limit: { type: 'number' },
                totalPages: { type: 'number' }
              }
            }
          }
        }
      }
    }
  }, AsistenciasController.obtenerTodos)

  // Obtener formulario por ID
  app.get('/asistencias/formularios/:id', {
    onRequest: authMiddleware,
    schema: {
      description: 'Obtener un formulario de asistencia por ID',
      tags: ['asistencias'],
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: {
              type: 'object',
              additionalProperties: true
            }
          }
        }
      }
    }
  }, AsistenciasController.obtenerPorId)

  // Actualizar formulario
  app.put('/asistencias/formularios/:id', {
    onRequest: authMiddleware,
    schema: {
      description: 'Actualizar un formulario de asistencia',
      tags: ['asistencias'],
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            data: { 
              type: 'object',
              additionalProperties: true
            }
          }
        }
      }
    }
  }, AsistenciasController.actualizar)

  // Eliminar formulario
  app.delete('/asistencias/formularios/:id', {
    onRequest: authMiddleware,
    schema: {
      description: 'Eliminar un formulario de asistencia',
      tags: ['asistencias'],
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' }
          }
        }
      }
    }
  }, AsistenciasController.eliminar)

  // Activar o cerrar varios formularios (barra de selección)
  app.patch('/asistencias/formularios/estado', {
    onRequest: authMiddleware,
    schema: {
      description: 'Activar o cerrar varios formularios de asistencia a la vez',
      tags: ['asistencias'],
      body: {
        type: 'object',
        required: ['ids', 'activo'],
        properties: {
          ids: { type: 'array', minItems: 1, items: { type: 'string', format: 'uuid' } },
          activo: { type: 'boolean' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            actualizados: { type: 'number' }
          }
        }
      }
    }
  }, AsistenciasController.cambiarEstado)

  // Eliminar respuestas individuales
  app.delete('/asistencias/respuestas', {
    onRequest: authMiddleware,
    schema: {
      description: 'Eliminar respuestas individuales de asistencia',
      tags: ['asistencias'],
      body: {
        type: 'object',
        required: ['ids'],
        properties: {
          ids: { type: 'array', items: { type: 'string', format: 'uuid' } }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            deleted: { type: 'number' }
          }
        }
      }
    }
  }, AsistenciasController.eliminarRespuestas)

  // Obtener respuestas de un formulario
  app.get('/asistencias/formularios/:id/respuestas', {
    onRequest: authMiddleware,
    schema: {
      description: 'Obtener todas las respuestas de un formulario',
      tags: ['asistencias'],
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: { type: 'array' }
          }
        }
      }
    }
  }, AsistenciasController.obtenerRespuestas)

  // Exportar respuestas a Excel
  app.get('/asistencias/formularios/:id/exportar', {
    onRequest: authMiddleware,
    schema: {
      description: 'Exportar respuestas de un formulario a Excel',
      tags: ['asistencias'],
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }
        }
      }
    }
  }, AsistenciasController.exportarRespuestas)

  // Exportar respuestas a PDF
  app.get('/asistencias/formularios/:id/exportar-pdf', {
    onRequest: authMiddleware,
    schema: {
      description: 'Exportar respuestas de un formulario a PDF',
      tags: ['asistencias'],
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        }
      }
    }
  }, AsistenciasController.exportarRespuestasPDF)

  // Exportar TODAS las asistencias a un ZIP con PDFs individuales
  // Obtener solo IDs filtrados (para selección masiva)
  app.get('/asistencias/formularios/ids', {
    onRequest: authMiddleware,
    schema: {
      description: 'Obtener solo los IDs de los formularios filtrados',
      tags: ['asistencias'],
      querystring: {
        type: 'object',
        properties: {
          filterActivo: { type: 'string', enum: ['all', 'activo', 'inactivo'] },
          search: { type: 'string' },
          desde: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          hasta: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
        }
      }
    }
  }, AsistenciasController.obtenerIdsFiltrados)

  app.get('/asistencias/formularios/exportar-todas-pdf', {
    onRequest: authMiddleware,
    schema: {
      description: 'Descargar todas las asistencias en un ZIP con PDFs individuales',
      tags: ['asistencias'],
      querystring: {
        type: 'object',
        properties: {
          filterActivo: { type: 'string', enum: ['all', 'activo', 'inactivo'] },
          search: { type: 'string' },
          desde: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          hasta: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          jobId: { type: 'string' }
        }
      }
    }
  }, AsistenciasController.exportarTodasPDFs)

  // Exportar formularios SELECCIONADOS a un ZIP con PDFs individuales
  app.post('/asistencias/formularios/exportar-seleccionados-pdf', {
    onRequest: authMiddleware,
    schema: {
      description: 'Descargar formularios seleccionados en un ZIP con PDFs individuales',
      tags: ['asistencias'],
      body: {
        type: 'object',
        required: ['ids'],
        properties: {
          ids: { type: 'array', items: { type: 'string' } },
          jobId: { type: 'string' }
        }
      }
    }
  }, AsistenciasController.exportarSeleccionadosPDFs)

  // ============================================
  // RUTAS PÚBLICAS (sin autenticación)
  // ============================================

  // Obtener formulario por token (público)
  app.get('/public/asistencias/:token', {
    schema: {
      description: 'Obtener formulario de asistencia por token (público)',
      tags: ['asistencias-public'],
      params: {
        type: 'object',
        properties: {
          token: { type: 'string' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                token: { type: 'string' },
                tematica: { type: 'string' },
                objetivo: { type: ['string', 'null'] },
                fecha: { type: 'string' },
                hora_inicio: { type: ['string', 'null'] },
                hora_finalizacion: { type: ['string', 'null'] },
                duracion_minutos: { type: ['number', 'null'] },
                tipo_evento: { type: 'string' },
                tipo_evento_otro: { type: ['string', 'null'] },
                lugar_sede: { type: ['string', 'null'] },
                nombre_instructor: { type: ['string', 'null'] },
                activo: { type: 'boolean' },
                created_at: { type: 'string' }
              }
            }
          }
        }
      }
    }
  }, AsistenciasController.obtenerPorToken)

  // Verificar si ya respondí (público): solo si firmó, el nombre y la fecha
  app.get('/public/asistencias/:token/verificar', {
    preHandler: preHandlerLimite(limiteVerificar),
    schema: {
      description: 'Compatibilidad: la asistencia permite múltiples respuestas y no verifica el dispositivo',
      tags: ['asistencias-public'],
      params: {
        type: 'object',
        properties: {
          token: { type: 'string' }
        }
      },
      querystring: {
        type: 'object',
        properties: {
          device_fingerprint: { type: 'string' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            /// Declarado campo por campo: el serializador descarta lo que no
            /// esté aquí, así que un cambio en el controlador no vuelve a
            /// filtrar documento, firma o IP por esta ruta abierta.
            data: {
              type: 'object',
              properties: {
                respondido: { type: 'boolean' },
                nombre: { type: ['string', 'null'] },
                fecha: { type: ['string', 'null'] }
              }
            }
          }
        }
      }
    }
  }, AsistenciasController.verificarMiRespuesta)

  // Enviar respuesta (público)
  app.post('/public/asistencias/:token/responder', {
    // La firma adjunta viaja como data URL dentro del JSON; el límite global
    // de 1 MiB no alcanza para imágenes firmadas desde el formulario público.
    bodyLimit: 10 * 1024 * 1024,
    schema: {
      description: 'Enviar respuesta a un formulario de asistencia (público)',
      tags: ['asistencias-public'],
      params: {
        type: 'object',
        properties: {
          token: { type: 'string' }
        }
      },
      body: {
        type: 'object',
        required: ['nombre_completo', 'numero_documento', 'cargo', 'numero_telefono', 'firma'],
        properties: {
          nombre_completo: { type: 'string' },
          numero_documento: { type: 'string' },
          cargo: { type: 'string' },
          numero_telefono: { type: 'string' },
          firma: { type: 'string' },
          device_fingerprint: { type: 'string' }
        }
      },
      response: {
        201: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            data: { type: 'object' }
          }
        }
      }
    }
  }, AsistenciasController.crearRespuesta)
}
