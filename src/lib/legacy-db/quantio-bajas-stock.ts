/**
 * Bajas de stock de la droguería (Quantio / plexdr), equivalentes a las de `stock_operaciones` de
 * onze_center para las farmacias.
 *
 * Fuente: `stockmovimientos`, los movimientos negativos de tipo
 *   - `E`: ajustes manuales de stock («BAJA DE STOCK …», «POR ACUMUL. DESDE INVENTARIO»).
 *   - `C`: compras (facturas de compra anuladas o en negativo).
 * Es lo mismo que el «Listado de Movimientos de Stock» de Quantio filtrado a bajas: comparado con
 * el de octubre 2026 da las mismas 336 líneas y los mismos totales.
 *
 * Valorización: cantidad (en cajas: la droguería no maneja unidades sueltas) × `productos.Costo` /
 * `productos.UltimoPrecio`, el costo y precio **actuales**, igual que ese listado. Las farmacias
 * usan el costo y precio guardados en cada operación de baja.
 *
 * El motivo en Quantio es texto libre (`Referencia`), así que la clase sale de palabras clave.
 */

import { getQuantioPool, isQuantioDatabaseConfigured } from '@/lib/legacy-db/quantio-mysql';
import { conTimeout } from '@/lib/legacy-db/ventas-legacy-types';
import type { ClaseMotivoBaja } from '@/lib/legacy-db/motivos-baja';

const TIMEOUT_MS = 30_000;

export type BajaQuantioPorReferencia = {
  /** 'E' ajuste manual / 'C' compras. */
  tipo: 'E' | 'C';
  /** Referencia sin números de comprobante / inventario (agrupa «… Nº 793», «FC A-0010 …»). */
  referencia: string;
  clase: ClaseMotivoBaja;
  lineas: number;
  cajas: number;
  /** Positivos: lo que salió del stock, a costo y a PVP. */
  valor_costo: number;
  valor_pvp: number;
};

export type QuantioBajasResult =
  | { ok: true; data: BajaQuantioPorReferencia[] }
  | { ok: false; error: string };

function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Quita lo variable de la referencia para agrupar: números de comprobante, de inventario, fechas. */
export function referenciaAgrupada(tipo: string, referencia: string): string {
  const r = normalizar(referencia);
  if (tipo === 'C') {
    if (/ANULAD/.test(r)) return 'Factura de compra anulada';
    return 'Factura de compra (negativa)';
  }
  return r
    .replace(/\s*N[º°O]?\s*\d+.*$/, '') // «POR ACUMUL. DESDE INVENTARIO Nº 793»
    .replace(/\s+\d[\d/.-]*$/, '') // «AJUSTE CARGA 9057», «ERROR CARGA 18/04»
    .trim() || 'BAJA DE STOCK';
}

/**
 * Clase de una baja de la droguería. Mismo criterio que los motivos de onze:
 *  - pérdida: plata que no vuelve (roturas, uso interno, fuera de mercado, faltantes de inventario
 *    y diferencias de envío a sucursales);
 *  - recuperable: sale para devolver al laboratorio (devoluciones, corto vencimiento);
 *  - ajuste: correcciones administrativas (errores de carga, ajustes, facturas de compra);
 *  - otros: «Baja de Stock» sin detalle del motivo (no entra en el indicador).
 */
export function claseBajaQuantio(tipo: string, referencia: string): ClaseMotivoBaja {
  if (tipo === 'C') return 'ajuste';
  const r = normalizar(referencia);
  if (/DEVO|DEVOL/.test(r)) return 'recuperable';
  if (/CORTO VTO|PROXIMO A VENCER/.test(r)) return 'recuperable';
  if (/AJUSTE|ERROR|CARGA ANTICIPADA|MAL CARGA/.test(r)) return 'ajuste';
  if (/ROTURA|ROTO|MAL ESTADO|USO INTERNO|FUERA (DE )?MERCADO|VENCID|REGALO|DONACION|ROBO|HURTO/.test(r)) {
    return 'perdida';
  }
  if (/ACUMUL.*INVENTARIO/.test(r)) return 'perdida';
  if (/^BAJA DE STOCK DIFE? /.test(r)) return 'perdida';
  return 'otros';
}

/** Bajas de la droguería en [desde, hastaExclusivo), agrupadas por tipo y referencia. */
export async function queryBajasQuantio(
  desdeYmd: string,
  hastaExclusivoYmd: string
): Promise<QuantioBajasResult> {
  if (!isQuantioDatabaseConfigured()) {
    return { ok: false, error: 'MySQL Quantio no configurado' };
  }
  try {
    const consulta = getQuantioPool().query(
      `SELECT m.TipoMovimiento AS tipo,
              m.Referencia AS referencia,
              COUNT(*) AS lineas,
              SUM(-m.Cantidad) AS cajas,
              SUM(-m.Cantidad * COALESCE(p.Costo, 0)) AS valor_costo,
              SUM(-m.Cantidad * COALESCE(p.UltimoPrecio, 0)) AS valor_pvp
         FROM stockmovimientos m
         LEFT JOIN productos p ON p.IDProducto = m.IDProducto
        WHERE m.Fecha >= ? AND m.Fecha < ?
          AND m.Cantidad < 0
          AND m.TipoMovimiento IN ('E', 'C')
        GROUP BY m.TipoMovimiento, m.Referencia`,
      [desdeYmd, hastaExclusivoYmd]
    ) as Promise<[Array<Record<string, unknown>>, unknown]>;
    const [rows] = await conTimeout(consulta, TIMEOUT_MS, 'Quantio bajas de stock');

    // Se reagrupa en Node: la referencia cruda trae números de comprobante en cada fila.
    const porClave = new Map<string, BajaQuantioPorReferencia>();
    for (const r of rows) {
      const tipo = String(r.tipo ?? '').trim() === 'C' ? 'C' : 'E';
      const crudo = String(r.referencia ?? '');
      const referencia = referenciaAgrupada(tipo, crudo);
      const clave = `${tipo}|${referencia}`;
      const a =
        porClave.get(clave) ??
        {
          tipo,
          referencia,
          clase: claseBajaQuantio(tipo, crudo),
          lineas: 0,
          cajas: 0,
          valor_costo: 0,
          valor_pvp: 0,
        };
      a.lineas += Number(r.lineas ?? 0);
      a.cajas += Number(r.cajas ?? 0);
      a.valor_costo += Number(r.valor_costo ?? 0);
      a.valor_pvp += Number(r.valor_pvp ?? 0);
      porClave.set(clave, a);
    }
    return {
      ok: true,
      data: [...porClave.values()].sort((a, b) => b.valor_pvp - a.valor_pvp),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Totales a PVP por clase (lo que usa el tablero). */
export function totalesPorClaseQuantio(
  filas: BajaQuantioPorReferencia[]
): Record<ClaseMotivoBaja, number> {
  const out: Record<ClaseMotivoBaja, number> = { perdida: 0, recuperable: 0, ajuste: 0, otros: 0 };
  for (const f of filas) out[f.clase] += f.valor_pvp;
  return out;
}
