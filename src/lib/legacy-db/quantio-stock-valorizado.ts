/**
 * Stock valorizado de la droguería (Quantio / plexdr), equivalente a `queryStockValorizado` de onze.
 *
 * Fuente: `stock` (un solo depósito; la droguería no maneja unidades sueltas, `Unidades` = 0)
 * × `productos.Costo`, el mismo costo con que se valorizan sus bajas (quantio-bajas-stock).
 * Si un producto no tiene costo se usa `UltimoPrecio`, igual que el fallback de onze.
 *
 * No hay valor PPP: en Quantio `productos.costoPPP` está en otra escala (≈ costo / 100) o en 0
 * en la mayoría de los productos, y `UltimoCosto` tiene valores sueltos absurdos. `valor_ppp`
 * queda en 0 y la vista no lo muestra.
 */

import { getQuantioPool, isQuantioDatabaseConfigured } from '@/lib/legacy-db/quantio-mysql';
import { conTimeout } from '@/lib/legacy-db/ventas-legacy-types';
import type { StockValorizado } from '@/lib/legacy-db/mysql-kpis-mensuales';

const TIMEOUT_MS = 30_000;

export async function queryStockValorizadoQuantio(): Promise<
  { ok: true; data: StockValorizado } | { ok: false; error: string }
> {
  if (!isQuantioDatabaseConfigured()) {
    return { ok: false, error: 'MySQL Quantio no configurado' };
  }
  try {
    const consulta = getQuantioPool().query(
      `SELECT COUNT(*) AS productos,
              SUM(s.Cantidad) AS cajas,
              SUM(s.Cantidad * COALESCE(NULLIF(p.Costo, 0), p.UltimoPrecio, 0)) AS valor_costo
         FROM stock s
         LEFT JOIN productos p ON p.IDProducto = s.IDProducto
        WHERE s.Cantidad > 0`
    ) as Promise<[Array<Record<string, unknown>>, unknown]>;
    const [rows] = await conTimeout(consulta, TIMEOUT_MS, 'Quantio stock valorizado');
    const r = rows[0] ?? {};
    return {
      ok: true,
      data: {
        productos: Number(r.productos ?? 0),
        cajas: Number(r.cajas ?? 0),
        valor_costo: Number(r.valor_costo ?? 0),
        valor_ppp: 0,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
