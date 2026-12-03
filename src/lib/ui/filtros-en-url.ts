/**
 * Guarda los filtros (y la página) de un listado en la URL actual, sin navegar ni agregar una
 * entrada al historial. Así, al entrar a un detalle y volver atrás, el listado se rearma con los
 * mismos filtros leyéndolos de `useSearchParams`.
 *
 * Los valores vacíos se omiten para que la URL quede limpia.
 */
export function guardarFiltrosEnUrl(
  filtros: Record<string, string | number | null | undefined>
): void {
  if (typeof window === 'undefined') return;
  const qs = new URLSearchParams();
  for (const [clave, valor] of Object.entries(filtros)) {
    if (valor === null || valor === undefined || valor === '') continue;
    qs.set(clave, String(valor));
  }
  const query = qs.toString();
  const url = `${window.location.pathname}${query ? `?${query}` : ''}`;
  if (url === `${window.location.pathname}${window.location.search}`) return;
  // Next (app router) sincroniza `useSearchParams` con replaceState.
  window.history.replaceState(null, '', url);
}

/** Página (≥ 1) leída de la URL; cualquier otra cosa es la 1. */
export function paginaDesdeUrl(valor: string | null): number {
  const n = Number.parseInt(String(valor ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}
