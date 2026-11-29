import { CronJob } from 'cron'
import { ejecutarRecordatoriosHseq } from '../modules/hseq/hseq.recordatorios.service'
import { logger } from '../utils/logger'

export function startHseqRecordatoriosCron() {
  const job = new CronJob('0 8 * * *', async () => {
    try {
      const resultado = await ejecutarRecordatoriosHseq()
      if (resultado.enviados) logger.info(resultado, 'Recordatorios HSEQ/PESV enviados')
    } catch (error) {
      logger.error({ err: error }, 'No se pudieron enviar los recordatorios HSEQ/PESV')
    }
  }, null, false, 'America/Bogota')
  job.start()
  return job
}
