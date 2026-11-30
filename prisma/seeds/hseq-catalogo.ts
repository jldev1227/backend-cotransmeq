import { PrismaClient } from '@prisma/client'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

type Catalog = {
  requisitos: Array<{ id: string; g: string; n: string; t: string; d: string; r: Record<string, string>; v: string[]; k: string; f: string }>
  indicadores: Array<{ codigo: string; programa: string; nombre: string; frecuencia?: string; periodicidad?: string; numerador?: string; denominador?: string; formula: string; meta?: number | null; unidad?: string; direccion?: string }>
}

const NORMAS_BASE = [
  { codigo: 'R', nombre: 'RUC · Rev. 14', entidad_emisora: 'Consejo Colombiano de Seguridad', tipo: 'Sistema de gestión' },
  { codigo: 'Q', nombre: 'ISO 9001:2015 · Gestión de calidad', entidad_emisora: 'ISO', tipo: 'Norma técnica' },
  { codigo: 'A', nombre: 'ISO 14001:2015 · Gestión ambiental', entidad_emisora: 'ISO', tipo: 'Norma técnica' },
  { codigo: 'S', nombre: 'ISO 45001:2018 · Seguridad y salud en el trabajo', entidad_emisora: 'ISO', tipo: 'Norma técnica' },
  { codigo: 'D', nombre: 'Decreto 1072 de 2015 · SG-SST', entidad_emisora: 'Ministerio del Trabajo', tipo: 'Decreto' },
  { codigo: 'E', nombre: 'Resolución 0312 de 2019 · Estándares mínimos', entidad_emisora: 'Ministerio del Trabajo', tipo: 'Resolución' },
  { codigo: 'P', nombre: 'PESV · Resolución 40595 de 2022', entidad_emisora: 'Ministerio de Transporte', tipo: 'Resolución' },
  { codigo: 'L', nombre: 'Legislación transversal aplicable', entidad_emisora: 'República de Colombia', tipo: 'Normativa' },
  { codigo: 'M', nombre: 'Normativa ambiental aplicable', entidad_emisora: 'República de Colombia', tipo: 'Normativa' },
  { codigo: 'T', nombre: 'Transporte terrestre automotor especial', entidad_emisora: 'Ministerio de Transporte', tipo: 'Normativa' },
]

async function main() {
  const prisma = new PrismaClient()
  try {
    const catalog = JSON.parse(await readFile(resolve(__dirname, '../../src/modules/hseq/catalogo-base.json'), 'utf8')) as Catalog
    for (const norma of NORMAS_BASE) {
      await prisma.hseq_norma.upsert({
        where: { codigo: norma.codigo },
        create: norma,
        update: { nombre: norma.nombre, entidad_emisora: norma.entidad_emisora, tipo: norma.tipo },
      })
    }
    for (const item of catalog.requisitos) {
      const requisito = await prisma.hseq_requisito.upsert({
        where: { codigo: item.id },
        create: {
          codigo: item.id, elemento: item.g, numeral: item.n, nombre: item.t, descripcion: item.d,
          tipo_evidencia: item.k, frecuencia: item.f,
        },
        update: {
          elemento: item.g, numeral: item.n, nombre: item.t, descripcion: item.d,
          tipo_evidencia: item.k, frecuencia: item.f,
          personalizado: false,
        },
      })
      await prisma.hseq_requisito_norma.deleteMany({ where: { requisito_id: requisito.id } })
      const referencias = Object.entries(item.r).filter(([codigo, referencia]) => codigo && referencia)
      if (referencias.length) await prisma.hseq_requisito_norma.createMany({
        data: referencias.map(([norma_codigo, referencia]) => ({ requisito_id: requisito.id, norma_codigo, referencia })),
      })
      const nombres = [...new Set(item.v.map((nombre) => nombre.trim()).filter(Boolean))]
      for (const [orden, nombre] of nombres.entries()) {
        await prisma.hseq_requisito_item.upsert({
          where: { requisito_id_nombre: { requisito_id: requisito.id, nombre } },
          create: { requisito_id: requisito.id, nombre, tipo_evidencia: item.k, orden },
          update: { tipo_evidencia: item.k, orden, activo: true },
        })
      }
      await prisma.hseq_requisito_item.updateMany({
        where: { requisito_id: requisito.id, nombre: { notIn: nombres } },
        data: { activo: false },
      })
    }
    for (const item of catalog.indicadores) {
      await prisma.hseq_indicador.upsert({
        where: { codigo: item.codigo },
        create: {
          codigo: item.codigo, programa: item.programa, nombre: item.nombre, frecuencia: item.frecuencia ?? null,
          periodicidad: item.periodicidad ?? null, numerador: item.numerador ?? null, denominador: item.denominador ?? null,
          formula: item.formula || 'ratio', meta: item.meta ?? null, unidad: item.unidad ?? null, direccion: item.direccion || 'up',
        },
        update: {
          programa: item.programa, nombre: item.nombre, frecuencia: item.frecuencia ?? null,
          periodicidad: item.periodicidad ?? null, numerador: item.numerador ?? null, denominador: item.denominador ?? null,
          formula: item.formula || 'ratio', meta: item.meta ?? null, unidad: item.unidad ?? null, direccion: item.direccion || 'up',
        },
      })
    }
    console.log(`Catálogo HSEQ sincronizado: ${catalog.requisitos.length} requisitos, ${catalog.indicadores.length} indicadores y ${NORMAS_BASE.length} normas.`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error('No se pudo sincronizar el catálogo HSEQ:', error)
  process.exitCode = 1
})
