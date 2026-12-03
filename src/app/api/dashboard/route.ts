import { createAdminClient } from '@/lib/supabase/server';
import {
  canSeeAllInventarioTipos,
  getOperadorRbacContext,
  isSuperAdminContext,
  permissionsToArray,
} from '@/lib/auth/rbac';
import { fechaHoyArgentinaYmd, rangoFechasArgentinaIso, ymdAddDays } from '@/lib/utils';
import {
  TIPOS_CONTROL_INVENTARIO_KPI_SUCURSAL,
} from '@/lib/inventario/tipo-control';
import { obtenerProgresoTrimestreSucursal, trimestrePadronCompleto } from '@/lib/inventario/trimestre-base';
import { contarProductosParaDevolver } from '@/lib/vencimientos/devolver-para-devolver-masivo';
import {
  filtroUsuarioIds,
  idsOperadoresAdminLike,
  debeOcultarInventariosDeAdmin,
} from '@/lib/auth/operadores-admin-like';
import { NextResponse } from 'next/server';
import {
  excluidoDeMetricasDiferencias,
  productosExcluidosDeMetricasDiferencias,
} from '@/lib/inventario/exclusion-metricas-diferencias';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

export async function GET() {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const operador = rbac.operador;

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const admin = await createAdminClient();
  /** Vencimientos: mismo “hoy” calendario AR que /api/vencimientos/por-vencer. */
  const hoyVen = fechaHoyArgentinaYmd();
  // Inicio de mes y ventana de 60 días en calendario Argentina (antes usaba la TZ del servidor).
  const inicioMes = rangoFechasArgentinaIso(`${hoyVen.slice(0, 7)}-01`, hoyVen).desdeIso;
  const inicio60dias = rangoFechasArgentinaIso(ymdAddDays(hoyVen, -60), hoyVen).desdeIso;
  const en30dias = ymdAddDays(hoyVen, 30);
  const en60dias = ymdAddDays(hoyVen, 60);
  const en90dias = ymdAddDays(hoyVen, 90);
  /** Para base_productos: misma lógica que POST /api/inventario (fechainicio/fechafin vs “hoy” local AR). */
  const hoyStrArgentina = hoyVen;
  const esAdmin = canSeeAllInventarioTipos(rbac);
  const idsAdminLike = await idsOperadoresAdminLike(admin);
  const excluirUsuariosAdmin = filtroUsuarioIds(idsAdminLike);
  const ocultarAdminInv = debeOcultarInventariosDeAdmin(rbac);

  let invTotalQuery = admin
    .from('controles_inventario')
    .select('id', { count: 'exact', head: true })
    .eq('sucursal_id', sucursalId)
    // No contamos inventarios de auditoría en los KPIs.
    .neq('tipo', 'auditoria')
    .neq('tipo', 'ocasional_auditoria')
    .neq('tipo', 'auditoria_integral');

  let invMesQuery = admin
    .from('controles_inventario')
    .select('id', { count: 'exact', head: true })
    .eq('sucursal_id', sucursalId)
    .gte('created_at', inicioMes)
    // KPI mensual de sucursal: siempre solo controles de sucursal (aunque quien vea sea admin).
    .neq('origen', 'Auditoria')
    .in('tipo', [...TIPOS_CONTROL_INVENTARIO_KPI_SUCURSAL]);

  // Inventarios hechos por admin/superadmin no cuentan para el KPI del mes.
  if (excluirUsuariosAdmin) {
    invMesQuery = invMesQuery.not('usuario_id', 'in', excluirUsuariosAdmin);
  }

  /**
   * Líneas de detalle marcadas con diferencia (BD), de controles de esta sucursal y ventana de
   * fechas. Se traen los códigos (no solo el conteo) para dejar afuera los productos baratos.
   */
  const soloTiposSucursal = !esAdmin;
  const ocultarInvDeAdmin = ocultarAdminInv && excluirUsuariosAdmin;
  function queryItemsConDiferencia(desde: number, hasta: number) {
    let q = admin
      .from('controles_inventario_detalle')
      .select('producto_id_sistema, controles_inventario!inner(sucursal_id, tipo, fecha_inicio, usuario_id)')
      .eq('con_diferencias', 1)
      // Diferencias marcadas como no imputables a la sucursal (ver migración 044).
      .eq('excluida_metricas', false)
      .eq('controles_inventario.sucursal_id', sucursalId)
      .gte('controles_inventario.fecha_inicio', inicio60dias)
      .neq('controles_inventario.tipo', 'auditoria')
      .neq('controles_inventario.tipo', 'ocasional_auditoria')
      .neq('controles_inventario.tipo', 'auditoria_integral')
      .neq('controles_inventario.tipo', 'laboratorio');
    if (soloTiposSucursal) {
      q = q.in('controles_inventario.tipo', [...TIPOS_CONTROL_INVENTARIO_KPI_SUCURSAL]);
    }
    if (ocultarInvDeAdmin) {
      q = q.not('controles_inventario.usuario_id', 'in', excluirUsuariosAdmin);
    }
    return q.order('id', { ascending: true }).range(desde, hasta);
  }

  async function contarItemsConDiferencia(): Promise<number> {
    const CHUNK = 1000;
    const excluidos = await productosExcluidosDeMetricasDiferencias();
    let total = 0;
    for (let from = 0; ; from += CHUNK) {
      const { data, error } = await queryItemsConDiferencia(from, from + CHUNK - 1);
      if (error) {
        console.error('dashboard items_con_diferencia:', error.message);
        break;
      }
      const rows = (data ?? []) as Array<{ producto_id_sistema?: string | null }>;
      for (const r of rows) {
        if (!excluidoDeMetricasDiferencias(excluidos, r.producto_id_sistema)) total += 1;
      }
      if (rows.length < CHUNK) break;
    }
    return total;
  }

  const COLUMNAS_ULTIMOS_INV =
    'id, fecha_inicio, estado, descripcion, origen, tipo, categoria_macro, sucursales(nombrefantasia), operadores(nombrecompleto)';

  function queryUltimosInv(columnas: string) {
    let q = admin
      .from('controles_inventario')
      .select(columnas)
      .eq('sucursal_id', sucursalId!)
      .order('created_at', { ascending: false })
      .limit(5);
    if (!esAdmin) q = q.in('tipo', [...TIPOS_CONTROL_INVENTARIO_KPI_SUCURSAL]);
    // Operadores de sucursal: ocultar inventarios creados por admin/superadmin.
    if (ocultarAdminInv && excluirUsuariosAdmin) q = q.not('usuario_id', 'in', excluirUsuariosAdmin);
    return q;
  }

  /** Con el motivo del ocasional; sin la migración 050 (no existe la columna) se pide sin él. */
  async function cargarUltimosInv() {
    const conMotivo = await queryUltimosInv(`${COLUMNAS_ULTIMOS_INV}, motivo`);
    if (!conMotivo.error || !/motivo/i.test(conMotivo.error.message)) return conMotivo;
    return queryUltimosInv(COLUMNAS_ULTIMOS_INV);
  }

  if (!esAdmin) {
    invTotalQuery = invTotalQuery.in('tipo', [...TIPOS_CONTROL_INVENTARIO_KPI_SUCURSAL]);
  }

  // Operadores de sucursal: ocultar inventarios creados por admin/superadmin.
  if (ocultarAdminInv && excluirUsuariosAdmin) {
    invTotalQuery = invTotalQuery.not('usuario_id', 'in', excluirUsuariosAdmin);
  }

  const sucursalActualNum = parseInt(sucursalId, 10);

  /**
   * Una sola lectura de 90 días (las ventanas 30/60 son subconjuntos) y sumas en memoria.
   * Paginada: PostgREST corta en 1000 filas por defecto y truncaba silenciosamente el KPI.
   */
  async function cargarPorVencer90(): Promise<{ v30: number; v60: number; v90: number }> {
    const CHUNK = 1000;
    let v30 = 0;
    let v60 = 0;
    let v90 = 0;
    for (let from = 0; ; from += CHUNK) {
      const { data, error } = await admin
        .from('controles_vencimientos_detalle')
        .select('cantidad, fecha_vencimiento, controles_vencimientos!inner(sucursal_id)')
        .eq('controles_vencimientos.sucursal_id', sucursalId)
        .gte('fecha_vencimiento', hoyVen)
        .lte('fecha_vencimiento', en90dias)
        .eq('devuelto', 0)
        .eq('eliminado', 0)
        .order('id', { ascending: true })
        .range(from, from + CHUNK - 1);
      if (error) {
        // Como antes: un fallo en este KPI no tumba el dashboard completo.
        console.error('dashboard por_vencer:', error.message);
        break;
      }
      const rows = (data ?? []) as Array<{ cantidad?: number | null; fecha_vencimiento?: string | null }>;
      for (const r of rows) {
        const cant = Number(r.cantidad ?? 0);
        if (!Number.isFinite(cant)) continue;
        const f = String(r.fecha_vencimiento ?? '').slice(0, 10);
        v90 += cant;
        if (f <= en60dias) v60 += cant;
        if (f <= en30dias) v30 += cant;
      }
      if (rows.length < CHUNK) break;
    }
    const norm = (n: number) => Math.max(0, Math.round(n));
    return { v30: norm(v30), v60: norm(v60), v90: norm(v90) };
  }

  const idsSucursales = [sucursalActualNum];

  /** Progreso del trimestre + nombre de sucursal: corre en paralelo con los KPIs (antes iba después). */
  async function cargarProgresoTrimestre() {
    const [{ data: sucursalesRows }, progresos] = await Promise.all([
      admin.from('sucursales').select('sucursal, nombrefantasia').in('sucursal', idsSucursales),
      Promise.all(
        idsSucursales.map((idSuc) => obtenerProgresoTrimestreSucursal(admin, idSuc, hoyStrArgentina))
      ),
    ]);
    const sucursalNombreMap = new Map<number, string>();
    for (const s of (sucursalesRows ?? []) as Array<{ sucursal: number; nombrefantasia: string | null }>) {
      sucursalNombreMap.set(Number(s.sucursal), String(s.nombrefantasia ?? s.sucursal));
    }
    return idsSucursales
      .map((idSuc, i) => {
        const progreso = progresos[i];
        const { total, inventariados, pendientes, porcentaje } = progreso;
        return {
          sucursal_id: idSuc,
          sucursal_nombre: sucursalNombreMap.get(idSuc) ?? String(idSuc),
          inventariados,
          pendientes,
          total,
          porcentaje,
          trimestre_padron_completo: trimestrePadronCompleto(progreso),
          por_macro: progreso.por_macro ?? [],
        };
      })
      .sort((a, b) => a.sucursal_nombre.localeCompare(b.sucursal_nombre));
  }

  const [
    invTotal,
    invMes,
    invItemsConDiferencia,
    vencTotal,
    porVencer,
    ultimosInv,
    ultimosVenc,
    productosParaDevolver,
    inventarioBasePorSucursalResuelto,
  ] = await Promise.all([
      invTotalQuery,
      invMesQuery,
      contarItemsConDiferencia(),
      admin.from('controles_vencimientos').select('id', { count: 'exact', head: true }).eq('sucursal_id', sucursalId),
      cargarPorVencer90(),
      cargarUltimosInv(),
      admin.from('controles_vencimientos')
        .select(
          'id, fecha_inicio, estado, observaciones, categoria_macro, sucursales(nombrefantasia), operadores(nombrecompleto)'
        )
        .eq('sucursal_id', sucursalId)
        .order('created_at', { ascending: false })
        .limit(5),
      contarProductosParaDevolver(admin, sucursalActualNum, hoyVen),
      cargarProgresoTrimestre(),
    ]);

  return NextResponse.json({
    data: {
      rol: operador.rol ?? 'operador_sucursal',
      es_superadmin: isSuperAdminContext(rbac),
      permissions: permissionsToArray(rbac),
      inventarios_total: invTotal.count ?? 0,
      inventarios_mes: invMes.count ?? 0,
      items_con_diferencia: invItemsConDiferencia,
      controles_vencimientos_total: vencTotal.count ?? 0,
      productos_para_devolver: productosParaDevolver,
      productos_por_vencer_30: porVencer.v30,
      productos_por_vencer_60: porVencer.v60,
      productos_por_vencer_90: porVencer.v90,
      ultimos_inventarios: ultimosInv.data ?? [],
      ultimos_vencimientos: ultimosVenc.data ?? [],
      inventario_base_por_sucursal: inventarioBasePorSucursalResuelto,
    },
  });
}
