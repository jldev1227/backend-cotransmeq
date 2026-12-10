import { beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import AdmZip from 'adm-zip'
import { Readable } from 'stream'
import { getS3ObjectStream } from '../src/config/aws'
import { obtenerPermisosRutas } from '../src/services/permisos-rutas.service'
const mocks = vi.hoisted(() => ({ db: {} as any }))
vi.mock('../src/config/prisma', () => ({ prisma: mocks.db }))
vi.mock('../src/config/aws', () => ({ getS3ObjectStream: vi.fn(), getS3SignedUrl: vi.fn(async () => 'https://example.test/preview'), getS3DownloadUrl: vi.fn(async () => 'https://example.test/download') }))
vi.mock('../src/services/permisos-rutas.service', () => ({ obtenerPermisosRutas: vi.fn(async () => ({ 'plan-trabajo': 'read' })) }))
vi.mock('../src/sockets', () => ({ emitNotificacion: vi.fn(), emitirAvisoConductor: vi.fn() }))
import { hseqGestionRoutes, nombreDocumental, sincronizarRevision } from '../src/modules/hseq/hseq-gestion.routes'

async function app(area: string) {
 vi.mocked(obtenerPermisosRutas).mockResolvedValue(area === 'operaciones' ? { 'plan-trabajo': 'read' } : null)
 const server = Fastify()
 server.addHook('onRequest', async (r: any) => { r.user = { id: 'user', area: [area], permisos_rutas: area === 'operaciones' ? { 'plan-trabajo': 'read' } : null } })
 server.setErrorHandler((e: any, _r, reply) => reply.code(e.statusCode || 500).send({ message: e.message }))
 await hseqGestionRoutes(server)
 return server
}
const cotra = process.cwd().includes('backend-cotransmeq')
beforeEach(() => {
 for (const key of Object.keys(mocks.db)) delete mocks.db[key]
 mocks.db.usuarios = { count: vi.fn().mockResolvedValue(1) }; mocks.db.conductores = { count: vi.fn().mockResolvedValue(1) };
 mocks.db.hseq_asignacion = { findFirst: vi.fn(), update: vi.fn() }
 mocks.db.hseq_requisito = { count: vi.fn().mockResolvedValue(1) }
 mocks.db.hseq_evidencia = { findFirst: vi.fn() }
 mocks.db.$transaction = vi.fn(async (fn: any) => fn(mocks.db))
})
describe('Permisos PESV y archivos documentales', () => {
 it('permite consultar la entrega a operaciones', async () => {
  mocks.db.hseq_evidencia.findFirst.mockResolvedValue({ id: 'ev', archivos: [] })
  mocks.db.hseq_auditoria = { findMany: vi.fn().mockResolvedValue([]) }
  const server = await app('operaciones')
  const r = await server.inject({ method: 'GET', url: '/hseq/evidencias/ev/detalle' })
  expect(r.statusCode).toBe(200)
  await server.close()
 })
 it('impide modificar asignación, revisión documental y destinatarios con consulta', async () => {
  const server = await app('operaciones')
  for (const url of ['/hseq/asignaciones/asig', '/hseq/archivos/archivo/metadatos']) {
   const r = await server.inject({ method: 'PATCH', url, payload: {} })
   expect([403,404]).toContain(r.statusCode)
  }
  expect(mocks.db.hseq_asignacion.update).not.toHaveBeenCalled()
  await server.close()
 })
 it('normaliza fecha real, descripción y extensión original sin inventar fecha', () => {
  expect(nombreDocumental({ nombre_archivo: 'ACTA_ASESORIA_SST.pdf', fecha_documento: '2026-10-16', descripcion_corta: 'ACTA ASESORÍA TÉCNICA SST TRANSMERALDA' })).toBe('2026-10-16, Acta Asesoría Técnica SST Transmeralda.pdf')
  expect(nombreDocumental({ nombre_archivo: 'REPORTE_FINAL.xlsx' })).toBe('Sin fecha verificada, Reporte Final.xlsx')
  expect(nombreDocumental({ nombre_archivo: 'Archivo.DOCX', descripcion_corta: '../../INFORME' })).not.toMatch(/\//)
 })
 it('impide cambiar calendario con entregas existentes antes de escribir', async () => {
  mocks.db.hseq_asignacion.findFirst.mockResolvedValue({ id: 'a', vigencia: 2026, fecha_inicio: new Date('2026-01-01T00:00:00.000Z'), frecuencia: 'MENSUAL', destinatarios: [{ [cotra ? 'seguimientos' : 'periodos']: [{ evidencia_id: 'ev' }] }] })
  const server = await app('hseq')
  const r = await server.inject({ method: 'PATCH', url: '/hseq/asignaciones/a', payload: { actividad: 'Capacitación', documento: 'Acta', requisito_ids: ['req'], vigencia: 2026, frecuencia: 'ANUAL', destinatarios: [{ tipo: 'ADMIN', nombre: 'Persona', destinatario_id: 'p', id: 'p' }] } })
  expect(r.statusCode).toBe(400)
  expect(r.json().message).toContain('entregas')
  expect(mocks.db.hseq_asignacion.update).not.toHaveBeenCalled()
  await server.close()
 })
 it('edita sin borrar entregas y retira destinatarios conservando sus periodos', async () => {
  mocks.db.hseq_asignacion.findFirst.mockResolvedValue({ id: 'a', vigencia: 2026, fecha_inicio: new Date('2026-01-01T00:00:00.000Z'), frecuencia: 'ANUAL', destinatarios: [{ id: 'old', tipo: 'ADMIN', destinatario_tipo: 'ADMIN', destinatario_id: 'old-person', nombre: 'Anterior', [cotra ? 'seguimientos' : 'periodos']: [{ evidencia_id: 'evidencia-anterior' }] }] })
  mocks.db.hseq_asignacion.update.mockResolvedValue({ id: 'a', actividad: 'Actividad editada', documento: 'Acta' })
  mocks.db.hseq_asignacion_requisito = { deleteMany: vi.fn(), createMany: vi.fn() }
  mocks.db.hseq_asignacion_destinatario = { update: vi.fn(), create: vi.fn().mockResolvedValue({ id: 'new' }), findMany: vi.fn().mockResolvedValue([]) }
  mocks.db.hseq_asignacion_seguimiento = { upsert: vi.fn(), deleteMany: vi.fn() }
  mocks.db.hseq_auditoria = { create: vi.fn() }
  const server = await app('hseq')
  const r = await server.inject({ method: 'PATCH', url: '/hseq/asignaciones/a', payload: { actividad: 'Actividad editada', documento: 'Acta', requisito_ids: ['req'], vigencia: 2026, frecuencia: 'ANUAL', destinatarios: [{ tipo: 'ADMIN', nombre: 'Nuevo', destinatario_id: 'new-person', id: 'new-person' }] } })
  expect(r.statusCode).toBe(200)
  expect(mocks.db.hseq_asignacion_destinatario.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'old' }, data: { retirado_at: expect.any(Date) } }))
  expect(mocks.db.hseq_asignacion_seguimiento.deleteMany).not.toHaveBeenCalled()
  expect(mocks.db.hseq_asignacion_seguimiento.upsert).toHaveBeenCalledTimes(1)
  await server.close()
 })
 it('descarga ZIP en consulta con nombres documentales, extensión y consecutivos', async () => {
  mocks.db.hseq_evidencia_archivo = { findMany: vi.fn().mockResolvedValue([
   { id: '1', s3_key: 'one', nombre_archivo: 'ACTA_SST.pdf', fecha_documento: '2026-10-16' },
   { id: '2', s3_key: 'two', nombre_archivo: 'ACTA_SST.pdf', fecha_documento: '2026-10-16' }
  ]) }
  vi.mocked(getS3ObjectStream).mockImplementation(async () => Readable.from(Buffer.from('Documento original')))
  const server = await app('operaciones')
  const r = await server.inject({ method: 'GET', url: '/hseq/exportar.zip?vigencia=2026' })
  expect(r.statusCode).toBe(200)
  const zip = new AdmZip(r.rawPayload)
  expect(zip.getEntries().map(e => e.entryName)).toEqual(['2026-10-16, Acta SST.pdf', '2026-10-16, Acta SST (2).pdf'])
  expect(zip.getEntries().map(e => e.getData().toString())).toEqual(['Documento original', 'Documento original'])
  expect(mocks.db.hseq_evidencia_archivo.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ estado: 'VERIFICADO' }) }))
  await server.close()
 })
 it('exige motivo al solicitar ajuste y sincroniza seguimiento y evidencia', async () => {
  const tx = { hseq_evidencia_requisito: { updateMany: vi.fn() }, hseq_evidencia: { update: vi.fn() }, hseq_asignacion_seguimiento: { updateMany: vi.fn() } }
  await expect(sincronizarRevision(tx, 'ev', 'REQUIERE_AJUSTE', '', 'u')).rejects.toThrow('motivo')
  expect(tx.hseq_evidencia.update).not.toHaveBeenCalled()
  await sincronizarRevision(tx, 'ev', 'REQUIERE_AJUSTE', 'Falta la firma', 'u')
  expect(tx.hseq_asignacion_seguimiento.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { estado: 'REQUIERE_AJUSTE', observacion: 'Falta la firma' } }))
 })
 it('descarta el último archivo con auditoría y solicita nuevo cargue', async () => {
  mocks.db.hseq_evidencia_archivo = {
   findFirst: vi.fn().mockResolvedValue({ id: 'file', evidencia_id: 'ev', estado: 'VERIFICADO', evidencia: { estado: 'CARGADA' } }),
   update: vi.fn(), count: vi.fn().mockResolvedValue(0)
  }
  mocks.db.hseq_evidencia.update = vi.fn()
  mocks.db.hseq_evidencia_requisito = { updateMany: vi.fn() }
  mocks.db.hseq_asignacion_seguimiento = { updateMany: vi.fn(), findMany: vi.fn().mockResolvedValue([]) }
  mocks.db.hseq_auditoria = { create: vi.fn() }
  const server = await app('hseq')
  const r = await server.inject({ method: 'POST', url: '/hseq/archivos/file/descartar', payload: { motivo: 'Archivo ilegible' } })
  expect(r.statusCode).toBe(200)
  expect(r.json().data.requiere_ajuste).toBe(true)
  expect(mocks.db.hseq_evidencia_archivo.update).toHaveBeenCalledWith({ where: { id: 'file' }, data: { estado: 'DESCARTADO' } })
  expect(mocks.db.hseq_asignacion_seguimiento.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { estado: 'REQUIERE_AJUSTE', observacion: 'Archivo ilegible' } }))
  expect(mocks.db.hseq_auditoria.create).toHaveBeenCalled()
  await server.close()
 })
})
