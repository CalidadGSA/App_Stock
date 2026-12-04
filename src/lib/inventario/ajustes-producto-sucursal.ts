import { query } from '@/lib/db/app-db';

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
  sucursalId: number,
  productoIds: string[],
  excluirControlId: string | null,
  tipo: 'ajustadas' | 'sin_ajustar'
): Promise<Fila[]> {
  const params: unknown[] = [sucursalId, productoIds];
  const where = ['c.sucursal_id = $1', 'd.con_diferencias = 1', 'd.producto_id_sistema = any($2::text[])'];
  if (tipo === 'ajustadas') {
    where.push('d.ajustado = 1', `d.estado in ('ajustado_sucursal', 'ajustado_auditoria')`);
  } else {
    where.push('d.ajustado = 0', `c.estado = 'cerrado'`);
  }
  if (excluirControlId) {
    params.push(excluirControlId);
    where.push(`d.control_id <> $${params.length}::uuid`);
  }
  return query<Fila>(
    `select d.id, d.control_id, d.producto_id_sistema, d.stock_sist_cajas, d.stock_sist_unidades,
            d.stock_real_cajas, d.stock_real_unidades, d.fecha_registro,
            json_build_object(
              'sucursal_id', c.sucursal_id, 'estado', c.estado, 'fecha_fin', c.fecha_fin, 'origen', c.origen,
              'operadores', (select json_build_object('nombrecompleto', o.nombrecompleto)
                               from operadores o where o.idoperador = c.usuario_id)
            ) as controles_inventario
       from controles_inventario_detalle d
       join controles_inventario c on c.id = d.control_id
      where ${where.join(' and ')}
      order by d.id`,
    params
  );
}

/** Último ajuste exportado (a Plex) de cada producto en la sucursal. */
export async function cargarUltimoAjustePorProducto(
  sucursalId: number,
  productoIds: Array<string | number | null | undefined>,
  excluirControlId: string | null = null
): Promise<Map<string, LineaAjusteProducto>> {
  const ids = idsUnicos(productoIds);
  if (ids.length === 0 || !Number.isFinite(sucursalId)) return new Map();
  return masRecientePorProducto(await leerFilas(sucursalId, ids, excluirControlId, 'ajustadas'));
}

/** Diferencias de controles cerrados que todavía no se ajustaron (la más reciente por producto). */
export async function cargarSinAjustarPorProducto(
  sucursalId: number,
  productoIds: Array<string | number | null | undefined>,
  excluirControlId: string | null = null
): Promise<Map<string, LineaAjusteProducto>> {
  const ids = idsUnicos(productoIds);
  if (ids.length === 0 || !Number.isFinite(sucursalId)) return new Map();
  return masRecientePorProducto(await leerFilas(sucursalId, ids, excluirControlId, 'sin_ajustar'));
}
