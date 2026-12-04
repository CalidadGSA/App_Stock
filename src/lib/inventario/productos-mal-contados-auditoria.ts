import { query } from '@/lib/db/app-db';
import { esDiferenciaDeControlAuditoria } from '@/lib/inventario/diferencias-resumen-carga';
import {
  calcularDiferenciaCajasUnidades,
  diferenciaSucursalParaProducto,
  esAjusteSucursalInversoAuditoria,
} from '@/lib/inventario/diferencia-sucursal-auditoria';
import { cargarDiferenciasSucursalPorProducto } from '@/lib/inventario/diferencia-sucursal-auditoria-server';
import { rangoFechasArgentinaIso } from '@/lib/utils';
import {
  excluidoDeMetricasDiferencias,
  productosExcluidosDeMetricasDiferencias,
} from '@/lib/inventario/exclusion-metricas-diferencias';

type FilaDetalleAuditoria = {
  producto_id_sistema?: string | null;
  stock_sist_cajas?: number | null;
  stock_sist_unidades?: number | null;
  stock_real_cajas?: number | null;
  stock_real_unidades?: number | null;
  controles_inventario?: {
    sucursal_id?: number | null;
    origen?: string | null;
    tipo?: string | null;
  } | Array<{
    sucursal_id?: number | null;
    origen?: string | null;
    tipo?: string | null;
  }>;
};


const TIPOS_AUDITORIA = ['auditoria', 'ocasional_auditoria', 'auditoria_integral', 'auditoria_sorpresa'];

/**
 * Líneas con diferencia en controles de auditoría cerrados en el período cuyo ajuste
 * sucursal (auditado = 1) tiene el mismo valor en cajas y unidades pero signo opuesto.
 *
 * Primero se buscan los controles de auditoría del período (pocos, consulta indexada por
 * estado + fecha_fin) y después solo sus líneas por `control_id`. Antes se recorría el detalle
 * entero ordenado por id filtrando por el control: con 400 mil líneas daba statement timeout,
 * y se repetía para cada sucursal del informe.
 */
export async function contarLineasMalContadasAuditoriaPeriodo(
  fechaInicio: string,
  fechaFin: string,
  sucId?: number
): Promise<number> {
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(fechaInicio, fechaFin);

  // 1) Controles de auditoría cerrados en el período.
  let controlesData: Array<{ id: string; sucursal_id: number | null; origen: string | null; tipo: string | null }>;
  try {
    controlesData = await query(
      `select id, sucursal_id, origen, tipo
         from controles_inventario
        where estado = 'cerrado' and fecha_fin >= $1 and fecha_fin <= $2
          and (origen = 'Auditoria' or tipo = any($3::text[]))
          ${sucId != null ? 'and sucursal_id = $4' : ''}`,
      sucId != null ? [desdeIso, hastaIso, TIPOS_AUDITORIA, sucId] : [desdeIso, hastaIso, TIPOS_AUDITORIA]
    );
  } catch (e) {
    console.error('contarLineasMalContadasAuditoriaPeriodo (controles):', e instanceof Error ? e.message : e);
    return 0;
  }

  const sucursalPorControl = new Map<string, number>();
  for (const c of controlesData) {
    // Misma regla que el resto de los informes (por si el filtro de la base difiere).
    if (!esDiferenciaDeControlAuditoria(c)) continue;
    const suc = Number(c.sucursal_id);
    if (Number.isFinite(suc)) sucursalPorControl.set(String(c.id), suc);
  }
  if (sucursalPorControl.size === 0) return 0;

  // 2) Líneas con diferencia de esos controles, agrupadas por sucursal.
  const excluidos = await productosExcluidosDeMetricasDiferencias();
  const porSucursal = new Map<number, FilaDetalleAuditoria[]>();
  const idsControles = [...sucursalPorControl.keys()];

  let detalle: Array<FilaDetalleAuditoria & { control_id: string }>;
  try {
    detalle = await query(
      `select control_id, producto_id_sistema, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades
         from controles_inventario_detalle
        where control_id = any($1::uuid[]) and con_diferencias = 1
          -- Diferencias marcadas como no imputables a la sucursal (ver migración 044).
          and excluida_metricas = false
        order by id`,
      [idsControles]
    );
  } catch (e) {
    console.error('contarLineasMalContadasAuditoriaPeriodo (detalle):', e instanceof Error ? e.message : e);
    detalle = [];
  }
  for (const row of detalle) {
    const suc = sucursalPorControl.get(String(row.control_id));
    if (suc == null) continue;
    const pid = String(row.producto_id_sistema ?? '').trim();
    if (!pid || excluidoDeMetricasDiferencias(excluidos, pid)) continue;
    const lista = porSucursal.get(suc) ?? [];
    lista.push(row);
    porSucursal.set(suc, lista);
  }

  // 3) Comparar contra el ajuste que hizo la sucursal de cada producto.
  let total = 0;
  for (const [sucursalId, filas] of porSucursal) {
    const productoIds = filas
      .map((f) => String(f.producto_id_sistema ?? '').trim())
      .filter(Boolean);
    const difSucursalMap = await cargarDiferenciasSucursalPorProducto(sucursalId, productoIds);

    for (const row of filas) {
      const pid = String(row.producto_id_sistema ?? '').trim();
      const difAud = calcularDiferenciaCajasUnidades(
        row.stock_sist_cajas,
        row.stock_sist_unidades,
        row.stock_real_cajas,
        row.stock_real_unidades
      );
      if (!difAud) continue;

      const difSuc = diferenciaSucursalParaProducto(difSucursalMap, pid);
      if (
        esAjusteSucursalInversoAuditoria(
          difAud.cajas,
          difAud.unidades,
          difSuc?.cajas,
          difSuc?.unidades
        )
      ) {
        total += 1;
      }
    }
  }

  return total;
}
