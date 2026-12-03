import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Historial de ajustes de un producto en una sucursal, a partir de las líneas de
 * `controles_inventario_detalle` (indexada por `producto_id_sistema`):
 *
 * - Último ajuste: línea con `ajustado = 1` y estado `ajustado_sucursal` / `ajustado_auditoria`
 *   (las `descartado` también tienen `ajustado = 1` pero no se exportaron a Plex: no cuentan).
 * - Sin ajustar: línea de un control **cerrado** con diferencia y `ajustado = 0`. Es justo lo que
 *   va a tomar el próximo CSV de ajuste (mismo criterio que /api/inventario/export).
 */
export type LineaAjusteProducto = {
  detalle_id: string;
  control_id: string;
  /** Cierre del control (o fecha de conteo si no tiene cierre). */
  fecha: string | null;
  cajas: number;
  unidades: number;
  origen: 'Sucursal' | 'Auditoria';
  /** Operador que hizo el control donde se contó la línea ajustada. */
  operador: string | null;
};

type NombreOperador = { nombrecompleto?: string | null };

type CabeceraControl = {
  fecha_fin?: string | null;
  origen?: string | null;
  operadores?: NombreOperador | NombreOperador[] | null;
};

/** Nombre del operador de un join PostgREST (puede venir como objeto o como arreglo). */
export function nombreOperadorJoin(
  op: NombreOperador | NombreOperador[] | null | undefined
): string | null {
  const o = Array.isArray(op) ? op[0] : op;
  return String(o?.nombrecompleto ?? '').trim() || null;
}

type Fila = {
  id: string;
  control_id: string;
  producto_id_sistema: string | null;
  stock_sist_cajas: number | null;
  stock_sist_unidades: number | null;
  stock_real_cajas: number | null;
  stock_real_unidades: number | null;
  fecha_registro: string | null;
  controles_inventario:
    | CabeceraControl
    | CabeceraControl[]
    | null;
};

const SELECT =
  'id, control_id, producto_id_sistema, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades, fecha_registro, controles_inventario!inner(sucursal_id, estado, fecha_fin, origen, operadores(nombrecompleto))';
const LOTE_IDS = 200;
const LOTE_FILAS = 1000;

function idsUnicos(productoIds: Array<string | number | null | undefined>): string[] {
  return Array.from(new Set(productoIds.map((id) => String(id ?? '').trim()).filter(Boolean)));
}

function aLinea(row: Fila): LineaAjusteProducto | null {
  const cab = Array.isArray(row.controles_inventario)
    ? row.controles_inventario[0]
    : row.controles_inventario;
  const cajas = Number(row.stock_real_cajas ?? 0) - Number(row.stock_sist_cajas ?? 0);
  const unidades = Number(row.stock_real_unidades ?? 0) - Number(row.stock_sist_unidades ?? 0);
  if (!Number.isFinite(cajas) || !Number.isFinite(unidades)) return null;
  if (cajas === 0 && unidades === 0) return null;
  return {
    detalle_id: row.id,
    control_id: row.control_id,
    fecha: cab?.fecha_fin ?? row.fecha_registro ?? null,
    cajas,
    unidades,
    origen: cab?.origen === 'Auditoria' ? 'Auditoria' : 'Sucursal',
    operador: nombreOperadorJoin(cab?.operadores),
  };
}

/** Se queda con la línea más reciente por producto. */
function masRecientePorProducto(filas: Fila[]): Map<string, LineaAjusteProducto> {
  const out = new Map<string, LineaAjusteProducto>();
  for (const row of filas) {
    const pid = String(row.producto_id_sistema ?? '').trim();
    if (!pid) continue;
    const linea = aLinea(row);
    if (!linea) continue;
    const prev = out.get(pid);
    if (!prev || String(linea.fecha ?? '') > String(prev.fecha ?? '')) out.set(pid, linea);
  }
  return out;
}

async function leerFilas(
  admin: SupabaseClient,
  sucursalId: number,
  productoIds: string[],
  excluirControlId: string | null,
  tipo: 'ajustadas' | 'sin_ajustar'
): Promise<Fila[]> {
  const filas: Fila[] = [];
  for (let i = 0; i < productoIds.length; i += LOTE_IDS) {
    const lote = productoIds.slice(i, i + LOTE_IDS);
    for (let offset = 0; ; offset += LOTE_FILAS) {
      let q = admin
        .from('controles_inventario_detalle')
        .select(SELECT)
        .eq('controles_inventario.sucursal_id', sucursalId)
        .eq('con_diferencias', 1)
        .in('producto_id_sistema', lote);
      q =
        tipo === 'ajustadas'
          ? q.eq('ajustado', 1).in('estado', ['ajustado_sucursal', 'ajustado_auditoria'])
          : q.eq('ajustado', 0).eq('controles_inventario.estado', 'cerrado');
      if (excluirControlId) q = q.neq('control_id', excluirControlId);
      const { data, error } = await q
        .order('id', { ascending: true })
        .range(offset, offset + LOTE_FILAS - 1);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as unknown as Fila[];
      filas.push(...rows);
      if (rows.length < LOTE_FILAS) break;
    }
  }
  return filas;
}

/** Último ajuste exportado (a Plex) de cada producto en la sucursal. */
export async function cargarUltimoAjustePorProducto(
  admin: SupabaseClient,
  sucursalId: number,
  productoIds: Array<string | number | null | undefined>,
  excluirControlId: string | null = null
): Promise<Map<string, LineaAjusteProducto>> {
  const ids = idsUnicos(productoIds);
  if (ids.length === 0 || !Number.isFinite(sucursalId)) return new Map();
  return masRecientePorProducto(
    await leerFilas(admin, sucursalId, ids, excluirControlId, 'ajustadas')
  );
}

/** Diferencias de controles cerrados que todavía no se ajustaron (la más reciente por producto). */
export async function cargarSinAjustarPorProducto(
  admin: SupabaseClient,
  sucursalId: number,
  productoIds: Array<string | number | null | undefined>,
  excluirControlId: string | null = null
): Promise<Map<string, LineaAjusteProducto>> {
  const ids = idsUnicos(productoIds);
  if (ids.length === 0 || !Number.isFinite(sucursalId)) return new Map();
  return masRecientePorProducto(
    await leerFilas(admin, sucursalId, ids, excluirControlId, 'sin_ajustar')
  );
}
