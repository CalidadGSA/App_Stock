/**
 * Recorrido de las líneas con diferencia de un mes.
 *
 * Se hace en dos pasos —primero las cabeceras del mes y después el detalle por `control_id`—
 * para no recorrer toda la tabla de detalle con un `join` inverso.
 */

import type { QueryResultRow } from 'pg';
import { embed, query } from '@/lib/db/app-db';
import { rangoMesCalendarioYm } from '@/lib/inventario/informe-mensual-metricas';
import { esSucursalVisibleEnLogin } from '@/lib/sucursales/login-sucursales';
import { rangoFechasArgentinaIso } from '@/lib/utils';

/** Filas por llamada a `onBatch` (los costos se buscan en Onze por lote). */
const DETALLE_CHUNK = 1000;

export type ControlMes = {
  id: string;
  sucursal_id: number;
  tipo: string | null;
  origen: string | null;
  fecha_fin: string | null;
  sucursal_nombre: string | null;
  /** Valorización guardada al cerrar (null si el control no está valorizado). */
  valorizado_at: string | null;
  dif_negativa_costo: number;
  dif_positiva_costo: number;
};

/** Controles cerrados cuya fecha de cierre cae en el mes (opcionalmente de una sucursal). */
export async function cargarControlesCerradosDelMes(
  year: number,
  month1_12: number,
  opts?: { sucursalId?: number | null; soloVisiblesEnLogin?: boolean }
): Promise<ControlMes[]> {
  const { fecha_inicio, fecha_fin } = rangoMesCalendarioYm(year, month1_12);
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(fecha_inicio, fecha_fin);

  const params: unknown[] = [desdeIso, hastaIso];
  let filtroSucursal = '';
  if (opts?.sucursalId != null && Number.isFinite(opts.sucursalId)) {
    params.push(opts.sucursalId);
    filtroSucursal = `and c.sucursal_id = $${params.length}`;
  }

  type Fila = {
    id: string;
    sucursal_id: number;
    tipo: string | null;
    origen: string | null;
    fecha_fin: string | null;
    valorizado_at?: string | null;
    dif_negativa_costo?: number | string | null;
    dif_positiva_costo?: number | string | null;
    sucursales?: { nombrefantasia?: string | null } | null;
  };

  let data: Fila[];
  try {
    data = await query<Fila>(
      `select c.id, c.sucursal_id, c.tipo, c.origen, c.fecha_fin, c.valorizado_at,
              c.dif_negativa_costo, c.dif_positiva_costo,
              ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')}
         from controles_inventario c
        where c.estado = 'cerrado'
          and c.fecha_fin >= $1
          and c.fecha_fin <= $2
          ${filtroSucursal}
        order by c.id`,
      params
    );
  } catch (e) {
    console.error('cargarControlesCerradosDelMes:', e instanceof Error ? e.message : String(e));
    return [];
  }

  const out: ControlMes[] = [];
  for (const r of data) {
    const sid = Number(r.sucursal_id);
    if (opts?.soloVisiblesEnLogin !== false && !esSucursalVisibleEnLogin(sid)) continue;
    out.push({
      id: String(r.id),
      sucursal_id: sid,
      tipo: r.tipo ?? null,
      origen: r.origen ?? null,
      fecha_fin: r.fecha_fin ?? null,
      sucursal_nombre: r.sucursales?.nombrefantasia ?? null,
      valorizado_at: r.valorizado_at ?? null,
      dif_negativa_costo: Number(r.dif_negativa_costo ?? 0) || 0,
      dif_positiva_costo: Number(r.dif_positiva_costo ?? 0) || 0,
    });
  }
  return out;
}

/**
 * Llama a `onBatch` con cada lote de líneas `con_diferencias = 1` de los controles indicados.
 * `columnas` es la lista de columnas de `controles_inventario_detalle` (sin el join: el control ya se conoce).
 */
export async function recorrerDetallesConDiferencia<T extends QueryResultRow>(
  controlIds: string[],
  columnas: string,
  onBatch: (filas: T[]) => Promise<void> | void,
  etiquetaLog = 'recorrerDetallesConDiferencia'
): Promise<void> {
  if (controlIds.length === 0) return;
  let filas: T[];
  try {
    filas = await query<T>(
      `select ${columnas}
         from controles_inventario_detalle
        where control_id = any($1::uuid[])
          and con_diferencias = 1
          -- Diferencias marcadas como no imputables a la sucursal (ver migración 044).
          and excluida_metricas = false
        order by id`,
      [controlIds]
    );
  } catch (e) {
    console.error(`${etiquetaLog}:`, e instanceof Error ? e.message : String(e));
    return;
  }
  for (let i = 0; i < filas.length; i += DETALLE_CHUNK) {
    await onBatch(filas.slice(i, i + DETALLE_CHUNK));
  }
}
