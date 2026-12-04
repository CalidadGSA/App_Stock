import { execute, query } from '@/lib/db/app-db';

type DetalleInventario = {
  id: string;
  stock_sist_cajas?: number | null;
  stock_sist_unidades?: number | null;
  stock_real_cajas?: number | null;
  stock_real_unidades?: number | null;
  stock_sistema?: number | null;
  stock_real?: number | null;
  diferencia?: number | null;
};

export function detalleInventarioTieneDiferencia(d: DetalleInventario): boolean {
  const sistC = d.stock_sist_cajas;
  const sistU = d.stock_sist_unidades;
  const realC = d.stock_real_cajas;
  const realU = d.stock_real_unidades;

  if (sistC != null && sistU != null && realC != null && realU != null) {
    return realC - sistC !== 0 || realU - sistU !== 0;
  }

  const diffTotal = Number(d.diferencia ?? 0);
  if (diffTotal !== 0) return true;

  const ss = d.stock_sistema != null ? Number(d.stock_sistema) : null;
  const sr = d.stock_real != null ? Number(d.stock_real) : null;
  if (ss != null && sr != null && ss !== sr) return true;

  return false;
}

export function detalleInventarioEstaContado(d: DetalleInventario): boolean {
  return d.stock_real_cajas != null || d.stock_real_unidades != null;
}

/** Persiste con_diferencias/estado según stock sistema vs real antes de cerrar el control. */
export async function consolidarDiferenciasDetalleControl(
  controlId: string
): Promise<{ lineasActualizadas: number; lineasConDiferencia: number }> {
  const detalles = await query<DetalleInventario>(
    `select id, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades,
            stock_sistema, stock_real, diferencia
       from controles_inventario_detalle
      where control_id = $1::uuid`,
    [controlId]
  );

  const ids: string[] = [];
  const marcas: number[] = [];
  let lineasConDiferencia = 0;

  for (const d of detalles) {
    if (!detalleInventarioEstaContado(d)) continue;
    const conDiferencias = detalleInventarioTieneDiferencia(d) ? 1 : 0;
    if (conDiferencias) lineasConDiferencia += 1;
    ids.push(d.id);
    marcas.push(conDiferencias);
  }

  let lineasActualizadas = 0;
  if (ids.length > 0) {
    try {
      lineasActualizadas = await execute(
        `update controles_inventario_detalle d
            set con_diferencias = v.con_diferencias,
                estado = case when v.con_diferencias = 1 then 'con_diferencia' else 'sin_diferencias' end
           from unnest($1::uuid[], $2::smallint[]) as v(id, con_diferencias)
          where d.id = v.id`,
        [ids, marcas]
      );
    } catch (e) {
      console.error('consolidarDiferenciasDetalleControl:', e instanceof Error ? e.message : e, { controlId });
    }
  }

  return { lineasActualizadas, lineasConDiferencia };
}
