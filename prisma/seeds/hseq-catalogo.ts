import { PrismaClient } from '@prisma/client'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

type Catalog = {
  requisitos: Array<{ id: string; g: string; n: string; t: string; d: string; r: Record<string, string>; v: string[]; k: string; f: string }>
  indicadores: Array<{ codigo: string; programa: string; nombre: string; frecuencia?: string; periodicidad?: string; numerador?: string; denominador?: string; formula: string; meta?: number | null; unidad?: string; direccion?: string }>
}

async function main() {
  const prisma = new PrismaClient()
  try {
    const catalog = JSON.parse(await readFile(resolve(__dirname, '../../src/modules/hseq/catalogo-base.json'), 'utf8')) as Catalog
    for (const item of catalog.requisitos) {
      await prisma.hseq_requisito.upsert({
        where: { codigo: item.id },
        create: {
          codigo: item.id, elemento: item.g, numeral: item.n, nombre: item.t, descripcion: item.d,
          normas: item.r, evidencias_esperadas: item.v, tipo_evidencia: item.k, frecuencia: item.f,
        },
        update: {
          elemento: item.g, numeral: item.n, nombre: item.t, descripcion: item.d,
          normas: item.r, evidencias_esperadas: item.v, tipo_evidencia: item.k, frecuencia: item.f,
          personalizado: false,
        },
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
    console.log(`Catálogo HSEQ sincronizado: ${catalog.requisitos.length} requisitos y ${catalog.indicadores.length} indicadores.`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error('No se pudo sincronizar el catálogo HSEQ:', error)
  process.exitCode = 1
})
