/**
 * Drogas por id de producto para las exportaciones. Si Onze no responde devuelve un mapa vacío:
 * el archivo se exporta igual, con la columna de droga en blanco.
 */
export async function cargarDrogasProductos(ids: string[]): Promise<Record<string, string>> {
  const unicos = Array.from(new Set(ids.map((x) => String(x ?? '').trim()).filter(Boolean)));
  if (unicos.length === 0) return {};
  try {
    const res = await fetch('/api/productos/drogas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: unicos }),
    });
    const json = (await res.json()) as { data?: Record<string, string> };
    return res.ok ? (json.data ?? {}) : {};
  } catch {
    return {};
  }
}
