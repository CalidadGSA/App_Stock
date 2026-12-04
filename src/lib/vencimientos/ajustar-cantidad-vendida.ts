import { execute, queryOne, withTransaction } from '@/lib/db/app-db';
import { sumarCantidadVendidaPorDetalle } from '@/lib/vencimientos-detalle-ventas';

export type AjustarCantidadVendidaResult =
  | {
      ok: true;
      cantidad_vendida_total: number;
      cantidad_restante: number;
      vendido: number;
      cantidad_linea: number;
    }
  | { ok: false; error: string; status: number };

/** Reajusta el total vendido de una línea (0 … cantidad cargada en la línea). */
export async function ajustarCantidadVendidaDetalle(args: {
  detalleId: string;
  sucursalId: number;
  usuarioId: number;
  cantidadVendidaTotal: number;
}): Promise<AjustarCantidadVendidaResult> {
  const { detalleId, sucursalId, usuarioId } = args;
  const nuevaVendida = Math.floor(Number(args.cantidadVendidaTotal));

  if (!Number.isFinite(nuevaVendida) || nuevaVendida < 0) {
    return { ok: false, error: 'La cantidad vendida debe ser un entero mayor o igual a 0.', status: 400 };
  }

  let r: { cantidad: number; eliminado: number; control_id: string; sucursal_id: number } | null;
  try {
    r = await queryOne(
      `select d.control_id, d.cantidad, d.eliminado, c.sucursal_id
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where d.id = $1`,
      [detalleId]
    );
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), status: 500 };
  }
  if (!r) return { ok: false, error: 'Registro no encontrado', status: 404 };

  if (String(r.sucursal_id) !== String(sucursalId)) {
    return { ok: false, error: 'Sin acceso', status: 403 };
  }
  if (Number(r.eliminado ?? 0) === 1) {
    return { ok: false, error: 'La línea fue eliminada por error de carga.', status: 400 };
  }

  const ventasMap = await sumarCantidadVendidaPorDetalle([detalleId]);
  const vendidaActual = ventasMap.get(detalleId) ?? 0;
  const restanteActual = Number(r.cantidad ?? 0);
  const cantidadLinea = restanteActual + vendidaActual;

  if (!Number.isFinite(cantidadLinea) || cantidadLinea <= 0) {
    return { ok: false, error: 'La línea no tiene cantidad cargada para ajustar.', status: 400 };
  }
  if (nuevaVendida > cantidadLinea) {
    return {
      ok: false,
      error: `No podés registrar más de ${cantidadLinea} unidades vendidas en esta línea (cantidad cargada).`,
      status: 400,
    };
  }
  if (nuevaVendida === vendidaActual) {
    return { ok: false, error: 'La cantidad vendida ingresada es igual a la actual.', status: 400 };
  }

  const nuevaRestante = cantidadLinea - nuevaVendida;
  const delta = nuevaVendida - vendidaActual;

  // Línea, registro de la venta y fecha del control juntos (antes: compensación manual si fallaba).
  try {
    await withTransaction(async (db) => {
      await execute(
        'update controles_vencimientos_detalle set cantidad = $1, vendido = $2 where id = $3',
        [nuevaRestante, nuevaRestante <= 0 ? 1 : 0, detalleId],
        db
      );
      await execute(
        `insert into vencimientos_detalle_ventas
           (detalle_id, cantidad_vendida, cantidad_restante_despues, linea_vendida_completa, usuario_id, sucursal_id, es_ajuste)
         values ($1, $2, $3, $4, $5, $6, 1)`,
        [detalleId, delta, nuevaRestante, nuevaRestante <= 0 ? 1 : 0, usuarioId, sucursalId],
        db
      );
      if (r.control_id) {
        await execute('update controles_vencimientos set updated_at = $1 where id = $2', [new Date().toISOString(), r.control_id], db);
      }
    });
  } catch (e) {
    return {
      ok: false,
      error: `No se pudo registrar el ajuste: ${e instanceof Error ? e.message : e}`,
      status: 500,
    };
  }

  return {
    ok: true,
    cantidad_vendida_total: nuevaVendida,
    cantidad_restante: nuevaRestante,
    vendido: nuevaRestante <= 0 ? 1 : 0,
    cantidad_linea: cantidadLinea,
  };
}
