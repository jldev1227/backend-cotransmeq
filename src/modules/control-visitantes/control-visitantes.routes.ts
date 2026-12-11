import type { FastifyInstance } from 'fastify'
import { z, ZodError } from 'zod'
import { randomUUID } from 'node:crypto'
import { prisma } from '../../config/prisma'
import { authMiddleware } from '../../middlewares/auth.middleware'
import { requirePermission } from '../../middlewares/permissions.middleware'
import { ipCliente } from '../../utils/limitador'
import { excedeLimite } from '../solicitudes-web/limitador'

const texto = (max: number) => z.string().trim().min(1).max(max)
const entrada = z.object({
  nombre: texto(180), documento: texto(40), empresa: texto(180),
  rh: z.enum(['A+', 'A-', 'AB+', 'AB-', 'B+', 'B-', 'O+', 'O-']),
  eps: texto(180), arl: texto(180), alergias: texto(500),
  cirugia_o_gripa: z.boolean(), gestion: texto(500), pertenencias: texto(500),
  funcionario_visitado: z.string().trim().max(180).nullable().optional(),
  contacto_emergencia: texto(180), telefono_emergencia: texto(30),
  autorizacion_datos: z.literal(true)
}).strict()

export async function controlVisitantesRoutes(app: FastifyInstance) {
  app.post('/public/control-visitantes', async (request, reply) => {
    const ip = ipCliente(request)
    if (ip && excedeLimite(`visitantes:${ip}`, 20, 3_600_000)) {
      return reply.status(429).send({ success: false, message: 'Demasiados registros. Intenta más tarde.' })
    }
    try {
      const data = entrada.parse(request.body)
      const { id, created_at } = await prisma.control_visitantes.create({
        data: {
          id: randomUUID(),
          nombre: data.nombre!, documento: data.documento!, empresa: data.empresa!,
          rh: data.rh!, eps: data.eps!, arl: data.arl!, alergias: data.alergias!,
          cirugia_o_gripa: data.cirugia_o_gripa!, gestion: data.gestion!,
          pertenencias: data.pertenencias!, funcionario_visitado: data.funcionario_visitado || null,
          contacto_emergencia: data.contacto_emergencia!,
          telefono_emergencia: data.telefono_emergencia!, autorizacion_datos: true
        }
      })
      return reply.status(201).send({ success: true, id, created_at })
    } catch (error) {
      if (error instanceof ZodError) return reply.status(422).send({ success: false, message: 'Revisa los campos obligatorios y la autorización de datos.' })
      request.log.error({ error }, 'No se pudo guardar el ingreso del visitante')
      return reply.status(500).send({ success: false, message: 'No se pudo guardar el registro.' })
    }
  })

  app.get('/control-visitantes', {
    onRequest: authMiddleware,
    preHandler: requirePermission('control-visitantes', 'read')
  }, async (request, reply) => {
    const query = z.object({
      q: z.string().max(180).optional(),
      pagina: z.coerce.number().int().min(1).default(1),
      limite: z.coerce.number().int().min(1).max(100).default(25)
    }).safeParse(request.query)
    if (!query.success) return reply.status(422).send({ success: false, message: 'Filtros inválidos.' })
    const { q, pagina, limite } = query.data
    const where = q ? { OR: [
      { nombre: { contains: q, mode: 'insensitive' as const } },
      { documento: { contains: q, mode: 'insensitive' as const } },
      { empresa: { contains: q, mode: 'insensitive' as const } }
    ] } : {}
    const [registros, total] = await prisma.$transaction([
      prisma.control_visitantes.findMany({ where, orderBy: { created_at: 'desc' }, skip: (pagina - 1) * limite, take: limite }),
      prisma.control_visitantes.count({ where })
    ])
    return reply.send({ success: true, registros, total, pagina, limite })
  })
}
