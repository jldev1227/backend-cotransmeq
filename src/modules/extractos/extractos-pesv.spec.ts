import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { prisma } from '../../config/prisma'
import { conContextoAuditoriaPesv } from '../../lib/modo-auditoria-pesv'
import { aplicarPoliticaAuditoriaPesv } from '../../lib/politica-auditoria-pesv'
import { opcionesFormulario } from './extractos.service'

aplicarPoliticaAuditoriaPesv()

describe('opciones del extracto de contrato', () => {
	const sufijo = randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()
	const vehiculoActivoId = randomUUID()
	const vehiculoSegundoId = randomUUID()
	const vehiculoBorradoId = randomUUID()
	const conductorActivoId = randomUUID()
	const conductorSegundoId = randomUUID()
	const conductorBorradoId = randomUUID()

	afterAll(async () => {
		await prisma.vehiculos.deleteMany({ where: { id: { in: [vehiculoActivoId, vehiculoSegundoId, vehiculoBorradoId] } } })
		await prisma.conductores.deleteMany({ where: { id: { in: [conductorActivoId, conductorSegundoId, conductorBorradoId] } } })
	})

  it('ofrece todas las fichas no eliminadas con el modo auditoría apagado', async () => {
		const now = new Date()
		await prisma.vehiculos.createMany({
			data: [
				{
					id: vehiculoActivoId,
					placa: `ZW${sufijo}`,
					clase_vehiculo: 'PRUEBA',
          mostrar_auditoria: true,
					created_at: now,
					updated_at: now,
				},
				{
					id: vehiculoSegundoId,
					placa: `ZX${sufijo}`,
					clase_vehiculo: 'PRUEBA',
          mostrar_auditoria: false,
					created_at: now,
					updated_at: now,
				},
				{
					id: vehiculoBorradoId,
					placa: `ZY${sufijo}`,
					clase_vehiculo: 'PRUEBA',
					created_at: now,
					updated_at: now,
					deleted_at: now,
				},
			],
		})
		await prisma.conductores.createMany({
			data: [
				{
					id: conductorActivoId,
					nombre: `Conductor ${sufijo}`,
					apellido: 'Visible',
					tipo_identificacion: 'CC',
          mostrar_auditoria: true,
					created_at: now,
					updated_at: now,
				},
				{
					id: conductorSegundoId,
					nombre: `Conductor ${sufijo}`,
					apellido: 'Segundo',
					tipo_identificacion: 'CC',
          mostrar_auditoria: false,
					created_at: now,
					updated_at: now,
				},
				{
					id: conductorBorradoId,
					nombre: `Conductor ${sufijo}`,
					apellido: 'Papelera',
					tipo_identificacion: 'CC',
					created_at: now,
					updated_at: now,
					deleted_at: now,
				},
			],
		})

		const opciones = await opcionesFormulario()
		expect(opciones.vehiculos.map((vehiculo) => vehiculo.id)).toContain(vehiculoActivoId)
      expect(opciones.vehiculos.map((vehiculo) => vehiculo.id)).toContain(vehiculoSegundoId)
		expect(opciones.conductores.map((conductor) => conductor.id)).toContain(conductorActivoId)
      expect(opciones.conductores.map((conductor) => conductor.id)).toContain(conductorSegundoId)
		expect(opciones.vehiculos.map((vehiculo) => vehiculo.id)).not.toContain(vehiculoBorradoId)
		expect(opciones.conductores.map((conductor) => conductor.id)).not.toContain(conductorBorradoId)
	})

  it('filtra las opciones a fichas marcadas cuando el modo auditoría está activo', async () => {
    const opciones = await conContextoAuditoriaPesv(true, () => opcionesFormulario())
    expect(opciones.vehiculos.map((vehiculo) => vehiculo.id)).toContain(vehiculoActivoId)
    expect(opciones.conductores.map((conductor) => conductor.id)).toContain(conductorActivoId)
    expect(opciones.vehiculos.map((vehiculo) => vehiculo.id)).not.toContain(vehiculoSegundoId)
    expect(opciones.conductores.map((conductor) => conductor.id)).not.toContain(conductorSegundoId)
  })
})
