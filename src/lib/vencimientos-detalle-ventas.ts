import { query } from '@/lib/db/app-db';

/** Suma `cantidad_vendida` de `vencimientos_detalle_ventas` por `detalle_id`. */
export async function sumarCantidadVendidaPorDetalle(
  detalleIds: string[]
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (detalleIds.length === 0) return map;
  try {
    const rows = await query<{ detalle_id: string; total: number }>(
      `select detalle_id::text as detalle_id, sum(cantidad_vendida) as total
         from vencimientos_detalle_ventas
        where detalle_id = any($1::uuid[])
        group by detalle_id`,
      [detalleIds]
    );
    for (const r of rows) {
      const q = Number(r.total ?? 0);
      if (Number.isFinite(q)) map.set(String(r.detalle_id), q);
    }
  } catch (e) {
    console.error('vencimientos_detalle_ventas (suma):', e instanceof Error ? e.message : e);
  }
  return map;
}
