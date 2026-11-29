export const HSEQ_ERROR_CODES = [
  'HSEQ_DATOS_INVALIDOS',
  'HSEQ_NO_ENCONTRADO',
  'HSEQ_INTEGRIDAD_ARCHIVO',
  'HSEQ_ERROR_INTERNO',
] as const

export type HseqErrorCode = (typeof HSEQ_ERROR_CODES)[number]

const STATUS_BY_CODE: Record<HseqErrorCode, number> = {
  HSEQ_DATOS_INVALIDOS: 400,
  HSEQ_NO_ENCONTRADO: 404,
  HSEQ_INTEGRIDAD_ARCHIVO: 422,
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
