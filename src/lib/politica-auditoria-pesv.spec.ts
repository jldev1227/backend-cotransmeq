import { describe, expect, it } from 'vitest'
import { Prisma } from '@prisma/client'
import {
  prepararArgumentosAuditoriaPesv,
  transformarConsultaSql
} from './politica-auditoria-pesv'
import { puedeClasificarPesv } from './permisos-auditoria-pesv'

const modelos = Prisma.dmmf.datamodel.models

describe('política de auditoría PESV', () => {
  it('limita la clasificación a administración, operaciones y el rol admin', () => {
    expect(puedeClasificarPesv({ role: 'ADMIN' })).toBe(true)
    expect(puedeClasificarPesv({ area: 'administracion' })).toBe(true)
    expect(puedeClasificarPesv({ area: ['operaciones'] })).toBe(true)
    expect(puedeClasificarPesv({ area: ['talento_humano'] })).toBe(false)
    expect(puedeClasificarPesv(null)).toBe(false)
  })
  it('filtra conductores marcados cuando el modo está activo y elimina el filtro antiguo de ocultos', () => {
    const args = prepararArgumentosAuditoriaPesv(
      'conductores',
      { where: { id: 'conductor-1', oculto: false } },
      true
    )

    expect(JSON.stringify(args.where)).toContain('mostrar_auditoria')
    expect(JSON.stringify(args.where)).not.toContain('oculto')
  })

  it('muestra conductores sin importar la marca antigua de oculto cuando el modo está apagado', () => {
    const args = prepararArgumentosAuditoriaPesv(
      'conductores',
      { where: { oculto: false } },
      false
    )

    expect(args.where).not.toHaveProperty('oculto')
  })

  it('conserva la clave única superior en findUnique al aplicar el modo', () => {
    const args = prepararArgumentosAuditoriaPesv('conductores', { where: { id: 'conductor-1' } }, true, 'findUnique')
    expect(args.where.id).toBe('conductor-1')
    expect(JSON.stringify(args.where.AND)).toContain('mostrar_auditoria')
  })

  it('incluye relaciones si el conductor o el vehículo pertenece al PESV', () => {
    const args = prepararArgumentosAuditoriaPesv('servicio', { where: { deleted_at: null } }, true)
    const filtro = args.where.AND[1]

    expect(filtro.OR).toHaveLength(2)
    expect(JSON.stringify(filtro)).toContain('mostrar_auditoria')
    expect(JSON.stringify(filtro)).not.toContain('"is":null')
  })

  it('conserva los datos de contexto de una relación uno a uno del registro seleccionado', () => {
    const args = prepararArgumentosAuditoriaPesv('servicio', { include: { conductores: true, vehiculos: true } }, true)
    expect(args.include.conductores).toBe(true)
    expect(args.include.vehiculos).toBe(true)
  })

  it('propaga el filtro a relaciones de muchos', () => {
    const modelo = modelos.find((item) =>
      item.fields.some((field) => field.kind === 'object' && field.isList && ['conductores', 'vehiculos'].includes(field.type))
    )
    expect(modelo).toBeDefined()
    const relacion = modelo!.fields.find((field) =>
      field.kind === 'object' && field.isList && ['conductores', 'vehiculos'].includes(field.type)
    )!

    const args = prepararArgumentosAuditoriaPesv(
      modelo!.name,
      { include: { [relacion.name]: true } },
      true
    )

    expect(JSON.stringify(args.include[relacion.name])).toContain('mostrar_auditoria')
  })

  it('filtra el registro raíz cuando su relación PESV más próxima es una lista', () => {
    const args = prepararArgumentosAuditoriaPesv('liquidacion_servicio', { where: { deleted_at: null } }, true)
    expect(JSON.stringify(args.where)).toContain('"some"')
    expect(JSON.stringify(args.where)).toContain('mostrar_auditoria')
  })

  it('deja íntegros los usuarios y notificaciones para no bloquear perfil ni sesiones', () => {
    const usuarios = prepararArgumentosAuditoriaPesv('usuarios', { where: { id: 'usuario-1' } }, true)
    const notificaciones = prepararArgumentosAuditoriaPesv('notificacion', { where: { usuario_id: 'usuario-1' } }, true)
    expect(usuarios.where).toEqual({ id: 'usuario-1' })
    expect(notificaciones.where).toEqual({ usuario_id: 'usuario-1' })
  })

  it('reemplaza el filtro SQL de ocultos por la marca PESV solo cuando el modo está activo', () => {
    const params: any = {
      args: [[
        'SELECT v.id FROM vehiculos v WHERE v.oculto = false AND v.estado = ',
        ''
      ], 'disponible']
    }

    transformarConsultaSql(params, true)
    expect(params.args[0].join('')).toContain('v.mostrar_auditoria = TRUE')
    expect(params.args[0].join('')).not.toContain('v.oculto')
  })

  it('conserva raw al reemplazar las cadenas de una consulta SQL etiquetada', () => {
    const strings = Object.assign(['SELECT c.id FROM conductores c WHERE c.oculto = false'], { raw: ['SELECT c.id FROM conductores c WHERE c.oculto = false'] })
    const params: any = { args: [strings] }
    transformarConsultaSql(params, true)
    expect(params.args[0].raw).toEqual(strings.raw)
    expect(params.args[0].join('')).toContain('c.mostrar_auditoria = TRUE')
  })

  it('transforma SQL Prisma.sql y descarta las consultas que buscaban entidades ocultas', () => {
    const consulta = Prisma.sql`SELECT c.id FROM conductores c WHERE c.oculto = false AND NOT EXISTS (SELECT 1 FROM vehiculos v WHERE v.oculto = true)`
    const params: any = { args: [consulta] }
    transformarConsultaSql(params, true)
    expect(params.args[0].strings.join(' ')).toContain('c.mostrar_auditoria = TRUE')
    expect(params.args[0].strings.join(' ')).toContain('FALSE')
    expect(params.args[0].strings.join(' ')).not.toContain('.oculto')
  })

  it('quita el filtro SQL de ocultos cuando el modo está apagado', () => {
    const params: any = {
      args: [[
        'SELECT c.id FROM conductores c WHERE c.oculto = false',
        ''
      ]]
    }

    transformarConsultaSql(params, false)
    expect(params.args[0].join('')).toContain('WHERE TRUE')
    expect(params.args[0].join('')).not.toContain('c.oculto')
  })
})
