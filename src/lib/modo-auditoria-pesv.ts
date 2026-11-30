import { AsyncLocalStorage } from 'node:async_hooks'
import { Prisma } from '@prisma/client'

interface ContextoAuditoriaPesv {
  activo: boolean
}

const contextoAuditoriaPesv = new AsyncLocalStorage<ContextoAuditoriaPesv>()

export function conContextoAuditoriaPesv<T>(activo: boolean, ejecutar: () => T): T {
  return contextoAuditoriaPesv.run({ activo }, ejecutar)
}

export function activarContextoAuditoriaPesv(activo: boolean): void {
  const contexto = contextoAuditoriaPesv.getStore()
  if (contexto) contexto.activo = activo
}

export function modoAuditoriaPesvActivo(): boolean {
  return contextoAuditoriaPesv.getStore()?.activo === true
}

/** Aplica un filtro relacional solo en peticiones con modo auditoría activo. */
export function condicionAuditoriaPesv(filtro: Prisma.Sql): Prisma.Sql {
  return modoAuditoriaPesvActivo() ? filtro : Prisma.sql`TRUE`
}
