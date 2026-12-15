/** La ruta heredada de verificación sigue disponible, pero ya no consulta
 * huellas ni impide nuevos diligenciamientos desde el mismo dispositivo. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'

const db = vi.hoisted(() => ({
  formularios_asistencia: { findFirst: vi.fn() }
}))

vi.mock('../src/config/prisma', () => ({ prisma: db }))
vi.mock('../src/sockets', () => ({ getIo: () => ({ emit: () => {} }) }))
vi.mock('../src/middlewares/auth.middleware', () => ({ authMiddleware: async () => {} }))
vi.mock('../src/middlewares/permissions.middleware', () => ({ permisoPorMetodo: () => async () => {} }))

const TOKEN = 'a'.repeat(64)
const formulario = {
  id: '22222222-2222-4222-8222-222222222222',
  token: TOKEN,
  tematica: 'Charla de seguridad',
  objetivo: null,
  fecha: new Date('2026-10-11T15:00:00.000Z'),
  hora_inicio: '08:00',
  hora_finalizacion: '09:00',
  duracion_minutos: 60,
  tipo_evento: 'charla',
  tipo_evento_otro: null,
  lugar_sede: 'Sede',
  nombre_instructor: 'Instructor',
  activo: true,
  created_at: new Date('2026-10-11T15:00:00.000Z'),
  updated_at: new Date('2026-10-11T15:00:00.000Z'),
  deleted_at: null
}

let app: FastifyInstance
let ipSeq = 0
const otraIp = () => ({ 'cf-connecting-ip': `10.1.0.${++ipSeq}` })

beforeAll(async () => {
  const { asistenciasRoutes } = await import('../src/modules/asistencias/asistencias.routes')
  app = Fastify()
  await app.register(asistenciasRoutes, { prefix: '/api' })
  await app.ready()
})

afterAll(async () => {
  await app?.close()
})

beforeEach(() => {
  vi.clearAllMocks()
  db.formularios_asistencia.findFirst.mockResolvedValue(formulario)
})

describe('GET /api/public/asistencias/:token/verificar', () => {
  it('acepta la consulta sin huella y no marca la respuesta como bloqueada', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/public/asistencias/${TOKEN}/verificar` })

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      success: true,
      data: { respondido: false, nombre: null, fecha: null }
    })
  })

  it('mantiene compatibilidad con clientes antiguos sin usar su huella', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/public/asistencias/${TOKEN}/verificar?device_fingerprint=huella-antigua`
    })

    expect(res.statusCode).toBe(200)
    expect(res.json().data).toEqual({ respondido: false, nombre: null, fecha: null })
    expect(db.formularios_asistencia.findFirst).toHaveBeenCalledTimes(1)
  })

  it('devuelve 404 para un token desconocido', async () => {
    db.formularios_asistencia.findFirst.mockResolvedValue(null)
    const res = await app.inject({ method: 'GET', url: `/api/public/asistencias/${TOKEN}/verificar` })

    expect(res.statusCode).toBe(404)
  })

  it('conserva el límite de consultas por IP', async () => {
    const headers = otraIp()
    let ultimaRespuesta = 0
    for (let i = 0; i < 121; i++) {
      ultimaRespuesta = (
        await app.inject({
          method: 'GET',
          url: `/api/public/asistencias/${TOKEN}/verificar`,
          headers
        })
      ).statusCode
    }
    expect(ultimaRespuesta).toBe(429)
    expect(
      (await app.inject({ method: 'GET', url: `/api/public/asistencias/${TOKEN}/verificar`, headers: otraIp() })).statusCode
    ).toBe(200)
  })
})
