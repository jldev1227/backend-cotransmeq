export const FRECUENCIAS_ASIGNACION = ['UNICA', 'DIARIA', 'SEMANAL', 'QUINCENAL', 'MENSUAL', 'BIMESTRAL', 'TRIMESTRAL', 'SEMESTRAL', 'ANUAL'] as const

export type FrecuenciaAsignacion = typeof FRECUENCIAS_ASIGNACION[number]

export type PeriodoAsignacion = {
  periodo_numero: number
  periodo_nombre: string
  periodo_desde: string
  periodo_hasta: string
  mes: number
}

const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

function fechaUTC(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month - 1, day))
}

function aISO(date: Date) {
  return date.toISOString().slice(0, 10)
}

function etiqueta(desde: Date, hasta: Date, frecuencia: FrecuenciaAsignacion, numero: number, year: number) {
  const dia = (date: Date) => String(date.getUTCDate()).padStart(2, '0')
  const m = (date: Date) => meses[date.getUTCMonth()]
  if (frecuencia === 'UNICA') return 'Única vez'
  if (frecuencia === 'DIARIA') return `${dia(desde)} ${m(desde)} ${year}`
  if (frecuencia === 'ANUAL') return String(year)
  if (frecuencia === 'MENSUAL') return `${m(desde)[0].toUpperCase()}${m(desde).slice(1)} ${year}`
  if (frecuencia === 'TRIMESTRAL') return `Trimestre ${numero} · ${m(desde)}–${m(hasta)} ${year}`
  if (frecuencia === 'SEMESTRAL') return `Semestre ${numero} · ${m(desde)}–${m(hasta)} ${year}`
  if (frecuencia === 'BIMESTRAL') return `Bimestre ${numero} · ${m(desde)}–${m(hasta)} ${year}`
  return `${dia(desde)} ${m(desde)}–${dia(hasta)} ${m(hasta)} ${year}`
}

/**
 * Expande la frecuencia en ventanas trazables para que el destinatario cargue una evidencia por periodo.
 * Las ventanas diarias/semanales se acotan a la vigencia para no crear tareas fuera del año asignado.
 */
export function generarPeriodosAsignacion(year: number, frecuencia: FrecuenciaAsignacion): PeriodoAsignacion[] {
  const inicio = fechaUTC(year, 1, 1)
  const fin = fechaUTC(year, 12, 31)
  const ventanas: Array<[Date, Date]> = []
  const agregar = (desde: Date, hasta: Date) => ventanas.push([desde, hasta])

  if (frecuencia === 'UNICA' || frecuencia === 'ANUAL') {
    agregar(inicio, fin)
  } else if (frecuencia === 'DIARIA' || frecuencia === 'SEMANAL') {
    const paso = frecuencia === 'DIARIA' ? 1 : 7
    for (let offset = 0; offset < 366; offset += paso) {
      const desde = fechaUTC(year, 1, 1 + offset)
      if (desde > fin) break
      const hasta = fechaUTC(year, 1, Math.min(1 + offset + paso - 1, Math.round((fin.getTime() - inicio.getTime()) / 86400000) + 1))
      agregar(desde, hasta)
    }
  } else if (frecuencia === 'QUINCENAL') {
    for (let month = 1; month <= 12; month++) {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
      agregar(fechaUTC(year, month, 1), fechaUTC(year, month, 15))
      agregar(fechaUTC(year, month, 16), fechaUTC(year, month, lastDay))
    }
  } else {
    const span = frecuencia === 'MENSUAL' ? 1 : frecuencia === 'BIMESTRAL' ? 2 : frecuencia === 'TRIMESTRAL' ? 3 : 6
    for (let month = 1; month <= 12; month += span) {
      const lastMonth = Math.min(12, month + span - 1)
      agregar(fechaUTC(year, month, 1), fechaUTC(year, lastMonth, new Date(Date.UTC(year, lastMonth, 0)).getUTCDate()))
    }
  }

  return ventanas.map(([desde, hasta], index) => ({
    periodo_numero: index + 1,
    periodo_nombre: etiqueta(desde, hasta, frecuencia, index + 1, year),
    periodo_desde: aISO(desde),
    periodo_hasta: aISO(hasta),
    mes: desde.getUTCMonth() + 1,
  }))
}
