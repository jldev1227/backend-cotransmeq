import { prisma } from '../../config/prisma'
import { emitNotificacion } from '../../sockets'

const db = prisma as any

function fechaBogota(): Date {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const parte = (tipo: string) => partes.find((item) => item.type === tipo)?.value ?? '01'
  return new Date(`${parte('year')}-${parte('month')}-${parte('day')}T00:00:00.000Z`)
}

/** Envía solo avisos dentro de la app; correo y WhatsApp quedan manuales en la interfaz. */
export async function ejecutarRecordatoriosHseq() {
  const hoy = fechaBogota()
  const limite = new Date(hoy)
  limite.setUTCDate(limite.getUTCDate() + 7)
  const tareas = await db.hseq_cronograma.findMany({
    where: {
      deleted_at: null,
      estado: { in: ['PROGRAMADA', 'EN_EJECUCION', 'REPROGRAMADA'] },
      fecha_programada: { gte: hoy, lte: limite },
    },
    include: { asignaciones: { where: { destinatario_tipo: 'ADMIN' }, select: { destinatario_id: true } } },
  })

  let enviados = 0
  for (const tarea of tareas) {
    const dias = Math.round((new Date(tarea.fecha_programada).getTime() - hoy.getTime()) / 86_400_000)
    const regla = dias <= 0 ? 'VENCE_HOY' : dias === 1 ? 'AVISO_DIA' : 'AVISO_SEMANA'
    const destinatarios = [...new Set([tarea.responsable_usuario_id, ...tarea.asignaciones.map((a: any) => a.destinatario_id)].filter(Boolean))] as string[]
    for (const usuarioId of destinatarios) {
      try {
        const notificacion = await db.$transaction(async (tx: any) => {
          const creada = await tx.notificacion.create({
            data: {
              usuario_id: usuarioId,
              tipo: 'GENERAL',
              titulo: regla === 'VENCE_HOY' ? 'Actividad HSEQ/PESV para hoy' : 'Actividad HSEQ/PESV próxima',
              mensaje: `${tarea.actividad} · ${new Date(tarea.fecha_programada).toLocaleDateString('es-CO', { timeZone: 'UTC' })}`,
              referencia_id: tarea.id,
              referencia_tipo: 'HSEQ_CRONOGRAMA',
            },
          })
          await tx.hseq_cronograma_recordatorio.create({ data: {
            cronograma_id: tarea.id, destinatario_tipo: 'ADMIN', destinatario_id: usuarioId, regla,
          } })
          return creada
        })
        emitNotificacion(notificacion)
        enviados++
      } catch (error: any) {
        // La clave única evita duplicar la alerta si dos instancias del backend corren el cron.
        if (error?.code !== 'P2002') throw error
      }
    }
  }
  return { tareas: tareas.length, enviados }
}
