import { execute, query } from '@/lib/db/app-db';
import { detalleInventarioEstaContado } from '@/lib/inventario/consolidar-diferencias-detalle';
import {
  esTipoOrigenDiferenciasParaAuditoria,
  inferirTipoControlInventario,
} from '@/lib/inventario/tipo-control';

type DetallePendiente = {
  id: string;
  producto_id_sistema: string;
  stock_sist_cajas?: number | null;
  stock_sist_unidades?: number | null;
  stock_sistema?: number | null;
  stock_real_cajas?: number | null;
  stock_real_unidades?: number | null;
};

/**
 * En auditoría de stock: marca líneas sin contar como controladas
 * (stock real = stock sistema / 0) y libera `auditado` en el origen de sucursal
 * para que vuelvan a salir en la próxima auditoría.
 */
export async function marcarNoControladosAuditoriaYLiberarOrigen(
  controlId: string,
  sucursalId: number
): Promise<{ marcados: number; liberados: number }> {
  const detalles = await query<DetallePendiente>(
    `select id, producto_id_sistema, stock_sist_cajas, stock_sist_unidades, stock_sistema,
            stock_real_cajas, stock_real_unidades
       from controles_inventario_detalle
      where control_id = $1::uuid`,
    [controlId]
  );

  const pendientes = detalles.filter((d) => !detalleInventarioEstaContado(d));
  if (pendientes.length === 0) return { marcados: 0, liberados: 0 };

  let marcados = 0;
  for (const d of pendientes) {
    const sistC = d.stock_sist_cajas != null ? Number(d.stock_sist_cajas) : 0;
    const sistU = d.stock_sist_unidades != null ? Number(d.stock_sist_unidades) : 0;
    const stockSistema =
      d.stock_sistema != null && Number.isFinite(Number(d.stock_sistema))
        ? Number(d.stock_sistema)
        : sistC + sistU;

    try {
      await execute(
        `update controles_inventario_detalle
            set stock_sist_cajas = $2, stock_sist_unidades = $3, stock_sistema = $4,
                stock_real_cajas = $2, stock_real_unidades = $3, stock_real = $4,
                diferencia = 0, con_diferencias = 0, estado = 'auditado', auditado = 1
          where id = $1::uuid`,
        [d.id, sistC, sistU, stockSistema]
      );
    } catch (e) {
      console.error('marcarNoControladosAuditoria:', e instanceof Error ? e.message : e, { detalleId: d.id });
      continue;
    }
    marcados += 1;
  }

  const idsProducto = Array.from(
    new Set(
      pendientes
        .map((d) => String(d.producto_id_sistema ?? '').trim())
        .filter((id) => id.length > 0)
    )
  );
  if (idsProducto.length === 0) return { marcados, liberados: 0 };

  // Controles de sucursal (origen de las diferencias) en esta sucursal.
  const controlesSuc = await query<{
    id: string;
    origen: string | null;
    tipo: string | null;
    descripcion: string | null;
  }>(
    `select id, origen, tipo, descripcion
       from controles_inventario
      where sucursal_id = $1 and id <> $2::uuid`,
    [sucursalId, controlId]
  );

  const idsControlesOrigen = controlesSuc
    .filter((c) => esTipoOrigenDiferenciasParaAuditoria(inferirTipoControlInventario(c)))
    .map((c) => String(c.id));

  if (idsControlesOrigen.length === 0) return { marcados, liberados: 0 };

  // Liberar flag auditado en el origen para que vuelvan a la cola.
  const liberados = await execute(
    `update controles_inventario_detalle
        set auditado = 0
      where control_id = any($1::uuid[]) and producto_id_sistema = any($2::text[]) and auditado = 1`,
    [idsControlesOrigen, idsProducto]
  );

  return { marcados, liberados };
}
