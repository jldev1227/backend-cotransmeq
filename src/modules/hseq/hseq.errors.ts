export const HSEQ_ERROR_CODES = [
  'HSEQ_DATOS_INVALIDOS',
  'HSEQ_NO_ENCONTRADO',
  'HSEQ_INTEGRIDAD_ARCHIVO',
  'HSEQ_EVIDENCIA_CERRADA',
  'HSEQ_ERROR_INTERNO',
] as const

export type HseqErrorCode = (typeof HSEQ_ERROR_CODES)[number]

const STATUS_BY_CODE: Record<HseqErrorCode, number> = {
  HSEQ_DATOS_INVALIDOS: 400,
  HSEQ_NO_ENCONTRADO: 404,
  HSEQ_INTEGRIDAD_ARCHIVO: 422,
  HSEQ_EVIDENCIA_CERRADA: 409,
  HSEQ_ERROR_INTERNO: 500,
}

export class HseqError extends Error {
  readonly code: HseqErrorCode
  readonly statusCode: number

  constructor(code: HseqErrorCode, message: string) {
    super(message)
    this.name = 'HseqError'
    this.code = code
    this.statusCode = STATUS_BY_CODE[code]
  }
}

/** Los adjuntos solo son editables mientras la entrega sigue en revisión. */
export function assertEvidencePendingReview(evidence: { estado?: unknown } | null | undefined): void {
  if (evidence?.estado !== 'CARGADA') {
    throw new HseqError('HSEQ_EVIDENCIA_CERRADA', 'Los adjuntos solo se pueden editar mientras la evidencia está en revisión. Después del veredicto, queda en solo lectura.')
  }
}
