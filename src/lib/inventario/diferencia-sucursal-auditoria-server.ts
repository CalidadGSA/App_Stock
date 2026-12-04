import { query } from '@/lib/db/app-db';
import {
  calcularDiferenciaCajasUnidades,
  clavesProductoId,
  type DiferenciaSucursalCajasUnidades,
} from '@/lib/inventario/diferencia-sucursal-auditoria';

type NombreOperador = { nombrecompleto?: string | null };

type FilaOrigenSucursal = {
  producto_id_sistema: string;
  stock_sist_cajas: number | null;
  stock_sist_unidades: number | null;
  stock_real_cajas: number | null;
  stock_real_unidades: number | null;
  fecha_registro: string | null;
  controles_inventario?:
    | { operadores?: NombreOperador | NombreOperador[] | null }
    | Array<{ operadores?: NombreOperador | NombreOperador[] | null }>
    | null;
};

function operadorDeFila(row: FilaOrigenSucursal): string | null {
  const cab = Array.isArray(row.controles_inventario)
    ? row.controles_inventario[0]
    : row.controles_inventario;
  const op = Array.isArray(cab?.operadores) ? cab?.operadores[0] : cab?.operadores;
  return String(op?.nombrecompleto ?? '').trim() || null;
}

/**
 * Diferencia que la sucursal marcó al ajustar (línea origen con `auditado = 1`).
 */
export async function cargarDiferenciasSucursalPorProducto(
  sucursalId: number,
  productoIds: string[]
): Promise<Map<string, DiferenciaSucursalCajasUnidades>> {
  const out = new Map<string, DiferenciaSucursalCajasUnidades>();
  const ids = Array.from(
    new Set(productoIds.map((id) => String(id ?? '').trim()).filter(Boolean))
  );
  if (ids.length === 0 || !Number.isFinite(sucursalId)) return out;

  // La primera línea (por fecha de registro) de cada producto.
  const filas = await query<FilaOrigenSucursal>(
    `select distinct on (btrim(d.producto_id_sistema))
            d.producto_id_sistema, d.stock_sist_cajas, d.stock_sist_unidades, d.stock_real_cajas,
            d.stock_real_unidades, d.fecha_registro,
            json_build_object('operadores', (select json_build_object('nombrecompleto', o.nombrecompleto)
                                              from operadores o where o.idoperador = c.usuario_id)) as controles_inventario
       from controles_inventario_detalle d
       join controles_inventario c on c.id = d.control_id
      where c.sucursal_id = $1 and d.auditado = 1 and d.producto_id_sistema = any($2::text[])
      order by btrim(d.producto_id_sistema), d.fecha_registro, d.id`,
    [sucursalId, ids]
  );
  const porProducto = new Map<string, FilaOrigenSucursal>();
  for (const row of filas) {
    const pid = String(row.producto_id_sistema ?? '').trim();
    if (pid && !porProducto.has(pid)) porProducto.set(pid, row);
  }

  for (const [pid, row] of porProducto) {
    const dif = calcularDiferenciaCajasUnidades(
      row.stock_sist_cajas,
      row.stock_sist_unidades,
      row.stock_real_cajas,
      row.stock_real_unidades
    );
    if (!dif) continue;
    const conOperador = { ...dif, operador: operadorDeFila(row) };
    for (const k of clavesProductoId(pid)) {
      out.set(k, conOperador);
    }
  }

  return out;
}
