type UsuarioClasificacionPesv = {
  role?: string | null
  area?: string | string[] | null
}

/** Solo administración, operaciones o el rol global admin pueden clasificar fichas PESV. */
export function puedeClasificarPesv(usuario?: UsuarioClasificacionPesv | null): boolean {
  if (usuario?.role?.toLowerCase() === 'admin') return true
  const areas = Array.isArray(usuario?.area) ? usuario.area : usuario?.area ? [usuario.area] : []
  return areas.includes('administracion') || areas.includes('operaciones')
}
