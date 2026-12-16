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

export type VentaDia = {
  dia: string;
  /** Cajas vendidas ese día. */
  cantidad: number;
  /** Unidades sueltas vendidas ese día. */
  unidades: number;
};

const sqlVentasPorDia = (conUnidades: boolean) => `
  select detalle_id::text as detalle_id,
         to_char((created_at at time zone 'America/Argentina/Buenos_Aires')::date, 'YYYY-MM-DD') as dia,
         sum(cantidad_vendida) as total,
         ${conUnidades ? 'sum(unidades_vendidas)' : '0'} as unidades
    from vencimientos_detalle_ventas
   where detalle_id = any($1::uuid[])
   group by 1, 2`;

/**
 * Ventas registradas de cada línea, agrupadas por día (hora Argentina): detalle_id → [{ dia,
 * cantidad, unidades }]. Incluye los ajustes (`es_ajuste`), igual que la suma: corrigen la
 * cantidad vendida.
 */
export async function ventasPorDetalleYDia(detalleIds: string[]): Promise<Map<string, VentaDia[]>> {
  const map = new Map<string, VentaDia[]>();
  if (detalleIds.length === 0) return map;
  try {
    type Fila = { detalle_id: string; dia: string; total: number; unidades: number };
    let rows: Fila[];
    try {
      rows = await query<Fila>(sqlVentasPorDia(true), [detalleIds]);
    } catch (e) {
      // Sin la migración 052 todavía: sin unidades (antes no se registraban).
      if ((e as { code?: string }).code !== '42703') throw e;
      rows = await query<Fila>(sqlVentasPorDia(false), [detalleIds]);
    }
    for (const r of rows) {
      const q = Number(r.total ?? 0);
      const u = Number(r.unidades ?? 0);
      const cantidad = Number.isFinite(q) ? q : 0;
      const unidades = Number.isFinite(u) ? u : 0;
      if (cantidad === 0 && unidades === 0) continue;
      const lista = map.get(String(r.detalle_id)) ?? [];
      lista.push({ dia: String(r.dia), cantidad, unidades });
      map.set(String(r.detalle_id), lista);
    }
  } catch (e) {
    console.error('vencimientos_detalle_ventas (por día):', e instanceof Error ? e.message : e);
  }
  return map;
}
