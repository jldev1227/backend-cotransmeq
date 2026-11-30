import { FastifyReply, FastifyRequest } from 'fastify'
import { VehiculosService } from './vehiculos.service'
import { createVehiculoSchema, updateVehiculoSchema } from './vehiculos.schema'
import { getIo } from '../../sockets'
import { puedeClasificarPesv } from '../../lib/permisos-auditoria-pesv'
import {
  emitVehiculoCreado,
  emitVehiculoActualizado,
  emitVehiculoEliminado
} from './vehiculos.events'

interface VehiculoParams {
  id: string
}

export const VehiculosController = {
  async create(request: FastifyRequest, reply: FastifyReply) {
    try {
      const data = createVehiculoSchema.parse(request.body)
      if (data.mostrar_auditoria !== undefined) {
        if (!puedeClasificarPesv((request as any).user)) {
          return reply.status(403).send({ success: false, message: 'Solo Administración y Operaciones pueden definir la inclusión en PESV' })
        }
      }
      const vehiculo = await VehiculosService.create(data)

      emitVehiculoCreado(vehiculo)
      if (data.mostrar_auditoria === true) {
        try { getIo().emit('pesv:clasificacion-actualizada', { tipo: 'vehiculo', id: vehiculo.id }) } catch { /* La creación ya se guardó; el socket solo acelera la recarga. */ }
      }
      
      console.log('🚗 [VehiculosController] Vehículo creado:', vehiculo)
      
      return reply.status(201).send({
        success: true,
        message: 'Vehículo creado exitosamente',
        data: vehiculo
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('Unique constraint')) {
        return reply.status(400).send({
          success: false,
          message: 'Ya existe un vehículo con esa placa'
        })
      }
      throw error
    }
  },

  async list(request: FastifyRequest, reply: FastifyReply) {
    const vehiculos = await VehiculosService.list()
    reply.send({
      success: true,
      data: vehiculos,
      count: vehiculos.length
    })
  },

  async getById(request: FastifyRequest<{ Params: VehiculoParams }>, reply: FastifyReply) {
    const { id } = request.params
    const vehiculo = await VehiculosService.findById(id)
    
    if (!vehiculo) {
      return reply.status(404).send({
        success: false,
        message: 'Vehículo no encontrado'
      })
    }

    reply.send({
      success: true,
      data: vehiculo
    })
  },

  async update(request: FastifyRequest<{ Params: VehiculoParams }>, reply: FastifyReply) {
    try {
      const { id } = request.params
      const data = updateVehiculoSchema.parse(request.body)
      if (data.mostrar_auditoria !== undefined) {
        if (!puedeClasificarPesv((request as any).user)) {
          return reply.status(403).send({ success: false, message: 'Solo Administración y Operaciones pueden definir la inclusión en PESV' })
        }
      }
      
      const vehiculo = await VehiculosService.update(id, data)

      emitVehiculoActualizado(vehiculo)
      if (data.mostrar_auditoria !== undefined) {
        try { getIo().emit('pesv:clasificacion-actualizada', { tipo: 'vehiculo', id }) } catch { /* La clasificación ya se guardó; el socket solo acelera la recarga. */ }
      }

      reply.send({
        success: true,
        message: 'Vehículo actualizado exitosamente',
        data: vehiculo
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('Record to update not found')) {
        return reply.status(404).send({
          success: false,
          message: 'Vehículo no encontrado'
        })
      }
      throw error
    }
  },

  async delete(request: FastifyRequest<{ Params: VehiculoParams }>, reply: FastifyReply) {
    try {
      const { id } = request.params
      await VehiculosService.delete(id)

      emitVehiculoEliminado(id)
      reply.send({
        success: true,
        message: 'Vehículo eliminado exitosamente'
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('Record to delete does not exist')) {
        return reply.status(404).send({
          success: false,
          message: 'Vehículo no encontrado'
        })
      }
      throw error
    }
  },

  async listBasicos(request: FastifyRequest, reply: FastifyReply) {
    const vehiculos = await VehiculosService.listBasicos()
    reply.send({
      success: true,
      data: vehiculos,
      count: vehiculos.length
    })
  },

  async listDeleted(request: FastifyRequest, reply: FastifyReply) {
    const vehiculos = await VehiculosService.listDeleted()
    reply.send({
      success: true,
      data: vehiculos,
      count: vehiculos.length
    })
  },

  async restore(request: FastifyRequest<{ Params: VehiculoParams }>, reply: FastifyReply) {
    try {
      const { id } = request.params
      const vehiculo = await VehiculosService.restore(id)
      reply.send({
        success: true,
        message: 'Vehículo restaurado exitosamente',
        data: vehiculo
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('Record to update not found')) {
        return reply.status(404).send({
          success: false,
          message: 'Vehículo no encontrado'
        })
      }
      throw error
    }
  },
  // POST /vehiculos/masivo
  async operacionesMasivas(
    request: FastifyRequest<{
      Body: {
        ids: string[]
        accion: 'eliminar' | 'restaurar'
      }
    }>,
    reply: FastifyReply
  ) {
    try {
      const user = (request as any).user
      const isAuthorized = user?.area?.includes('administracion') ||
                          user?.area?.includes('operaciones') || 
                          user?.area?.includes('talento_humano');

      if (!isAuthorized) {
        return reply.status(403).send({
          success: false,
          message: 'No autorizado. Solo administradores o personal de Operaciones/Talento Humano pueden realizar operaciones masivas.'
        })
      }

      const { ids, accion } = request.body

      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        return reply.status(400).send({
          success: false,
          message: 'Se requieren IDs para la operación masiva'
        })
      }

      let result
      let message = ''

      try {
        switch (accion) {
          case 'eliminar':
            result = await VehiculosService.eliminarMasivo(ids)
            message = `${result?.count || 0} vehículos movidos a la papelera`
            break
          case 'restaurar':
            result = await VehiculosService.restaurarMasivo(ids)
            message = `${result?.count || 0} vehículos restaurados`
            break
          default:
            return reply.status(400).send({
              success: false,
              message: 'Acción no válida'
            })
        }
      } catch (dbError: any) {
        console.error('Error en DB durante operación masiva de vehículos:', dbError)
        throw dbError
      }

      // Emitir evento masivo de forma segura
      try {
        const io = getIo()
        if (io) {
          io.emit('vehiculos:actualizacion-masiva', { accion, count: result?.count || 0 })
        }
      } catch (socketError) {
        console.warn('No se pudo emitir evento socket en operacion masiva vehiculos:', (socketError as any).message)
      }

      return reply.send({
        success: true,
        message,
        data: result
      })
    } catch (error: any) {
      console.error('Error general en operación masiva vehiculos:', error)
      return reply.status(500).send({
        success: false,
        message: 'Error en operación masiva',
        error: error.message
      })
    }
  }
}
