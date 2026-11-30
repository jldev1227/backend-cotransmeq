import { Prisma } from '@prisma/client'
import { prisma } from '../config/prisma'
import { modoAuditoriaPesvActivo } from './modo-auditoria-pesv'

type CampoRelacion = {
  name: string
  type: string
  kind: string
  isList: boolean
  isRequired: boolean
}

type Modelo = {
  name: string
  fields: CampoRelacion[]
}

const MODELOS = Prisma.dmmf.datamodel.models as unknown as Modelo[]
const MODELO_POR_NOMBRE = new Map(MODELOS.map((modelo) => [modelo.name, modelo]))
const MODELOS_PESV = new Set(['conductores', 'vehiculos'])
const MODELOS_AISLADOS_DE_PESV = new Set(['usuarios', 'notificacion'])
const CACHE_RUTAS = new Map<string, CampoRelacion[][]>()
const RELACIONES_INVERSAS = new Map<string, Array<{ modelo: string; campo: CampoRelacion }>>()
let politicaInstalada = false

for (const modelo of MODELOS) {
  for (const campo of modelo.fields) {
    if (campo.kind !== 'object' || MODELOS_AISLADOS_DE_PESV.has(modelo.name) || MODELOS_AISLADOS_DE_PESV.has(campo.type)) continue
    const inversas = RELACIONES_INVERSAS.get(campo.type) ?? []
    inversas.push({ modelo: modelo.name, campo })
    RELACIONES_INVERSAS.set(campo.type, inversas)
  }
}

function distanciasDesdePesv(objetivo: string): Map<string, number> {
  const distancias = new Map<string, number>([[objetivo, 0]])
  const pendientes = [objetivo]
  for (let indice = 0; indice < pendientes.length; indice++) {
    const relacionado = pendientes[indice]
    const distancia = distancias.get(relacionado) ?? 0
    for (const inversa of RELACIONES_INVERSAS.get(relacionado) ?? []) {
      if (distancias.has(inversa.modelo)) continue
      distancias.set(inversa.modelo, distancia + 1)
      pendientes.push(inversa.modelo)
    }
  }
  return distancias
}

const DISTANCIAS_PESV = new Map([...MODELOS_PESV].map((objetivo) => [objetivo, distanciasDesdePesv(objetivo)]))

function rutasMinimasHacia(nombreModelo: string, objetivo: string): CampoRelacion[][] {
  const distancias = DISTANCIAS_PESV.get(objetivo)
  const distanciaInicial = distancias?.get(nombreModelo)
  if (!distancias || !distanciaInicial || distanciaInicial > 5) return []

  const enumerar = (actual: string, restantes: number): CampoRelacion[][] => {
    const modelo = MODELO_POR_NOMBRE.get(actual)
    if (!modelo || restantes <= 0) return []
    const rutas: CampoRelacion[][] = []
    for (const campo of modelo.fields) {
      if (campo.kind !== 'object' || distancias.get(campo.type) !== restantes - 1) continue
      if (campo.type === objetivo) rutas.push([campo])
      else for (const ruta of enumerar(campo.type, restantes - 1)) rutas.push([campo, ...ruta])
    }
    return rutas
  }

  return enumerar(nombreModelo, distanciaInicial)
}

function rutasHaciaPesv(nombreModelo: string): CampoRelacion[][] {
  return [...MODELOS_PESV].flatMap((objetivo) => rutasMinimasHacia(nombreModelo, objetivo))
}

function crearFiltroRuta(ruta: CampoRelacion[], indice = 0): Record<string, unknown> {
  const campo = ruta[indice]
  const filtroRelacionado =
    indice === ruta.length - 1
      ? { mostrar_auditoria: true }
      : crearFiltroRuta(ruta, indice + 1)
  return { [campo.name]: campo.isList ? { some: filtroRelacionado } : { is: filtroRelacionado } }
}

function filtroModeloVisible(nombreModelo: string): Record<string, unknown> | null {
  if (MODELOS_PESV.has(nombreModelo)) return { mostrar_auditoria: true }
  if (MODELOS_AISLADOS_DE_PESV.has(nombreModelo)) return null
  let rutas = CACHE_RUTAS.get(nombreModelo)
  if (!rutas) {
    rutas = rutasHaciaPesv(nombreModelo)
    CACHE_RUTAS.set(nombreModelo, rutas)
  }
  if (!rutas.length) return null
  // Un registro relacionado con un conductor PESV o con un vehículo PESV
  // pertenece al contexto. Se usa OR: una ficha puede estar clasificada por
  // su conductor aunque el vehículo asociado no lo esté, y viceversa.
  return { OR: rutas.map((ruta) => crearFiltroRuta(ruta)) }
}

function limpiarFiltroOculto(nombreModelo: string, where: any): any {
  if (!where || typeof where !== 'object' || Array.isArray(where)) return where
  const resultado = { ...where }
  if (MODELOS_PESV.has(nombreModelo)) delete resultado.oculto

  const modelo = MODELO_POR_NOMBRE.get(nombreModelo)
  if (!modelo) return resultado
  for (const campo of modelo.fields) {
    if (campo.kind !== 'object' || !(campo.name in resultado)) continue
    const entrada = resultado[campo.name]
    if (!entrada || typeof entrada !== 'object') continue
    if (campo.isList) {
      const lista = { ...entrada }
      for (const clave of ['some', 'every', 'none']) {
        if (clave in lista) lista[clave] = limpiarFiltroOculto(campo.type, lista[clave])
      }
      resultado[campo.name] = lista
    } else if ('is' in entrada || 'isNot' in entrada) {
      const relacion = { ...entrada }
      if ('is' in relacion) relacion.is = limpiarFiltroOculto(campo.type, relacion.is)
      if ('isNot' in relacion) relacion.isNot = limpiarFiltroOculto(campo.type, relacion.isNot)
      resultado[campo.name] = relacion
    } else {
      resultado[campo.name] = limpiarFiltroOculto(campo.type, entrada)
    }
  }
  for (const clave of ['AND', 'OR', 'NOT']) {
    if (clave in resultado) {
      resultado[clave] = Array.isArray(resultado[clave])
        ? resultado[clave].map((item: any) => limpiarFiltroOculto(nombreModelo, item))
        : limpiarFiltroOculto(nombreModelo, resultado[clave])
    }
  }
  return resultado
}

function prepararRelacion(seleccion: any, campo: CampoRelacion, activo: boolean): any {
  if (!seleccion || typeof seleccion !== 'object') {
    if (!campo.isList) return seleccion
    seleccion = {}
  }
  const preparada = { ...seleccion }
  if (campo.isList) {
    const filtro = filtroModeloVisible(campo.type)
    if (activo && filtro) preparada.where = combinarWhere(preparada.where, filtro)
    else if (preparada.where) preparada.where = limpiarFiltroOculto(campo.type, preparada.where)
  }
  return prepararArgumentos(campo.type, preparada, activo, campo.isList)
}

function combinarWhere(actual: any, filtro: Record<string, unknown>): any {
  return actual ? { AND: [actual, filtro] } : filtro
}

function prepararConteos(nombreModelo: string, conteo: any, activo: boolean): any {
  if (!activo || !conteo) return conteo
  const modelo = MODELO_POR_NOMBRE.get(nombreModelo)
  if (!modelo) return conteo
  const seleccion = conteo === true
    ? Object.fromEntries(modelo.fields.filter((campo) => campo.kind === 'object' && campo.isList).map((campo) => [campo.name, true]))
    : { ...(conteo.select ?? {}) }

  for (const campo of modelo.fields) {
    if (campo.kind !== 'object' || !campo.isList || !(campo.name in seleccion)) continue
    const filtroRelacionado = filtroModeloVisible(campo.type)
    if (!filtroRelacionado) continue
    const seleccionConteo = seleccion[campo.name]
    seleccion[campo.name] = seleccionConteo === true
      ? { where: filtroRelacionado }
      : { ...seleccionConteo, where: combinarWhere(seleccionConteo.where, filtroRelacionado) }
  }
  return { select: seleccion }
}

function prepararArgumentos(nombreModelo: string, args: any, activo: boolean, permitirFiltroRaiz = true, accion?: string): any {
  if (!args || typeof args !== 'object') return args
  const modelo = MODELO_POR_NOMBRE.get(nombreModelo)
  if (!modelo) return args
  const preparado = { ...args }
  const filtro = permitirFiltroRaiz ? filtroModeloVisible(nombreModelo) : null

  if (activo && filtro) {
    if (accion === 'findUnique' || accion === 'findUniqueOrThrow') {
      const where = preparado.where ?? {}
      const { AND: andExistente, ...camposUnicos } = where
      const condiciones = andExistente === undefined ? [] : Array.isArray(andExistente) ? andExistente : [andExistente]
      preparado.where = { ...camposUnicos, AND: [...condiciones, filtro] }
    } else {
      preparado.where = combinarWhere(preparado.where, filtro)
    }
  }
  preparado.where = limpiarFiltroOculto(nombreModelo, preparado.where)

  for (const selector of ['include', 'select']) {
    if (!preparado[selector] || typeof preparado[selector] !== 'object') continue
    const seleccion = { ...preparado[selector] }
    if (MODELOS_PESV.has(nombreModelo)) delete seleccion.oculto
    for (const campo of modelo.fields) {
      if (campo.kind === 'object' && campo.name in seleccion) {
        seleccion[campo.name] = prepararRelacion(seleccion[campo.name], campo, activo)
      }
    }
    if (selector === 'include' && seleccion._count) {
      seleccion._count = prepararConteos(nombreModelo, seleccion._count, activo)
    }
    preparado[selector] = seleccion
  }
  if (preparado._count) preparado._count = prepararConteos(nombreModelo, preparado._count, activo)
  return preparado
}

export function transformarConsultaSql(params: any, activo: boolean): void {
  const original = params.args?.[0]
  const partes: string[] | undefined = Array.isArray(original)
    ? original
    : original && typeof original === 'object' && Array.isArray(original.strings)
      ? original.strings
      : typeof original === 'string'
        ? [original]
        : undefined
  if (!partes) return

  const sql = partes.join(' ')
  const aliasPesv = new Set<string>()
  const tabla = /\b(?:FROM|JOIN)\s+(?:"?(conductores|vehiculos)"?)(?:\s+(?:AS\s+)?"?([a-z_][\w]*)"?)?/gi
  const palabrasClave = new Set(['where', 'join', 'left', 'right', 'inner', 'full', 'cross', 'on', 'group', 'order', 'limit', 'offset', 'union', 'set'])
  for (const coincidencia of sql.matchAll(tabla)) {
    const tablaPesv = coincidencia[1].toLowerCase()
    const posibleAlias = coincidencia[2]?.toLowerCase()
    aliasPesv.add(posibleAlias && !palabrasClave.has(posibleAlias) ? posibleAlias : tablaPesv)
  }

  const transformarParte = (parte: string) => {
    let salida = parte
    for (const alias of aliasPesv) {
      const campo = String.raw`(?:"?${alias}"?\s*\.\s*)"?oculto"?`
      salida = salida
        .replace(new RegExp(String.raw`${campo}\s*(?:=\s*false|IS\s+FALSE)\b`, 'gi'), activo ? `${alias}.mostrar_auditoria = TRUE` : 'TRUE')
        .replace(new RegExp(String.raw`${campo}\s*(?:=\s*true|IS\s+TRUE)\b`, 'gi'), 'FALSE')
    }
    return salida
  }
  const transformadas = partes.map(transformarParte)
  if (Array.isArray(original)) {
    const raw = (original as any).raw
    if (Array.isArray(raw)) Object.defineProperty(transformadas, 'raw', { value: raw, enumerable: false })
    params.args[0] = transformadas
  }
  else if (typeof original === 'string') params.args[0] = transformadas[0]
  else original.strings = transformadas
}

export function prepararArgumentosAuditoriaPesv(nombreModelo: string, args: any, activo: boolean, accion?: string): any {
  return prepararArgumentos(nombreModelo, args, activo, true, accion)
}

export function aplicarPoliticaAuditoriaPesv(): void {
  if (politicaInstalada) return
  politicaInstalada = true
  prisma.$use(async (params, next) => {
    const activo = modoAuditoriaPesvActivo()
    if (params.action === 'queryRaw') {
      transformarConsultaSql(params, activo)
      return next(params)
    }
    if (!params.model || !(params.action.startsWith('find') || ['count', 'aggregate', 'groupBy'].includes(params.action))) return next(params)
    params.args = prepararArgumentos(params.model, params.args ?? {}, activo, true, params.action)
    return next(params)
  })
}

