import type { SupabaseClient } from '@supabase/supabase-js';
import { esDiferenciaDeControlAuditoria } from '@/lib/inventario/diferencias-resumen-carga';
import {
  calcularDiferenciaCajasUnidades,
  cargarDiferenciasSucursalPorProducto,
  diferenciaSucursalParaProducto,
  esAjusteSucursalInversoAuditoria,
} from '@/lib/inventario/diferencia-sucursal-auditoria';
import { rangoFechasArgentinaIso } from '@/lib/utils';
import {
  excluidoDeMetricasDiferencias,
  productosExcluidosDeMetricasDiferencias,
} from '@/lib/inventario/exclusion-metricas-diferencias';

const CHUNK = 1000;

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


/** Ids por consulta `.in('control_id', …)`: cada uuid ocupa ~40 caracteres en la URL. */
const LOTE_CONTROLES = 150;

const FILTRO_AUDITORIA =
  'origen.eq.Auditoria,tipo.in.(auditoria,ocasional_auditoria,auditoria_integral,auditoria_sorpresa)';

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
  admin: SupabaseClient,
  fechaInicio: string,
  fechaFin: string,
  sucId?: number
): Promise<number> {
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(fechaInicio, fechaFin);

  // 1) Controles de auditoría cerrados en el período.
  let qControles = admin
    .from('controles_inventario')
    .select('id, sucursal_id, origen, tipo')
    .eq('estado', 'cerrado')
    .gte('fecha_fin', desdeIso)
    .lte('fecha_fin', hastaIso)
    .or(FILTRO_AUDITORIA);
  if (sucId != null) qControles = qControles.eq('sucursal_id', sucId);
  const { data: controlesData, error: controlesError } = await qControles;
  if (controlesError) {
    console.error('contarLineasMalContadasAuditoriaPeriodo (controles):', controlesError.message);
    return 0;
  }

  const sucursalPorControl = new Map<string, number>();
  for (const c of (controlesData ?? []) as Array<{
    id: string;
    sucursal_id: number | null;
    origen?: string | null;
    tipo?: string | null;
  }>) {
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

  for (let i = 0; i < idsControles.length; i += LOTE_CONTROLES) {
    const lote = idsControles.slice(i, i + LOTE_CONTROLES);
    for (let offset = 0; ; offset += CHUNK) {
      const { data, error } = await admin
        .from('controles_inventario_detalle')
        .select(
          'control_id, producto_id_sistema, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades'
        )
        .in('control_id', lote)
        .eq('con_diferencias', 1)
        // Diferencias marcadas como no imputables a la sucursal (ver migración 044).
        .eq('excluida_metricas', false)
        .order('id', { ascending: true })
        .range(offset, offset + CHUNK - 1);
      if (error) {
        console.error('contarLineasMalContadasAuditoriaPeriodo (detalle):', error.message);
        break;
      }
      const batch = (data ?? []) as Array<FilaDetalleAuditoria & { control_id: string }>;
      for (const row of batch) {
        const suc = sucursalPorControl.get(String(row.control_id));
        if (suc == null) continue;
        const pid = String(row.producto_id_sistema ?? '').trim();
        if (!pid || excluidoDeMetricasDiferencias(excluidos, pid)) continue;
        const lista = porSucursal.get(suc) ?? [];
        lista.push(row);
        porSucursal.set(suc, lista);
      }
      if (batch.length < CHUNK) break;
    }
  }

  // 3) Comparar contra el ajuste que hizo la sucursal de cada producto.
  let total = 0;
  for (const [sucursalId, filas] of porSucursal) {
    const productoIds = filas
      .map((f) => String(f.producto_id_sistema ?? '').trim())
      .filter(Boolean);
    const difSucursalMap = await cargarDiferenciasSucursalPorProducto(admin, sucursalId, productoIds);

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
