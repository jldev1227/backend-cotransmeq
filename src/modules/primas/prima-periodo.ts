const MESES = ['', 'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function fechaSoloDia(value: string | Date | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function formatoFecha(value: string): string {
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

export function etiquetaPeriodoPrima(prima: {
  mes: number;
  anio: number;
  fecha_inicio_periodo?: string | Date | null;
  fecha_fin_periodo?: string | Date | null;
}): string {
  const year = Number(prima.anio);
  const month = Number(prima.mes);
  const startDefault = month === 6 ? `${year}-01-01` : month === 12 ? `${year}-07-01` : `${year}-${String(month).padStart(2, '0')}-01`;
  const endDefault = month === 6
    ? `${year}-06-30`
    : month === 12
      ? `${year}-12-30`
      : new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const start = fechaSoloDia(prima.fecha_inicio_periodo) || startDefault;
  const end = fechaSoloDia(prima.fecha_fin_periodo) || endDefault;
  return `mes de ${MESES[month] ?? month} ${year} · del ${formatoFecha(start)} al ${formatoFecha(end)}`;
}
