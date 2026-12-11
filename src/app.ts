import fastify from 'fastify'
import helmet from '@fastify/helmet'
import cors from '@fastify/cors'
import swagger from '@fastify/swagger'
import multipart from '@fastify/multipart'
import staticFiles from '@fastify/static'
import * as path from 'path'
import { env } from './config/env'
import { prisma } from './config/prisma'
import { conContextoAuditoriaPesv } from './lib/modo-auditoria-pesv'
import { aplicarPoliticaAuditoriaPesv } from './lib/politica-auditoria-pesv'
import { logger } from './utils/logger'
import { instalarSentry } from './lib/sentry'
import { sinCredenciales } from './lib/sin-credenciales'
import { authRoutes } from './modules/auth/auth.routes'
import { actividadRoutes } from './modules/actividad/actividad.routes'
import { instalarRegistroActividad } from './modules/actividad/registro-actividad.service'
import { dashboardRoutes } from './modules/dashboard/dashboard.routes'
import { usuariosRoutes } from './modules/usuarios/usuarios.routes'
import { vehiculosRoutes } from './modules/vehiculos/vehiculos.routes'
import { vehiculosDocumentosRoutes } from './modules/vehiculos-documentos/vehiculos-documentos.routes'
import { incidentesRoutes } from './modules/incidentes/incidentes.routes'
import { combustibleRoutes } from './modules/combustible/combustible.routes'
import { serviciosRoutes } from './modules/servicios/servicios.routes'
import { clientesRoutes } from './modules/clientes/clientes.routes'
import { municipiosRoutes } from './modules/municipios/municipios.routes'
import { conductoresRoutes } from './modules/conductores/conductores.routes'
import { conductoresDocumentosRoutes } from './modules/conductores-documentos/conductores-documentos.routes'
import { asistenciasRoutes } from './modules/asistencias/asistencias.routes'
import { controlVisitantesRoutes } from './modules/control-visitantes/control-visitantes.routes'
import { accionesCorrectivasRoutes } from './modules/acciones-correctivas/acciones-correctivas.routes'
import { hseqRoutes } from './modules/hseq/hseq.routes'
import { hseqMisActividadesRoutes } from './modules/hseq/hseq-mis-actividades.routes'
import { recargosRoutes } from './modules/recargos/recargos.routes'
import { documentosRoutes } from './modules/documentos/documentos.routes'
import { documentosCompartidosRoutes } from './modules/documentos/documentos-compartidos.routes'
import { evaluacionesRoutes } from './modules/evaluaciones/evaluacion.routes'
import { liquidacionesRoutes } from './modules/liquidaciones/liquidaciones.routes'
import { primasRoutes } from './modules/primas/primas.routes'
import { extractosRoutes } from './modules/extractos/extractos.routes'
import { extractosPublicRoutes } from './modules/extractos/extractos-public.routes'
import { salidasNCRoutes } from './modules/salidas-nc/salidas-nc.routes'
import { liquidacionesServiciosRoutes } from './modules/liquidaciones-servicios/liquidaciones-servicios.routes'
import { operadorasRoutes } from './modules/operadoras/operadoras.routes'
import { induccionesRoutes } from './modules/inducciones/inducciones.routes'
import { diasLaboradosRoutes } from './modules/dias-laborados/dias-laborados.routes'
import { desprendibleFirmaRoutes } from './modules/liquidaciones/desprendible-firma.routes'
import { conductorPortalRoutes } from './modules/conductor-portal/conductor-portal.routes'
import { notificacionesRoutes } from './modules/notificaciones/notificaciones.routes'
import { contabilidadRoutes } from './modules/contabilidad/contabilidad.routes'
import { certificadosTributariosRoutes } from './modules/certificados-tributarios/certificados.routes'
import { tipoCertificadoRoutes } from './modules/certificados-tributarios/tipo-certificado.controller'
import { certificadoArchivoRoutes } from './modules/certificados-tributarios/certificado-archivo.controller'
import { certificacionEnvioRoutes } from './modules/certificados-tributarios/certificacion-envio.controller'
import { certificadosTerceroPublicRoutes } from './modules/certificados-tributarios/certificados-tercero-public.routes'
import { facturacionLiquidacionesRoutes } from './modules/facturacion-liquidaciones/facturacion-liquidaciones.routes'
import { carteraRoutes } from './modules/cartera/cartera.routes'
import { liquidacionesTercerosPagosRoutes } from './modules/liquidaciones-terceros-pagos/liquidaciones-terceros-pagos.routes'
import { tercerosRoutes } from './modules/terceros/terceros.routes'
import { sesionesRoutes } from './modules/sesiones/sesiones.routes'
import { liquidacionesTercerosRoutes } from './modules/liquidaciones-terceros/liquidaciones-terceros.routes'
import { pdfRoutes } from './modules/pdf/pdf.routes'
import { liquidacionesTercerosDescuentosRoutes } from './modules/liquidaciones-terceros-descuentos/liquidaciones-terceros-descuentos.routes'
import { nominaCanvasRoutes } from './modules/nomina-canvas/nomina-canvas.routes'
import {
  recorridosCanvasRoutes,
  recorridosSnapshotsCronRoutes,
} from './modules/recorridos-canvas/recorridos-canvas.routes'
import { liquidacionesTercerosPdfRoutes } from './modules/liquidaciones-terceros-pdf/liquidaciones-terceros-pdf.routes'
import { liquidacionesTercerosEnviosRoutes } from './modules/liquidaciones-terceros-envios/liquidaciones-terceros-envios.routes'
import { liquidacionesTercerosOcasionalRoutes } from './modules/liquidaciones-terceros-ocasional/liquidaciones-terceros-ocasional.routes'
import { canvasAnotacionesRoutes } from './modules/canvas-anotaciones/canvas-anotaciones.routes'
import { canvasCambiosRoutes } from './modules/canvas-cambios/canvas-cambios.routes'
import { liquidacionesTercerosOcasionalSnapshotsRoutes } from './modules/liquidaciones-terceros-ocasional-snapshots/liquidaciones-terceros-ocasional-snapshots.routes'
import { liquidacionesTercerosAdicionalesRoutes } from './modules/liquidaciones-terceros-adicionales/liquidaciones-terceros-adicionales.routes'
import { liquidacionesTercerosAdicionalesSnapshotsRoutes } from './modules/liquidaciones-terceros-adicionales-snapshots/liquidaciones-terceros-adicionales-snapshots.routes'
import { liquidacionesTercerosIngresosRoutes } from './modules/liquidaciones-terceros-ingresos/liquidaciones-terceros-ingresos.routes'
import { customPlacesRoutes } from './modules/custom-places/custom-places.routes'
import { invitacionesRoutes } from './modules/invitaciones/invitaciones.routes'
import { liquidacionesChatRoutes } from './modules/liquidaciones-chat/liquidaciones-chat.routes'
import { liquidacionesSnapshotsRoutes } from './modules/liquidaciones-terceros-snapshots/liquidaciones-terceros-snapshots.routes'
import { formulariosSarlaftRoutes } from './modules/formularios-sarlaft/formularios-sarlaft.routes'
import { formulariosDinamicosRoutes } from './modules/formularios-dinamicos/formularios-dinamicos.routes'
import { formulariosPortalRoutes } from './modules/formularios-dinamicos/formularios-portal.routes'
import { formulariosMisRoutes } from './modules/formularios-dinamicos/formularios-mis.routes'
import { asistenteRoutes } from './modules/asistente/asistente.routes'
import { apiTokensRoutes } from './modules/mcp/api-tokens.routes'
import { mcpRoutes } from './modules/mcp/mcp.routes'
import { viaticosRoutes } from './modules/viaticos/viaticos.routes'
import { appUsuariosRoutes } from './modules/app-usuarios/app-usuarios.routes'
import { misCapacitacionesRoutes } from './modules/mis-capacitaciones/mis-capacitaciones.routes'
import { capacitacionesRoutes, capacitacionesPublicRoutes } from './modules/capacitaciones/capacitaciones.routes'
import { mapsRoutes } from './modules/maps/maps.routes'
import { solicitudesWebPublicRoutes, solicitudesWebRoutes } from './modules/solicitudes-web/solicitudes-web.routes'
import { encuestasPublicRoutes, encuestasRoutes } from './modules/encuestas/encuestas.routes'
import { audienciasRoutes } from './modules/audiencias/audiencias.routes'
import { mantenimientoRoutes } from './modules/mantenimiento/mantenimiento.routes'
import { simitRoutes } from './modules/simit/simit.routes'
import { analiticaIndividualRoutes } from './modules/analitica-individual/analitica-individual.routes'

export function buildApp() {
    const app = fastify({ logger: logger as any })

    /// El filtro PESV vive por petición autenticada; separar el contexto evita
    /// que el modo de un usuario se filtre a las peticiones concurrentes.
    aplicarPoliticaAuditoriaPesv()

    // Rastreo de errores opcional (solo con SENTRY_DSN). Antes de cualquier
    // ruta: sus hooks solo alcanzan a lo que se registra después.
    instalarSentry(app)

    app.register(helmet as any)
    app.register(multipart as any, {
        limits: {
            fileSize: 200 * 1024 * 1024 // 200MB (para ZIPs de certificados)
        }
    })
    
    // Register static files for assets (logo, etc.)
    app.register(staticFiles, {
        root: path.join(__dirname, 'assets'),
        prefix: '/assets/'
    })
    
    // Orígenes permitidos por CORS. Se incluyen las variantes 127.0.0.1 además
    // de localhost porque SvelteKit resuelve el host tal como se escribió y un
    // origen no listado hace fallar el `load` del formulario público.
    // Los dominios de cotransmeq.com son los de la landing que sirve los
    // formularios SARLAFT + PTEE al público.
    const defaultOrigins = [
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        /// Los dos repos gemelos arrancan su frontend en el 5173 por defecto, así
        /// que al levantarlos a la vez uno tiene que moverse. El 5174 es el
        /// puerto de esa segunda app: sin él aquí, su login falla con «Not
        /// allowed by CORS», que el navegador enseña como «no se pudo conectar
        /// con el servidor» y manda a buscar el fallo al sitio equivocado.
        'http://localhost:5174',
        'http://127.0.0.1:5174',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'https://www.cotransmeq.com',
        'https://cotransmeq.com',
        'https://transmeralda-app.vercel.app'
    ]

    const envOrigins = (env.FRONTEND_URL ?? '')
        .split(',')
        .map(o => o.trim())
        .filter(Boolean)

    const allowedOrigins = Array.from(new Set([...defaultOrigins, ...envOrigins]))

    app.register(cors, {
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.includes(origin)) {
                callback(null, true)
            } else {
                callback(new Error('Not allowed by CORS'), false)
            }
        },
        credentials: true
    })

    app.register(swagger as any, {
        routePrefix: '/docs',
        swagger: {
            info: { title: 'Cotransmeq API', version: '0.1.0' }
        },
        exposeRoute: true
    })

    // health
    app.get('/', async () => ({ status: 'ok' }))

    // attach prisma to request
    app.addHook('onRequest', (request, reply, done) => {
        conContextoAuditoriaPesv(false, () => {
            (request as any).prisma = prisma
            done()
        })
    })

    // Ninguna respuesta JSON lleva un `password`, venga de donde venga: red de
    // seguridad para los `include` que traen filas enteras de conductores o
    // usuarios (ver lib/sin-credenciales.ts). Con callback y no `async`: un
    // hook asíncrono difiere la serialización un turno, y una ruta que escribe
    // la respuesta por su cuenta en ese hueco choca con «headers already sent».
    app.addHook('preSerialization', (_request, _reply, payload, done) => {
        done(null, sinCredenciales(payload))
    })

    // «Qué hizo quién»: cada escritura que termina bien deja una fila legible
    // en registro_actividad (ver modules/actividad).
    instalarRegistroActividad(app)

    // register auth routes without prefix (for consistency with frontend)
    app.register(authRoutes, { prefix: '/api'})
    
    // register other routes with /api prefix
    app.register(usuariosRoutes, { prefix: '/api' })
    app.register(actividadRoutes, { prefix: '/api' })
    app.register(dashboardRoutes, { prefix: '/api' })
    app.register(capacitacionesRoutes, { prefix: '/api' })
    app.register(capacitacionesPublicRoutes, { prefix: '/api' })
    app.register(vehiculosRoutes, { prefix: '/api' })
    app.register(vehiculosDocumentosRoutes, { prefix: '/api' })
    app.register(simitRoutes, { prefix: '/api' })
    app.register(incidentesRoutes, { prefix: '/api' })
    app.register(combustibleRoutes, { prefix: '/api' })
    app.register(serviciosRoutes, { prefix: '/api' })
    app.register(clientesRoutes, { prefix: '/api' })
    app.register(municipiosRoutes, { prefix: '/api' })
    app.register(conductoresRoutes, { prefix: '/api' })
    app.register(conductoresDocumentosRoutes, { prefix: '/api' })
    app.register(asistenciasRoutes, { prefix: '/api' })
    app.register(controlVisitantesRoutes, { prefix: '/api' })
    app.register(induccionesRoutes, { prefix: '/api' })
    app.register(accionesCorrectivasRoutes, { prefix: '/api' })
    app.register(hseqRoutes, { prefix: '/api' })
    app.register(hseqMisActividadesRoutes, { prefix: '/api' })
    app.register(recargosRoutes, { prefix: '/api' })
    app.register(documentosRoutes, { prefix: '/api' })
    app.register(documentosCompartidosRoutes, { prefix: '/api' })
    app.register(evaluacionesRoutes, { prefix: '/api' })
    app.register(liquidacionesRoutes, { prefix: '/api' })
    app.register(primasRoutes, { prefix: '/api' })
    app.register(extractosRoutes, { prefix: '/api' })
    app.register(extractosPublicRoutes, { prefix: '/api' })
    app.register(salidasNCRoutes, { prefix: '/api' })
    app.register(liquidacionesServiciosRoutes, { prefix: '/api' })
    app.register(operadorasRoutes, { prefix: '/api' })
    app.register(diasLaboradosRoutes, { prefix: '/api' })
    app.register(contabilidadRoutes, { prefix: '/api' })
    app.register(certificadosTributariosRoutes, { prefix: '/api' })
    app.register(facturacionLiquidacionesRoutes, { prefix: '/api' })
    app.register(carteraRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosPagosRoutes, { prefix: '/api' })
    app.register(tercerosRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosRoutes, { prefix: '/api' })
    app.register(pdfRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosDescuentosRoutes, { prefix: '/api' })
    app.register(nominaCanvasRoutes, { prefix: '/api' })
  app.register(recorridosCanvasRoutes, { prefix: '/api' })
  app.register(recorridosSnapshotsCronRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosPdfRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosEnviosRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosOcasionalRoutes, { prefix: '/api' })
    app.register(canvasAnotacionesRoutes, { prefix: '/api' })
    app.register(canvasCambiosRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosOcasionalSnapshotsRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosAdicionalesRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosAdicionalesSnapshotsRoutes, { prefix: '/api' })
    app.register(liquidacionesTercerosIngresosRoutes, { prefix: '/api' })
    app.register(customPlacesRoutes, { prefix: '/api' })
    app.register(notificacionesRoutes, { prefix: '/api' })
    app.register(sesionesRoutes, { prefix: '/api' })
    app.register(invitacionesRoutes, { prefix: '/api' })
    app.register(liquidacionesChatRoutes, { prefix: '/api' })
    app.register(liquidacionesSnapshotsRoutes, { prefix: '/api' })
    
    // Rutas públicas de firma de desprendible (sin auth para conductor)
    app.register(desprendibleFirmaRoutes, { prefix: '/api' })
    
    // Portal del conductor (auth por magic link, acceso a desprendibles + días laborados)
    app.register(conductorPortalRoutes, { prefix: '/api' })

    /// El portal público de certificados por NIT (`/public/certificados-tributarios/:nit`)
    /// se retiró en oct-2026: devolvía los certificados de CUALQUIER NIT o cédula sin
    /// verificar nada, y ninguna pantalla lo usaba. Los terceros entran con el enlace
    /// que les llega al correo (`certificados-tercero-public.routes.ts`).

    // Tipos de certificado CRUD
    app.register(tipoCertificadoRoutes, { prefix: '/api' })

    // Certificado archivo (DB records + presigned URLs)
    app.register(certificadoArchivoRoutes, { prefix: '/api' })

    // Certificación envío (email + audit log)
    app.register(certificacionEnvioRoutes, { prefix: '/api' })

    // Portal público de certificaciones para terceros (token-based)
    app.register(certificadosTerceroPublicRoutes, { prefix: '/api' })

    // Formularios públicos SARLAFT + PTEE (clientes, proveedores, accionistas, personal)
    app.register(formulariosSarlaftRoutes, { prefix: '/api' })

    // Formularios dinámicos: tres registros porque se autentican y se autorizan
    // distinto, no por gusto de separar.
    //
    //  - `formulariosDinamicosRoutes`: el CONSTRUCTOR. JWT de dashboard y
    //    permiso de módulo `formularios` (`administracion`/`hseq`).
    //  - `formulariosPortalRoutes`: el portal del conductor. JWT del magic link
    //    (`tipo: conductor_portal`), sin áreas ni permisos por módulo.
    //  - `formulariosMisRoutes`: diligenciar desde el dashboard. JWT de
    //    dashboard, pero permiso `mis-formularios` (`general: true`): rellenar
    //    lo que te asignaron no puede exigir el permiso de publicar formularios.
    //
    // Los dos últimos comparten `formularios-portal.service.ts` entero.
    app.register(formulariosDinamicosRoutes, { prefix: '/api' })
    app.register(formulariosPortalRoutes, { prefix: '/api' })
    app.register(formulariosMisRoutes, { prefix: '/api' })

    // Asistente de IA (chat con herramientas de solo lectura) y su segundo
    // canal: servidor MCP para conectar Claude con token personal. Las
    // herramientas y los permisos son los mismos en los dos; ver
    // `modules/asistente/herramientas.ts`.
    app.register(asistenteRoutes, { prefix: '/api' })
    app.register(apiTokensRoutes, { prefix: '/api' })
    app.register(mcpRoutes, { prefix: '/api' })
    app.register(viaticosRoutes, { prefix: '/api' })
    app.register(appUsuariosRoutes, { prefix: '/api' })
    app.register(misCapacitacionesRoutes, { prefix: '/api' })
    app.register(mapsRoutes, { prefix: '/api' })
    app.register(solicitudesWebPublicRoutes, { prefix: '/api' })
    app.register(solicitudesWebRoutes, { prefix: '/api' })
    app.register(encuestasPublicRoutes, { prefix: '/api' })
    app.register(encuestasRoutes, { prefix: '/api' })
    app.register(audienciasRoutes, { prefix: '/api' })
    app.register(mantenimientoRoutes, { prefix: '/api' })
    app.register(analiticaIndividualRoutes, { prefix: '/api' })

    // sockets are initialized in server
    return app
}
