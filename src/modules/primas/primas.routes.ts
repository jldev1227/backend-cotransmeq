import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { PrimasController } from "./primas.controller";
import { authMiddleware } from "../../middlewares/auth.middleware";
import { permisoPorMetodo } from "../../middlewares/permissions.middleware";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { EmailService } from "../../services/email.service";
import { tokenPortalVigente } from "../conductor-portal/portal-token.service";
import { envioPrimasQueueService } from "../../queue/envio-primas-queue.service";
import { PrimasEnviosService } from "./primas-envios.service";
import { enviarPushConductor } from "../conductor-portal/conductor-push.service";

const MESES_NOMBRES = [
  '',
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre'
];

export async function primasRoutes(app: FastifyInstance) {
  // Todas las rutas de primas requieren autenticación
  app.addHook("onRequest", authMiddleware);
  /// Hasta oct-2026 este archivo solo pedía sesión: cualquiera del equipo (o un
  /// conductor con su enlace) leía y escribía aquí. Lectura y escritura del módulo `nomina`.
  app.addHook("preHandler", permisoPorMetodo("nomina"));

  // GET /api/primas - Obtener todas las primas
  app.get("/primas", PrimasController.obtenerTodas);

  // GET /api/primas/buscar - Buscar primas por conductor y período
  app.get("/primas/buscar", PrimasController.buscarPorConductorPeriodo);

  // Control persistente de disponibilidad en el portal del conductor.
  app.patch("/primas/portal-visible", async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { primaIds?: string[]; visible?: boolean };
    const ids = Array.isArray(body?.primaIds)
      ? [...new Set(body.primaIds.filter((id) => typeof id === "string" && id.length > 0))].slice(0, 150)
      : [];
    if (!ids.length || typeof body?.visible !== "boolean") {
      return reply.status(400).send({ success: false, message: "Indica las primas y su estado de visibilidad." });
    }
    const result = await prisma.primas.updateMany({
      where: { id: { in: ids }, deleted_at: null },
      data: { visible_portal: body.visible }
    });
    return reply.send({ success: true, data: { updated: result.count, visible: body.visible } });
  });

  // Cola de correo, independiente del aviso in app.
  app.post("/primas/enviar/cola", async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { primasIds?: string[] };
    const ids = Array.isArray(body?.primasIds) ? [...new Set(body.primasIds)].slice(0, 150) : [];
    if (!ids.length) return reply.status(400).send({ success: false, message: "Selecciona al menos una prima." });
    const actor = (request as any).user ?? {};
    const userId = String(actor.id ?? actor.sub ?? "");
    if (!userId) return reply.status(401).send({ success: false, message: "Sesión no válida." });
    try {
      const jobId = envioPrimasQueueService.encolar(ids, userId, String(actor.nombre ?? actor.name ?? "Usuario"));
      return reply.send({ success: true, data: { job_id: jobId, total: ids.length } });
    } catch (error: any) {
      return reply.status(409).send({ success: false, message: error.message ?? "No se pudo encolar el envío." });
    }
  });

  app.get("/primas/envios/job/:jobId", async (request: FastifyRequest, reply: FastifyReply) => {
    const { jobId } = request.params as { jobId: string };
    const job = envioPrimasQueueService.estado(jobId);
    if (!job) return reply.status(404).send({ success: false, message: "El envío ya no está disponible." });
    const actor = (request as any).user ?? {};
    if (job.userId !== String(actor.id ?? actor.sub ?? "")) return reply.status(404).send({ success: false, message: "El envío ya no está disponible." });
    return reply.send({ success: true, data: job });
  });

  app.get("/primas/:id/envios", async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    return reply.send({ success: true, data: await PrimasEnviosService.historial(id) });
  });

  // Aviso in app/push es manual y puede repetirse sin volver a enviar el correo.
  app.post("/primas/notificar", async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { primasIds?: string[] };
    const ids = Array.isArray(body?.primasIds) ? [...new Set(body.primasIds)].slice(0, 150) : [];
    if (!ids.length) return reply.status(400).send({ success: false, message: "Selecciona al menos una prima." });
    const primas = await prisma.primas.findMany({
      where: { id: { in: ids }, deleted_at: null },
      include: { conductores: { select: { id: true, nombre: true, apellido: true } } },
    });
    const resultados = [];
    for (const prima of primas) {
      const conductor = prima.conductores;
      const periodo = `${MESES_NOMBRES[prima.mes] ?? prima.mes} ${prima.anio}`;
      const titulo = "Tu prima está disponible para firma";
      const cuerpo = `Consulta y firma el desprendible de prima de ${periodo}.`;
      const datos = { type: "PRIMA_DISPONIBLE", route: `/primas/${prima.id}`, tab: "primas", prima_id: prima.id };
      const inbox = await prisma.conductor_notification.create({ data: { conductor_id: conductor.id, prima_id: prima.id, tipo: "PRIMA_DISPONIBLE", titulo, cuerpo, datos } });
      const push = await enviarPushConductor({ conductorId: conductor.id, notificacionId: inbox.id, titulo, cuerpo, datos, canal: "nomina" });
      resultados.push({ primaId: prima.id, conductor: `${conductor.nombre} ${conductor.apellido ?? ""}`.trim(), estado: push });
    }
    return reply.send({ success: true, data: { total: resultados.length, resultados } });
  });

  app.get("/primas/:id/notificaciones", async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const data = await prisma.conductor_notification.findMany({ where: { prima_id: id }, orderBy: { created_at: "desc" }, take: 50 });
    return reply.send({ success: true, data });
  });

  // GET /api/primas/:id/firma-enriquecida - Firma con fallback a nómina (auth admin)
  // Debe declararse ANTES que /primas/:id para que no la capture el wildcard
  app.get(
    "/primas/:id/firma-enriquecida",
    PrimasController.obtenerFirmaEnriquecida
  );

  // GET /api/primas/:id - Obtener una prima por ID
  app.get("/primas/:id", PrimasController.obtenerPorId);

  // POST /api/primas - Crear nueva prima
  app.post("/primas", PrimasController.crear);

  // PUT /api/primas/:id - Actualizar prima
  app.put("/primas/:id", PrimasController.actualizar);

  // DELETE /api/primas/:id - Eliminar (soft delete) prima
  app.delete("/primas/:id", PrimasController.eliminar);

  // POST /api/primas/enviar - Enviar email de notificación de primas
  app.post(
    "/primas/enviar",
    {
      schema: {
        description:
          "Enviar notificación de primas por email a los conductores",
        tags: ["primas"],
        body: {
          type: "object",
          required: ["primasIds"],
          properties: {
            primasIds: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
              maxItems: 100
            }
          }
        }
      }
    },
    async (
      request: FastifyRequest<{ Body: { primasIds: string[] } }>,
      reply: FastifyReply
    ) => {
      try {
        const { primasIds } = request.body;
        const frontendUrl = env.FRONTEND_URL || "http://localhost:5173";

        const primas = await prisma.primas.findMany({
          where: { id: { in: primasIds }, deleted_at: null },
          include: {
            conductores: {
              select: {
                id: true,
                nombre: true,
                apellido: true,
                email: true,
                numero_identificacion: true
              }
            }
          }
        });

        if (primas.length === 0) {
          return reply
            .status(404)
            .send({ success: false, message: "No se encontraron primas" });
        }

        let enviados = 0;
        let errores = 0;
        const resultados: Array<{
          primaId: string;
          conductor: string;
          email: string | null;
          status: "enviado" | "error";
          message?: string;
        }> = [];

        for (const p of primas) {
          const conductor = p.conductores;
          const nombreCompleto =
            `${conductor?.nombre || ""} ${conductor?.apellido || ""}`.trim() ||
            "Conductor";
          const email = conductor?.email || null;

          if (!email) {
            errores++;
            resultados.push({
              primaId: p.id,
              conductor: nombreCompleto,
              email: null,
              status: "error",
              message: "El conductor no tiene email registrado"
            });
            continue;
          }

          try {
            // 1) Reutilizar el token del portal vigente o generar uno (30 días).
            /// `tokenPortalVigente` y no una búsqueda propia: esta copia tomaba
            /// cualquier token vigente sin mirar el tipo, y podía mandar el del
            /// reporte de días laborados, que el portal rechaza.
            const portalToken = await tokenPortalVigente({
              id: conductor!.id,
              numero_identificacion: conductor!.numero_identificacion,
              nombre: conductor!.nombre,
              apellido: conductor!.apellido || ""
            });

            const portalLink = `${frontendUrl}/public/portal?token=${encodeURIComponent(
              portalToken
            )}&prima=${p.id}&tab=primas`;

            const periodo = `mes de ${MESES_NOMBRES[p.mes] || p.mes} ${p.anio}`;
            const monto = new Intl.NumberFormat("es-CO", {
              style: "currency",
              currency: "COP",
              minimumFractionDigits: 0,
              maximumFractionDigits: 0
            }).format(Number(p.prima) || 0);

            await EmailService.sendPrimaNotification({
              to: email,
              conductorNombre: nombreCompleto,
              periodo,
              monto,
              portalLink
            });

            enviados++;
            resultados.push({
              primaId: p.id,
              conductor: nombreCompleto,
              email,
              status: "enviado"
            });
          } catch (err: any) {
            request.log.error(
              { error: err, primaId: p.id },
              "Error enviando email de prima"
            );
            errores++;
            resultados.push({
              primaId: p.id,
              conductor: nombreCompleto,
              email,
              status: "error",
              message: err.message || "Error al enviar email"
            });
          }
        }

        return reply.send({
          success: true,
          message: `${enviados} email(s) enviado(s), ${errores} error(es)`,
          data: { enviados, errores, total: primas.length, resultados }
        });
      } catch (err: any) {
        request.log.error({ error: err }, "Error en /api/primas/enviar");
        return reply.status(500).send({
          success: false,
          message: err.message || "Error al enviar emails de primas"
        });
      }
    }
  );
}

export default primasRoutes;
