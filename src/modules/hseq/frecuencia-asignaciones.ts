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
export function generarPeriodosAsignacion(year: number, frecuencia: FrecuenciaAsignacion, fechaInicio?: string): PeriodoAsignacion[] {
  const inicioAnio = fechaUTC(year, 1, 1)
  const fin = fechaUTC(year, 12, 31)
  const solicitada = fechaInicio && /^\d{4}-\d{2}-\d{2}$/.test(fechaInicio)
    ? new Date(fechaInicio + 'T00:00:00.000Z')
    : inicioAnio
  if (!Number.isFinite(solicitada.getTime()) || solicitada > fin) return []
  const inicio = new Date(Math.max(inicioAnio.getTime(), solicitada.getTime()))
  const ventanas: Array<[Date, Date]> = []
  const agregar = (desde: Date, hasta: Date) => ventanas.push([desde, hasta])

  if (frecuencia === 'UNICA' || frecuencia === 'ANUAL') {
    agregar(inicio, fin)
  } else if (frecuencia === 'DIARIA' || frecuencia === 'SEMANAL') {
    const paso = frecuencia === 'DIARIA' ? 1 : 7
    for (let offset = 0; ; offset += paso) {
      const desde = new Date(inicio.getTime() + offset * 86400000)
      if (desde > fin) break
      const hasta = new Date(Math.min(fin.getTime(), desde.getTime() + (paso - 1) * 86400000))
      agregar(desde, hasta)
    }
  } else if (frecuencia === 'QUINCENAL') {
    for (let offset = 0; ; offset += 15) {
      const desde = new Date(inicio.getTime() + offset * 86400000)
      if (desde > fin) break
      const hasta = new Date(Math.min(fin.getTime(), desde.getTime() + 14 * 86400000))
      agregar(desde, hasta)
    }
  } else {
    const span = frecuencia === 'MENSUAL' ? 1 : frecuencia === 'BIMESTRAL' ? 2 : frecuencia === 'TRIMESTRAL' ? 3 : 6
    const diaAncla = inicio.getUTCDate()
    const fechaAnclada = (offsetMeses: number) => {
      const mes = new Date(Date.UTC(year, inicio.getUTCMonth() + offsetMeses, 1))
      const ultimoDia = new Date(Date.UTC(mes.getUTCFullYear(), mes.getUTCMonth() + 1, 0)).getUTCDate()
      return fechaUTC(mes.getUTCFullYear(), mes.getUTCMonth() + 1, Math.min(diaAncla, ultimoDia))
    }
    for (let offsetMeses = 0; ; offsetMeses += span) {
      const desde = offsetMeses === 0 ? inicio : fechaAnclada(offsetMeses)
      if (desde > fin) break
      const siguiente = fechaAnclada(offsetMeses + span)
      const hasta = new Date(Math.min(fin.getTime(), siguiente.getTime() - 86400000))
      if (hasta >= desde) agregar(desde, hasta)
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
