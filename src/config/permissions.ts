/**
 * Sistema de permisos por área
 * 
 * Áreas disponibles:
 * - administracion: Acceso total
 * - operaciones
 * - contabilidad
 * - facturacion
 * - talento_humano
 * - hseq
 * - mantenimiento
 *
 * Niveles de acceso:
 * - full: CRUD completo
 * - read: Solo lectura/consulta
 * - limited: Acceso parcial (ej: solo registrar facturas)
 */

export type AccessLevel = 'full' | 'read' | 'limited'

export type Area =
  | 'administracion'
  | 'operaciones'
  | 'contabilidad'
  | 'facturacion'
  | 'talento_humano'
  | 'hseq'
  | 'mantenimiento'

/**
 * Lista canónica de áreas. Existe para que los esquemas zod y los formularios
 * no repitan el literal en seis sitios: cuando se añadió `mantenimiento` había
 * ya cuatro copias del array (`usuarios.schema.ts`, `invitaciones.schema.ts`,
 * el mapa de etiquetas del correo y el frontend) y las tres primeras se
 * olvidaron, así que el alta rechazaba con 400 un área que el tipo sí admitía.
 */
export const AREAS: readonly Area[] = [
  'administracion',
  'operaciones',
  'contabilidad',
  'facturacion',
  'talento_humano',
  'hseq',
  'mantenimiento',
]

/** Etiquetas legibles de cada área (correos, UI, mensajes de error). */
export const AREA_LABELS: Record<Area, string> = {
  administracion: 'Administración',
  operaciones: 'Operaciones',
  contabilidad: 'Contabilidad',
  facturacion: 'Facturación',
  talento_humano: 'Talento Humano',
  hseq: 'HSEQ',
  mantenimiento: 'Mantenimiento',
}

/** `true` si el string es un área conocida. Útil para validar entrada cruda. */
export function esAreaValida(valor: unknown): valor is Area {
  return typeof valor === 'string' && (AREAS as readonly string[]).includes(valor)
}

export interface RoutePermission {
  /** Áreas con acceso completo (CRUD) */
  full: Area[]
  /** Áreas con acceso solo lectura */
  read?: Area[]
  /** Áreas con acceso limitado (funcionalidad específica) */
  limited?: Area[]
  /** Permite asignar `limited` en la personalización individual para acciones puntuales. */
  allowLimited?: boolean
  /** Áreas que permiten asignar un nivel superior mediante permisos individuales. */
  elevableAreas?: Area[]
  /** Descripción para documentación */
  description?: string
}

/**
 * Mapa de permisos por módulo/ruta. Las áreas conceden el nivel base y el
 * campo heredado `role` no puede elevar permisos.
 */
export const ROUTE_PERMISSIONS: Record<string, RoutePermission> = {
  // Panel de inicio y registro de actividad: entran todos. Lo que cada uno ve
  // adentro lo decide `modules/dashboard/secciones.ts` por área y por módulo.
  dashboard: {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Panel de inicio'
  },
  actividad: {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Actividad reciente del equipo'
  },

  perfil: {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Mi perfil'
  },

  flota: {
    full: ['administracion', 'operaciones', 'hseq'],
    read: ['contabilidad', 'facturacion', 'talento_humano', 'mantenimiento'],
    description: 'Gestión de flota vehicular'
  },

  conductores: {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Gestión de conductores'
  },

  personal: {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Gestión unificada del personal'
  },

  capacitaciones: {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Capacitaciones internas del personal'
  },
  'capacitaciones-gestion': {
    full: ['administracion', 'hseq'],
    description: 'Administración del catálogo y asignaciones de capacitación'
  },

  servicios: {
    full: ['administracion', 'operaciones'],
    read: ['hseq', 'talento_humano', 'facturacion'],
    description: 'Gestión de servicios de transporte'
  },

  rastreo_servicios: {
    full: ['administracion'],
    read: ['operaciones', 'hseq', 'mantenimiento', 'talento_humano'],
    description: 'Seguimiento GPS consentido de servicios activos'
  },

  recargos: {
    full: ['administracion', 'operaciones'],
    read: ['talento_humano'],
    allowLimited: true,
    description: 'Planillas: consulta para talento humano; nivel limitado permite adjuntar soporte sin editar'
  },

  clientes: {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Gestión de clientes/empresas'
  },

  // Espejo EXACTO del frontend (`config/permissions.ts`). Faltaba aquí, así que
  // el PUT de usuario rechazaba con 500 cualquier `permisos_rutas` que lo
  // incluyera: el esquema zod valida las claves contra ESTE mapa y el picker
  // las ofrece desde el del frontend.
  sarlaft: {
    full: ['administracion', 'talento_humano'],
    description: 'Formularios SARLAFT + PTEE (cumplimiento)'
  },

  // Bandeja de las solicitudes del formulario público de la landing
  // (cotizaciones, servicios, información). Las atiende operaciones; las
  // áreas comerciales/administrativas de apoyo solo consultan.
  solicitudes: {
    full: ['administracion', 'operaciones'],
    read: ['facturacion', 'contabilidad'],
    description: 'Solicitudes web (cotizaciones y servicios desde la landing)'
  },

  asistencias: {
    full: ['administracion', 'hseq'],
    description: 'Formularios de asistencia'
  },

  'control-visitantes': {
    full: ['administracion'],
    read: ['hseq'],
    description: 'Consulta de registros de ingreso de visitantes'
  },

  'plan-trabajo': {
    full: ['administracion', 'hseq'],
    read: ['operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'mantenimiento'],
    allowLimited: true,
    description: 'Consulta y cargue de evidencias; no permite gestionar asignaciones ni revisar entregas'
  },
  'acciones-correctivas': {
    full: ['administracion', 'hseq'],
    description: 'Acciones correctivas y preventivas'
  },

  evaluaciones: {
    full: ['administracion', 'hseq'],
    description: 'Evaluaciones de conductores'
  },

  'salidas-nc': {
    full: ['administracion', 'operaciones', 'hseq'],
    description: 'Salidas no conformes'
  },

  // Módulo propio y no reutilizado: los envíos incluyen datos de salud, fatiga
  // y firmas de los conductores, así que el acceso tiene que poder concederse y
  // revocarse por separado de cualquier otro módulo.
  //
  // `operaciones` solo lee: consulta preoperacionales del día para despachar,
  // pero no debe poder publicar ni cambiar un formulario de HSEQ.
  //
  // Espejo EXACTO de `ingreso-svelte/src/lib/config/permissions.ts`. Si aquí y
  // allí no coinciden, el sidebar muestra una entrada que la API rechaza con
  // 403 (o al contrario, oculta algo a quien sí puede usarlo).
  encuestas: {
    full: ['administracion', 'hseq', 'operaciones'],
    read: ['contabilidad', 'talento_humano'],
    description: 'Encuestas públicas, respuestas y reportes'
  },

  formularios: {
    full: ['administracion', 'hseq'],
    read: ['operaciones'],
    description: 'Formularios dinámicos (constructor, asignaciones y envíos)'
  },

  /**
   * Diligenciar lo que a uno le asignaron.
   *
   * Módulo APARTE de `formularios`. `formularios`
   * es el constructor: publicar una versión o cambiar una asignación afecta a
   * cientos de personas y por eso solo lo tienen `administracion` y `hseq`.
   * Rellenar un formato que alguien te asignó no tiene nada de eso, y si
   * dependiera del mismo permiso, a un usuario de contabilidad al que HSEQ le
   * asigna una inspección no le aparecería la pantalla —ni siquiera podría
   * abrirla, porque el guard resuelve el módulo por el primer segmento de la
   * ruta—.
   *
   * El acceso a UNA asignación concreta no lo da este permiso: lo dan los
   * targets de la asignación, resueltos en `condicionAcceso`. Esto solo abre la
   * puerta de la pantalla.
   */
  'mis-formularios': {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Diligenciar los formularios asignados a mí'
  },

  'mis-actividades': {
    full: ['administracion', 'operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    description: 'Entregar evidencias de actividades HSEQ/PESV asignadas'
  },

  nomina: {
    full: ['administracion', 'talento_humano', 'facturacion'],
    description: 'Gestión de nómina'
  },

  // Anticipos de viáticos a conductores y la legalización de sus gastos.
  // Operaciones los entrega y los controla; contabilidad solo consulta.
  viaticos: {
    full: ['administracion', 'operaciones'],
    read: ['contabilidad'],
    description: 'Anticipos de viáticos y gastos de conductores'
  },

  extractos: {
    full: ['administracion', 'operaciones'],
    description: 'Extractos de operaciones'
  },

  // El canvas de RECORRIDOS es un módulo aparte de `conductores` a propósito.
  // `conductores` es `full` para las áreas del equipo, pero eso vale para
  // consultar la ficha de un conductor, no para reescribir
  // sus recorridos: la hoja alimenta los bonos y el pernocte que acaban en la
  // nómina, así que editarla es una operación contable, no una consulta.
  //
  // Operaciones consulta por defecto; Administración puede asignar edición a
  // personas concretas de Operaciones desde su lista personalizada de rutas.
  // Los bonos conservan su guarda individual `bonos-planilla`.
  recorridos: {
    full: ['administracion'],
    read: ['operaciones', 'contabilidad', 'facturacion', 'talento_humano', 'hseq', 'mantenimiento'],
    elevableAreas: ['operaciones'],
    description: 'Canvas de recorridos, días laborados de conductores y bonos de planilla'
  },

  'liquidaciones-servicios': {
    full: ['administracion', 'operaciones'],
    limited: ['facturacion'], // Gestiona facturas y sus destinos al anular; no edita liquidaciones directamente
    description: 'Liquidaciones de servicios'
  },

  'liquidaciones-servicios-seccion06': {
    full: ['administracion'],
    read: ['operaciones', 'facturacion'],
    elevableAreas: ['operaciones'],
    description: 'SECCIÓN 06 — Hoja 4: liquidación de terceros'
  },

  // Espejo EXACTO de `ingreso-svelte/src/lib/config/permissions.ts`.
  // Faltaban en el backend, así que `requirePermission('liquidaciones-terceros')`
  // habría devuelto 403 a todo el mundo: `checkAccess` deniega cualquier
  // moduleId ausente de este mapa.
  'liquidaciones-terceros': {
    full: ['administracion', 'operaciones'],
    limited: ['facturacion', 'contabilidad'],
    // La base sigue siendo limitada; Administración puede delegar edición persona a persona.
    elevableAreas: ['facturacion', 'contabilidad'],
    description: 'Liquidaciones de terceros (propietarios)'
  },
  'liquidaciones-terceros-adicionales': {
    full: ['administracion', 'operaciones'],
    limited: ['facturacion', 'contabilidad'],
    description: 'Adicionales (unificados) de cierres finales de terceros'
  },


  // Espejo EXACTO del frontend. Ver nota en `sarlaft`.
  certificados: {
    full: ['administracion', 'contabilidad'],
    description: 'Certificados tributarios de terceros'
  },

  contabilidad: {
    full: ['administracion', 'contabilidad'],
    description: 'Módulo de contabilidad'
  },

  terceros: {
    full: ['administracion', 'contabilidad', 'talento_humano', 'facturacion', 'operaciones'],
    description: 'Gestión de terceros'
  },

  usuarios: {
    full: ['administracion'],
    description: 'Gestión de usuarios del sistema'
  },

  sesiones: {
    full: ['administracion'],
    description: 'Visualización de sesiones de usuarios'
  },

  // Espejo EXACTO del frontend. Ver nota en `sarlaft`.
  // Módulos de octubre de 2026. Cada uno con su propia llave para poder
  // concederlo o quitarlo aparte; espejo EXACTO en el `config/permissions.ts`
  // del frontend.
  mantenimiento: {
    full: ['administracion', 'mantenimiento'],
    read: ['operaciones', 'hseq'],
    description: 'Planes y órdenes de mantenimiento de la flota'
  },

  combustible: {
    full: ['administracion', 'operaciones', 'mantenimiento'],
    read: ['contabilidad', 'hseq'],
    description: 'Tanqueos y rendimiento de combustible'
  },

  incidentes: {
    full: ['administracion', 'hseq'],
    read: ['operaciones', 'mantenimiento', 'talento_humano'],
    description: 'Accidentes e incidentes con su investigación'
  },

  cartera: {
    full: ['administracion', 'facturacion', 'contabilidad'],
    read: ['operaciones'],
    description: 'Cuentas por cobrar, abonos y edades de cartera'
  },

  directorio: {
    full: ['administracion'],
    description: 'Directorio del equipo — presencia e invitaciones'
  }
}

/**
 * Permisos por ruta asignados a UN usuario concreto (`users.permisos_rutas`).
 * Las claves son moduleId de `ROUTE_PERMISSIONS`; el valor, el nivel exacto.
 */
export type RutasOverride = Record<string, AccessLevel>

/** Módulo que nunca se puede quitar: sin él el usuario no puede ni ver su ficha. */
const MODULO_SIEMPRE_ACCESIBLE = 'perfil'

const NIVELES_VALIDOS: readonly AccessLevel[] = ['full', 'read', 'limited']

/** Asignación histórica de Omar, mantenida por compatibilidad. */
export const OMAR_OPERACIONES_ID = '77c70289-a726-4b4d-bde9-d1997f9e471f'
/** Asignaciones históricas de compatibilidad; las nuevas se guardan por usuario. */
export const PERMISOS_RUTA_ESPECIALES: Record<string, Record<string, AccessLevel>> = {
  [OMAR_OPERACIONES_ID]: {
    recorridos: 'full',
    'liquidaciones-servicios-seccion06': 'full'
  }
}

/**
 * Normaliza `permisos_rutas` tal como viene de la BD (JSONB, sin garantías de
 * forma). Descarta claves que no son módulos conocidos y niveles que no son
 * `full|read|limited`: un JSON escrito a mano con `"formularios": true` no debe
 * conceder nada, pero tampoco tumbar la petición con una excepción.
 *
 * Devuelve `null` si no queda ninguna clave utilizable, que es exactamente el
 * caso «no hay lista blanca, aplica las reglas por área».
 */
export function normalizarRutasOverride(valor: unknown): RutasOverride | null {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return null

  const limpio: RutasOverride = {}
  for (const [moduleId, nivel] of Object.entries(valor as Record<string, unknown>)) {
    const permiso = ROUTE_PERMISSIONS[moduleId]
    if (!permiso || !NIVELES_VALIDOS.includes(nivel as AccessLevel)) continue
    if (nivel === 'limited' && !permiso.allowLimited && !permiso.limited?.length) continue
    limpio[moduleId] = nivel as AccessLevel
  }
  /// `{}` también es una decisión persistida: deja solo `perfil`.
  return limpio
}

/** Resuelve acceso con áreas y asignaciones explícitas en las rutas delegables. */
export function checkAccess(
  userAreas: Area[] | Area | null | undefined,
  moduleId: string,
  rutasOverride?: RutasOverride | null,
  userId?: string | null
): { allowed: boolean; level: AccessLevel | null } {
  const permission = ROUTE_PERMISSIONS[moduleId]
  if (!permission) return { allowed: false, level: null }

  const areas: Area[] = !userAreas ? [] : Array.isArray(userAreas) ? userAreas : [userAreas]
  if (areas.length === 0) return { allowed: false, level: null }

  let nivelArea: AccessLevel | null = null
  if (areas.some(a => permission.full.includes(a))) nivelArea = 'full'
  // Conserva el acceso histórico de Omar mientras migra a la lista personal.
  // Las nuevas asignaciones usan elevableAreas y ya no dependen de este UUID.
  const permisoEspecial = userId ? PERMISOS_RUTA_ESPECIALES[userId]?.[moduleId] : undefined
  if (!nivelArea && permisoEspecial && areas.includes('operaciones')) nivelArea = permisoEspecial
  if (!nivelArea && permission.read && areas.some(a => permission.read!.includes(a))) nivelArea = 'read'
  if (!nivelArea && permission.limited && areas.some(a => permission.limited!.includes(a))) nivelArea = 'limited'
  if (!nivelArea) return { allowed: false, level: null }

  const override = normalizarRutasOverride(rutasOverride)
  // PESV admite consulta delegada, sin concederla a toda el área automáticamente.
  if (moduleId === 'plan-trabajo' && nivelArea === 'read' && !override?.[moduleId]) return { allowed: false, level: null }
  if (!override || moduleId === MODULO_SIEMPRE_ACCESIBLE) return { allowed: true, level: nivelArea }

  const nivelUsuario = override[moduleId]
  if (!nivelUsuario) return { allowed: false, level: null }
  if (permission.elevableAreas?.some(area => areas.includes(area))) {
    return { allowed: true, level: nivelUsuario }
  }
  const jerarquia: AccessLevel[] = ['limited', 'read', 'full']
  return {
    allowed: true,
    level: jerarquia[Math.min(jerarquia.indexOf(nivelArea), jerarquia.indexOf(nivelUsuario))],
  }
}

/** Obtiene módulos efectivos con la misma regla que REST, sockets, MCP y el asistente. */
export function getAccessibleModules(
  userAreas: Area[] | Area | null | undefined,
  rutasOverride?: RutasOverride | null,
  userId?: string | null
): Record<string, AccessLevel> {
  const modules: Record<string, AccessLevel> = {}
  for (const moduleId of Object.keys(ROUTE_PERMISSIONS)) {
    const { allowed, level } = checkAccess(userAreas, moduleId, rutasOverride, userId)
    if (allowed && level) modules[moduleId] = level
  }
  return modules
}
