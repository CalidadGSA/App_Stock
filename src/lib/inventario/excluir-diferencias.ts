/**
 * Excluir (o volver a incluir) diferencias puntuales de los KPIs y métricas: para las que no son
 * responsabilidad de la sucursal (un error de carga en una auditoría, un problema del sistema).
 *
 * La línea queda marcada (`excluida_metricas`, con motivo, quién y cuándo) y deja de contar en
 * los KPIs, el tablero, los informes, el dashboard e incidencias (ver migración 044). Las
 * pantallas operativas la siguen mostrando, marcada.
 *
 * Los KPIs usan la valorización que se guarda en cada control al cerrarlo, así que también se
 * ajusta: se resta (o se vuelve a sumar) el valor de la diferencia, con el costo actual. Así no se
 * revaloriza el control entero, que cambiaría el costo del resto de las líneas.
 */

import { execute, query, withTransaction, type Db } from '@/lib/db/app-db';
import { getCostosMedicamentosOnze, getUnidadesPorCajaOnze } from '@/lib/legacy-db/onze-medicamentos';
import { cajasEquivalentes } from '@/lib/inventario/diferencia-valorizada';
import {
  excluidoDeMetricasDiferencias,
  productosExcluidosDeMetricasDiferencias,
} from '@/lib/inventario/exclusion-metricas-diferencias';

type Linea = {
  id: string;
  control_id: string;
  producto_id_sistema: string | null;
  stock_sist_cajas: number | null;
  stock_sist_unidades: number | null;
  stock_real_cajas: number | null;
  stock_real_unidades: number | null;
  con_diferencias: number | null;
  excluida_metricas: boolean | null;
};

function n(v: unknown): number {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export async function marcarExclusionDiferencias(opts: {
  ids: string[];
  excluir: boolean;
  motivo: string | null;
  operadorId: number;
}): Promise<{ cambiadas: number; sinCambio: number }> {
  const ids = [...new Set(opts.ids.map(String).filter(Boolean))];
  if (ids.length === 0) return { cambiadas: 0, sinCambio: 0 };

  const lineas = await query<Linea>(
    `select id, control_id, producto_id_sistema,
            stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades,
            con_diferencias, excluida_metricas
       from controles_inventario_detalle
      where id = any($1::uuid[])`,
    [ids]
  );

  // Solo las que cambian de estado (evita restar dos veces si se excluye algo ya excluido).
  const aCambiar = lineas.filter((l) => Boolean(l.excluida_metricas) !== opts.excluir);
  if (aCambiar.length === 0) return { cambiadas: 0, sinCambio: lineas.length };

  const idsCambiar = aCambiar.map((l) => l.id);
  const ahora = new Date().toISOString();

  await withTransaction(async (db) => {
    if (opts.excluir) {
      await execute(
        `update controles_inventario_detalle
            set excluida_metricas = true,
                excluida_motivo = $2,
                excluida_por = $3,
                excluida_at = $4::timestamptz
          where id = any($1::uuid[])
            and excluida_metricas = false`,
        [idsCambiar, opts.motivo, opts.operadorId, ahora],
        db
      );
    } else {
      await execute(
        `update controles_inventario_detalle
            set excluida_metricas = false,
                excluida_motivo = null,
                excluida_por = null,
                excluida_at = null
          where id = any($1::uuid[])
            and excluida_metricas = true`,
        [idsCambiar],
        db
      );
    }

    await ajustarValorizacion(aCambiar, opts.excluir, db);
  });

  return { cambiadas: aCambiar.length, sinCambio: lineas.length - aCambiar.length };
}

/** Resta (al excluir) o suma (al volver a incluir) el valor de las diferencias en sus controles. */
async function ajustarValorizacion(lineas: Linea[], excluir: boolean, db: Db): Promise<void> {
  const conDif = lineas.filter((l) => n(l.con_diferencias) === 1);
  if (conDif.length === 0) return;
  const pids = [...new Set(conDif.map((l) => String(l.producto_id_sistema ?? '').trim()).filter(Boolean))];
  const [{ costos }, upc, baratos] = await Promise.all([
    getCostosMedicamentosOnze(pids),
    getUnidadesPorCajaOnze(pids),
    productosExcluidosDeMetricasDiferencias(),
  ]);

  const porControl = new Map<string, { neg: number; pos: number }>();
  for (const l of conDif) {
    const pid = String(l.producto_id_sistema ?? '').trim();
    // Los productos baratos nunca sumaron a la valorización: no hay nada que ajustar.
    if (!pid || excluidoDeMetricasDiferencias(baratos, pid)) continue;
    const costo = costos.get(pid) ?? 0;
    if (!costo) continue;
    const valor =
      cajasEquivalentes(
        n(l.stock_real_cajas) - n(l.stock_sist_cajas),
        n(l.stock_real_unidades) - n(l.stock_sist_unidades),
        upc.get(pid)
      ) * costo;
    const d = porControl.get(l.control_id) ?? { neg: 0, pos: 0 };
    if (valor < 0) d.neg += -valor;
    else d.pos += valor;
    porControl.set(l.control_id, d);
  }
  if (porControl.size === 0) return;

  const controles = await query<{
    id: string;
    dif_negativa_costo: number | null;
    dif_positiva_costo: number | null;
    valorizado_at: string | null;
  }>(
    `select id, dif_negativa_costo, dif_positiva_costo, valorizado_at
       from controles_inventario
      where id = any($1::uuid[])`,
    [[...porControl.keys()]],
    db
  );

  const signo = excluir ? -1 : 1;
  for (const c of controles) {
    // Sin valorizar (abierto o viejo): se va a calcular entero al cerrarlo, ya sin la línea.
    if (!c.valorizado_at) continue;
    const d = porControl.get(c.id)!;
    await execute(
      `update controles_inventario
          set dif_negativa_costo = $2,
              dif_positiva_costo = $3
        where id = $1::uuid`,
      [
        c.id,
        r2(Math.max(0, n(c.dif_negativa_costo) + signo * d.neg)),
        r2(Math.max(0, n(c.dif_positiva_costo) + signo * d.pos)),
      ],
      db
    );
  }
}
