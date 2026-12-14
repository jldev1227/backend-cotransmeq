import { prisma } from '../../config/prisma';

export const PrimasEnviosService = {
  async registrar(params: { prima_id: string; conductor_id: string; email_destino: string; asunto: string; userId: string; userName: string }) {
    return prisma.prima_envio.create({
      data: {
        prima_id: params.prima_id,
        conductor_id: params.conductor_id,
        email_destino: params.email_destino,
        asunto: params.asunto,
        enviado_por_id: params.userId,
        enviado_por: params.userName,
        estado: 'ENVIANDO',
      },
      select: { id: true },
    });
  },
  async enviado(id: string, proveedor: string, messageId?: string | null) {
    return prisma.prima_envio.update({
      where: { id },
      data: { estado: 'ENVIADO', proveedor, message_id: messageId ?? null, enviado_at: new Date(), error: null },
    });
  },
  async error(id: string, message: string) {
    return prisma.prima_envio.update({ where: { id }, data: { estado: 'ERROR', error: message.slice(0, 2000) } });
  },
  async historial(primaId: string) {
    return prisma.prima_envio.findMany({ where: { prima_id: primaId }, orderBy: { created_at: 'desc' }, take: 50 });
  },
};
