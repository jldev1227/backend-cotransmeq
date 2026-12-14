import { randomUUID } from 'crypto';
import { prisma } from '../config/prisma';
import { EmailService, getEmailFrontendUrl } from '../services/email.service';
import { tokenPortalVigente } from '../modules/conductor-portal/portal-token.service';
import { PrimasEnviosService } from '../modules/primas/primas-envios.service';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const JOB_TTL_MS = 10 * 60 * 1000;
type Emitter = (target: { userId?: string; room?: string }, event: string, data: unknown) => void;
type Job = { id: string; userId: string; userName: string; status: 'queued'|'running'|'complete'|'error'; total: number; hechos: number; progress: number; result: unknown[]; error?: string; ids: string[]; createdAt: number; finishedAt?: number };

class EnvioPrimasQueueService {
  private jobs = new Map<string, Job>();
  private queue: Job[] = [];
  private running = false;
  private emitFn: Emitter | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  setEmitter(fn: Emitter) { this.emitFn = fn; }
  private emit(userId: string, event: string, data: unknown) { this.emitFn?.({ userId }, event, data); }
  encolar(ids: string[], userId: string, userName = userId) {
    if (this.queue.length >= 5) throw new Error('Hay demasiados envíos de primas en cola. Intenta en unos minutos.');
    const job: Job = { id: randomUUID(), userId, userName, status: 'queued', total: ids.length, hechos: 0, progress: 0, result: [], ids, createdAt: Date.now() };
    this.jobs.set(job.id, job); this.queue.push(job); this.emit(userId, 'envio-primas:queued', { job_id: job.id, total: job.total }); void this.procesar();
    this.programarLimpieza();
    return job.id;
  }
  estado(id: string) { return this.jobs.get(id) ?? null; }
  private programarLimpieza() {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      const limite = Date.now() - JOB_TTL_MS;
      for (const [id, job] of this.jobs) {
        if ((job.finishedAt ?? job.createdAt) < limite) this.jobs.delete(id);
      }
      if (this.jobs.size === 0 && this.cleanupTimer) {
        clearInterval(this.cleanupTimer);
        this.cleanupTimer = null;
      }
    }, 60_000);
    this.cleanupTimer.unref?.();
  }
  private async procesar() {
    if (this.running) return;
    const job = this.queue.shift(); if (!job) return;
    this.running = true; job.status = 'running'; this.emit(job.userId, 'envio-primas:start', { job_id: job.id, total: job.total });
    try {
      for (const primaId of job.ids) {
        const prima = await prisma.primas.findFirst({ where: { id: primaId, deleted_at: null }, include: { conductores: { select: { id: true, nombre: true, apellido: true, email: true, numero_identificacion: true } } } });
        const c = prima?.conductores; const nombre = `${c?.nombre ?? ''} ${c?.apellido ?? ''}`.trim() || 'Conductor';
        let registro: { id: string } | null = null;
        try {
          if (!prima || !c) throw new Error('La prima o el conductor ya no están disponibles.');
          if (!c.email) throw new Error('El conductor no tiene correo registrado.');
          const periodo = `mes de ${MESES[prima.mes - 1] ?? prima.mes} ${prima.anio}`;
          const token = await tokenPortalVigente({ id: c.id, numero_identificacion: c.numero_identificacion, nombre: c.nombre, apellido: c.apellido ?? '' });
          const link = `${getEmailFrontendUrl()}/public/portal?token=${encodeURIComponent(token)}&prima=${prima.id}&tab=primas`;
          const asunto = `💰 Tu Liquidación de Prima — ${periodo}`;
          registro = await PrimasEnviosService.registrar({ prima_id: prima.id, conductor_id: c.id, email_destino: c.email, asunto, userId: job.userId, userName: job.userName });
          // Usa la plantilla de prima (misma identidad visual del correo de nómina)
          // y conserva su BCC NOTIF_BCC_EMAIL configurado en EmailService.
          const result = await EmailService.sendPrimaNotification({ to: c.email, conductorNombre: nombre, periodo, monto: '', portalLink: link });
          await PrimasEnviosService.enviado(registro.id, (result as any)?.proveedor ?? 'email', (result as any)?.id ?? null);
          job.result.push({ primaId, conductor: nombre, email: c.email, estado: 'ENVIADO' });
        } catch (e: any) {
          if (registro) await PrimasEnviosService.error(registro.id, e?.message ?? 'Error al enviar correo').catch(() => undefined);
          job.result.push({ primaId, conductor: nombre, email: c?.email ?? null, estado: 'ERROR', error: e?.message ?? 'Error al enviar correo' });
        }
        job.hechos++; job.progress = Math.round(job.hechos / job.total * 100);
        this.emit(job.userId, 'envio-primas:progress', { job_id: job.id, current: job.hechos, total: job.total, progress: job.progress, result: job.result.at(-1) });
        if (job.hechos < job.total) await wait(600);
      }
      job.status = 'complete'; job.progress = 100; job.finishedAt = Date.now(); this.emit(job.userId, 'envio-primas:complete', { job_id: job.id, resultados: job.result });
    } catch (e: any) { job.status = 'error'; job.error = e?.message ?? 'Error en el envío'; job.finishedAt = Date.now(); this.emit(job.userId, 'envio-primas:error', { job_id: job.id, error: job.error }); }
    finally { job.ids = []; this.running = false; void this.procesar(); }
  }
}
export const envioPrimasQueueService = new EnvioPrimasQueueService();
