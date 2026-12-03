/**
 * Inventario de stock negativo: hasta 50 productos activos de una categoría macro que hoy tienen
 * stock negativo en la sucursal, para recontarlos.
 *
 * - Stock: Onze (`stock`, por sucursal) o, en la droguería, Quantio (`stock`, sumando depósitos).
 *   Negativo = cajas < 0, o cajas en 0 con unidades sueltas negativas.
 * - Activo: igual que el resto de la app (`activo = 'S'` o activado a mano con `activomanual`).
 * - Categoría macro: las mismas reglas que el inventario diario. Sucursales por `categoriastock`;
 *   la droguería por `proveedormarrone` (ver `resolverCategoriaMacroDrogueria`).
 * - Entra cualquier producto activo, sin importar el precio ni si es hospitalario (a diferencia
 *   de la base del diario), salvo retiros, bonos, envíos y tomas, que no son mercadería.
 * - Primero los más negativos. No repite productos que están en otro inventario de stock negativo
 *   abierto, ni los que ya se contaron en uno y esperan el ajuste (ver `productosYaRevisados`).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { getPadronPool } from '@/lib/padron-final-db';
import { getOnzePool } from '@/lib/legacy-db/mysql-stock';
import { getQuantioPool } from '@/lib/legacy-db/quantio-mysql';
import {
  macroDesdeCategoriaStock,
  resolverCategoriaMacroDrogueria,
  type CategoriaMacro as MacroPadron,
} from '@/lib/inventario/generar-base/padron';
import type { CategoriaMacro } from '@/lib/inventario/categoria-macro';

export const MAX_PRODUCTOS_STOCK_NEGATIVO = 50;

/**
 * Servicios que se facturan como producto y no son mercadería contable: retiros (de vales,
 * call center, e-commerce, planes), bonos, envíos y tomas (de presión, de glucosa).
 */
const SERVICIOS_NO_CONTABLES = /^\s*(RETIRO|BONO|ENV[IÍ]O|TOMA)\b/i;

export type ProductoStockNegativo = {
  idproducto: string;
  codebar: string | null;
  producto: string;
  presentacion: string | null;
  laboratorio: string | null;
  cajas: number;
  unidades: number;
};

const ACTIVO_SQL =
  "(UPPER(BTRIM(COALESCE(activo, ''))) = 'S' OR UPPER(BTRIM(COALESCE(activomanual, ''))) = 'S')";

const MACRO_A_INVENTARIO: Partial<Record<MacroPadron, CategoriaMacro>> = {
  Farma: 'FARMA',
  Bienestar: 'BIENESTAR',
  Psicotropicos: 'PSICOTROPICOS',
};

function n(v: unknown): number {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
}

/** Productos con stock negativo en la sucursal: id → cajas y unidades sueltas. */
async function stockNegativo(
  sucursalId: number,
  esDrogueria: boolean
): Promise<Map<string, { cajas: number; unidades: number }>> {
  const mapa = new Map<string, { cajas: number; unidades: number }>();
  if (esDrogueria) {
    const [rows] = (await getQuantioPool().query(
      `SELECT IDProducto, SUM(Cantidad) AS cajas, SUM(COALESCE(Unidades, 0)) AS unidades
         FROM stock
        GROUP BY IDProducto
       HAVING SUM(Cantidad) < 0 OR (SUM(Cantidad) <= 0 AND SUM(COALESCE(Unidades, 0)) < 0)`
    )) as [Array<Record<string, unknown>>, unknown];
    for (const r of rows) mapa.set(String(Number(r.IDProducto)), { cajas: n(r.cajas), unidades: n(r.unidades) });
    return mapa;
  }
  const onze = await getOnzePool();
  if (!onze) throw new Error('La base del ERP de sucursales (Onze) no está configurada');
  const [rows] = (await onze.query(
    `SELECT IDProducto, Cantidad, COALESCE(Unidades, 0) AS Unidades
       FROM stock
      WHERE Sucursal = ? AND (Cantidad < 0 OR (Cantidad <= 0 AND COALESCE(Unidades, 0) < 0))`,
    [sucursalId]
  )) as [Array<Record<string, unknown>>, unknown];
  for (const r of rows) mapa.set(String(Number(r.IDProducto)), { cajas: n(r.Cantidad), unidades: n(r.Unidades) });
  return mapa;
}

/** Se miran los inventarios de stock negativo de los últimos días (más atrás ya se ajustó). */
const DIAS_INVENTARIOS_PREVIOS = 10;

/**
 * Productos que no hay que volver a traer:
 *  - los que están en un inventario de stock negativo abierto de la sucursal;
 *  - los que ya se contaron en uno cerrado y tienen la diferencia sin ajustar: el stock va a
 *    seguir negativo hasta el ajuste, y volver a contarlos no sirve. Cuando se ajustan, el stock
 *    deja de estar en negativo y salen solos de la lista.
 */
async function productosYaRevisados(
  admin: SupabaseClient,
  sucursalId: number
): Promise<{ abiertos: Set<string>; pendientesAjuste: Set<string> }> {
  const abiertos = new Set<string>();
  const pendientesAjuste = new Set<string>();
  // Primero los controles (pocos) y después sus líneas: filtrar el detalle por el join es lento.
  const desde = new Date(Date.now() - DIAS_INVENTARIOS_PREVIOS * 86_400_000).toISOString();
  const { data: controles, error: e1 } = await admin
    .from('controles_inventario')
    .select('id, estado')
    .eq('sucursal_id', sucursalId)
    .eq('tipo', 'stock_negativo')
    .gte('fecha_inicio', desde);
  if (e1) throw new Error(e1.message);
  const estadoPorControl = new Map(
    ((controles ?? []) as Array<{ id: string; estado: string }>).map((c) => [String(c.id), c.estado])
  );
  const ids = [...estadoPorControl.keys()];
  // PostgREST corta en 1000 filas aunque se pida más: se pagina dentro de cada lote.
  const lotes: Array<{ ids: string[]; offset: number }> = [];
  for (let i = 0; i < ids.length; i += 100) lotes.push({ ids: ids.slice(i, i + 100), offset: 0 });
  while (lotes.length > 0) {
    const lote = lotes[0]!;
    const { data, error } = await admin
      .from('controles_inventario_detalle')
      .select('control_id, producto_id_sistema, con_diferencias, ajustado')
      .in('control_id', lote.ids)
      .order('id', { ascending: true })
      .range(lote.offset, lote.offset + 999);
    if (error) throw new Error(error.message);
    if ((data ?? []).length < 1000) lotes.shift();
    else lote.offset += 1000;
    for (const d of (data ?? []) as Array<{
      control_id: string;
      producto_id_sistema: string;
      con_diferencias: number | null;
      ajustado: number | boolean | null;
    }>) {
      const id = String(Number(d.producto_id_sistema));
      if (estadoPorControl.get(String(d.control_id)) === 'en_progreso') abiertos.add(id);
      else if (Number(d.con_diferencias ?? 0) === 1 && !(Number(d.ajustado ?? 0) === 1 || d.ajustado === true)) {
        pendientesAjuste.add(id);
      }
    }
  }
  return { abiertos, pendientesAjuste };
}

export type StockNegativoPorMacro = {
  /** Disponibles para un inventario nuevo, del más negativo al menos negativo (sin el tope de 50). */
  productos: Record<CategoriaMacro, ProductoStockNegativo[]>;
  /** Ya contados en un inventario de stock negativo, con la diferencia sin ajustar. */
  esperandoAjuste: Record<CategoriaMacro, number>;
  /** En un inventario de stock negativo abierto. */
  enInventarioAbierto: Record<CategoriaMacro, number>;
};

/** Productos activos con stock negativo de la sucursal, por categoría macro. */
export async function productosConStockNegativo(
  admin: SupabaseClient,
  sucursalId: number,
  esDrogueria: boolean
): Promise<StockNegativoPorMacro> {
  const [negativos, revisados] = await Promise.all([
    stockNegativo(sucursalId, esDrogueria),
    productosYaRevisados(admin, sucursalId),
  ]);
  const resultado: StockNegativoPorMacro = {
    productos: { FARMA: [], BIENESTAR: [], PSICOTROPICOS: [] },
    esperandoAjuste: { FARMA: 0, BIENESTAR: 0, PSICOTROPICOS: 0 },
    enInventarioAbierto: { FARMA: 0, BIENESTAR: 0, PSICOTROPICOS: 0 },
  };
  const ids = [...negativos.keys()];
  if (ids.length === 0) return resultado;

  const { rows } = await getPadronPool().query<{
    idproducto: string;
    codebar: string | null;
    producto: string | null;
    presentacion: string | null;
    laboratorio: string | null;
    categoriastock: string | null;
    proveedormarrone: string | null;
    categoria: string | null;
    formadesc: string | null;
  }>(
    `SELECT BTRIM(idproducto) AS idproducto,
            NULLIF(BTRIM(codebar), '') AS codebar,
            BTRIM(producto) AS producto,
            NULLIF(BTRIM(presentacion), '') AS presentacion,
            NULLIF(BTRIM(nombrelab), '') AS laboratorio,
            BTRIM(categoriastock) AS categoriastock,
            BTRIM(proveedormarrone) AS proveedormarrone,
            BTRIM(categoria) AS categoria,
            BTRIM(formadesc) AS formadesc
       FROM padron_final
      WHERE BTRIM(idproducto) = ANY($1::text[])
        AND ${ACTIVO_SQL}`,
    [ids]
  );

  for (const r of rows) {
    if (SERVICIOS_NO_CONTABLES.test(String(r.producto ?? ''))) continue;
    const macroPadron = esDrogueria
      ? resolverCategoriaMacroDrogueria(r.proveedormarrone ?? '', r.categoria ?? '', r.formadesc ?? '')
      : macroDesdeCategoriaStock(r.categoriastock);
    const macro = MACRO_A_INVENTARIO[macroPadron];
    const clave = String(Number(r.idproducto));
    const stock = negativos.get(clave);
    if (!macro || !stock) continue;
    if (revisados.abiertos.has(clave)) {
      resultado.enInventarioAbierto[macro] += 1;
      continue;
    }
    if (revisados.pendientesAjuste.has(clave)) {
      resultado.esperandoAjuste[macro] += 1;
      continue;
    }
    resultado.productos[macro].push({
      idproducto: r.idproducto,
      codebar: r.codebar,
      producto: String(r.producto ?? '').trim() || `Producto ${r.idproducto}`,
      presentacion: r.presentacion,
      laboratorio: r.laboratorio,
      cajas: stock.cajas,
      unidades: stock.unidades,
    });
  }
  for (const lista of Object.values(resultado.productos)) {
    lista.sort((a, b) => a.cajas - b.cajas || a.unidades - b.unidades || a.producto.localeCompare(b.producto, 'es'));
  }
  return resultado;
}
