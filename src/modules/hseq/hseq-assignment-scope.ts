/** Valida y normaliza el subconjunto de evidencias esperado asociado a cada requisito. */
export async function validarEvidenciasAsignacion(
  db: any,
  raw: unknown,
  requisitoIds: string[],
  fail: (message: string) => never,
): Promise<Record<string, string[]>> {
  if (raw == null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('La selección de evidencias no tiene un formato válido.')

  const seleccion: Record<string, string[]> = {}
  for (const [requisitoId, rawItems] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(rawItems)) fail('La selección de evidencias de un requisito no tiene un formato válido.')
    const itemIds = [...new Set(rawItems.map(String).filter(Boolean))]
    if (!itemIds.length) continue
    if (!requisitoIds.includes(requisitoId)) fail('Selecciona evidencias únicamente de los requisitos incluidos en la asignación.')
    seleccion[requisitoId] = itemIds
  }

  const pares = Object.entries(seleccion).flatMap(([requisito_id, itemIds]) => itemIds.map((requisito_item_id) => ({ requisito_id, requisito_item_id })))
  const itemIds = [...new Set(pares.map((item) => item.requisito_item_id))]
  if (!itemIds.length) return seleccion
  if (itemIds.length !== pares.length) fail('Una evidencia no se puede asignar a más de un requisito.')

  const existentes = await db.hseq_requisito_item.findMany({
    where: { id: { in: itemIds }, activo: true },
    select: { id: true, requisito_id: true },
  })
  if (existentes.length !== itemIds.length) fail('Una de las evidencias seleccionadas ya no está activa o no existe.')
  const requisitoPorItem = new Map(existentes.map((item: any) => [item.id, item.requisito_id]))
  if (pares.some((item) => requisitoPorItem.get(item.requisito_item_id) !== item.requisito_id)) {
    fail('Cada evidencia debe pertenecer al requisito bajo el que se seleccionó.')
  }
  return seleccion
}
