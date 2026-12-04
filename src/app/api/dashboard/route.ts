import { embed, query, queryOne } from '@/lib/db/app-db';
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
  const idsAdminLike = await idsOperadoresAdminLike();
  const ocultarAdminInv = debeOcultarInventariosDeAdmin(rbac);
  const sucursalActualNum = parseInt(sucursalId, 10);
  const tiposKpi = [...TIPOS_CONTROL_INVENTARIO_KPI_SUCURSAL];
  const TIPOS_AUDITORIA = ['auditoria', 'ocasional_auditoria', 'auditoria_integral'];

  /** Filtros comunes sobre controles_inventario (alias c); `params` arranca con la sucursal en $1. */
  function filtrosInventario(opts: { soloTiposKpi: boolean; ocultarAdmin: boolean }) {
    const params: unknown[] = [sucursalActualNum];
    const where = ['c.sucursal_id = $1'];
    if (opts.soloTiposKpi) {
      params.push(tiposKpi);
      where.push(`c.tipo = any($${params.length}::text[])`);
    }
    if (opts.ocultarAdmin && idsAdminLike.length > 0) {
      params.push(idsAdminLike);
      where.push(`c.usuario_id <> all($${params.length}::int[])`);
    }
    return { params, where };
  }

  async function contarInventariosTotal(): Promise<number> {
    const { params, where } = filtrosInventario({ soloTiposKpi: !esAdmin, ocultarAdmin: ocultarAdminInv });
    params.push(TIPOS_AUDITORIA);
    // No contamos inventarios de auditoría en los KPIs.
    where.push(`c.tipo <> all($${params.length}::text[])`);
    const r = await queryOne<{ n: number }>(
      `select count(*) as n from controles_inventario c where ${where.join(' and ')}`,
      params
    );
    return Number(r?.n ?? 0);
  }

  async function contarInventariosMes(): Promise<number> {
    // KPI mensual de sucursal: siempre solo controles de sucursal (aunque quien vea sea admin), y
    // los inventarios hechos por admin/superadmin no cuentan.
    const { params, where } = filtrosInventario({ soloTiposKpi: true, ocultarAdmin: true });
    params.push(inicioMes);
    where.push(`c.created_at >= $${params.length}`, `c.origen <> 'Auditoria'`);
    const r = await queryOne<{ n: number }>(
      `select count(*) as n from controles_inventario c where ${where.join(' and ')}`,
      params
    );
    return Number(r?.n ?? 0);
  }

  /**
   * Líneas de detalle marcadas con diferencia, de controles de esta sucursal y ventana de fechas.
   * Se agrupan por código para dejar afuera los productos baratos.
   */
  async function contarItemsConDiferencia(): Promise<number> {
    const excluidos = await productosExcluidosDeMetricasDiferencias();
    const { params, where } = filtrosInventario({ soloTiposKpi: !esAdmin, ocultarAdmin: ocultarAdminInv });
    params.push(inicio60dias);
    where.push(`c.fecha_inicio >= $${params.length}`);
    params.push([...TIPOS_AUDITORIA, 'laboratorio']);
    where.push(`c.tipo <> all($${params.length}::text[])`);
    try {
      const rows = await query<{ producto_id_sistema: string | null; n: number }>(
        `select d.producto_id_sistema, count(*) as n
           from controles_inventario_detalle d
           join controles_inventario c on c.id = d.control_id
          where d.con_diferencias = 1
            -- Diferencias marcadas como no imputables a la sucursal (ver migración 044).
            and d.excluida_metricas = false
            and ${where.join(' and ')}
          group by d.producto_id_sistema`,
        params
      );
      let total = 0;
      for (const r of rows) {
        if (!excluidoDeMetricasDiferencias(excluidos, r.producto_id_sistema)) total += Number(r.n);
      }
      return total;
    } catch (e) {
      console.error('dashboard items_con_diferencia:', e instanceof Error ? e.message : e);
      return 0;
    }
  }

  async function cargarUltimosInv() {
    const { params, where } = filtrosInventario({ soloTiposKpi: !esAdmin, ocultarAdmin: ocultarAdminInv });
    return query(
      `select c.id, c.fecha_inicio, c.estado, c.descripcion, c.origen, c.tipo, c.categoria_macro,
              ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')},
              ${embed('operadores', ['nombrecompleto'], 'idoperador', 'c.usuario_id')},
              c.motivo
         from controles_inventario c
        where ${where.join(' and ')}
        order by c.created_at desc
        limit 5`,
      params
    );
  }

  /** Una sola lectura de 90 días (las ventanas 30/60 son subconjuntos), sumada en la base. */
  async function cargarPorVencer90(): Promise<{ v30: number; v60: number; v90: number }> {
    try {
      const r = await queryOne<{ v30: number; v60: number; v90: number }>(
        `select coalesce(sum(d.cantidad) filter (where d.fecha_vencimiento <= $3), 0) as v30,
                coalesce(sum(d.cantidad) filter (where d.fecha_vencimiento <= $4), 0) as v60,
                coalesce(sum(d.cantidad), 0) as v90
           from controles_vencimientos_detalle d
           join controles_vencimientos c on c.id = d.control_id
          where c.sucursal_id = $1 and d.fecha_vencimiento >= $2 and d.fecha_vencimiento <= $5
            and d.devuelto = 0 and d.eliminado = 0`,
        [sucursalActualNum, hoyVen, en30dias, en60dias, en90dias]
      );
      const norm = (n: unknown) => Math.max(0, Math.round(Number(n ?? 0)));
      return { v30: norm(r?.v30), v60: norm(r?.v60), v90: norm(r?.v90) };
    } catch (e) {
      // Como antes: un fallo en este KPI no tumba el dashboard completo.
      console.error('dashboard por_vencer:', e instanceof Error ? e.message : e);
      return { v30: 0, v60: 0, v90: 0 };
    }
  }

  const idsSucursales = [sucursalActualNum];

  /** Progreso del trimestre + nombre de sucursal: corre en paralelo con los KPIs. */
  async function cargarProgresoTrimestre() {
    const [sucursalesRows, progresos] = await Promise.all([
      query<{ sucursal: number; nombrefantasia: string | null }>(
        'select sucursal, nombrefantasia from sucursales where sucursal = any($1::int[])',
        [idsSucursales]
      ),
      Promise.all(idsSucursales.map((idSuc) => obtenerProgresoTrimestreSucursal(idSuc, hoyStrArgentina))),
    ]);
    const sucursalNombreMap = new Map<number, string>();
    for (const s of sucursalesRows) {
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
    contarInventariosTotal(),
    contarInventariosMes(),
    contarItemsConDiferencia(),
    queryOne<{ n: number }>('select count(*) as n from controles_vencimientos where sucursal_id = $1', [
      sucursalActualNum,
    ]).then((r) => Number(r?.n ?? 0)),
    cargarPorVencer90(),
    cargarUltimosInv(),
    query(
      `select c.id, c.fecha_inicio, c.estado, c.observaciones, c.categoria_macro,
              ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')},
              ${embed('operadores', ['nombrecompleto'], 'idoperador', 'c.usuario_id')}
         from controles_vencimientos c
        where c.sucursal_id = $1
        order by c.created_at desc
        limit 5`,
      [sucursalActualNum]
    ),
    contarProductosParaDevolver(sucursalActualNum, hoyVen),
    cargarProgresoTrimestre(),
  ]);

  return NextResponse.json({
    data: {
      rol: operador.rol ?? 'operador_sucursal',
      es_superadmin: isSuperAdminContext(rbac),
      permissions: permissionsToArray(rbac),
      inventarios_total: invTotal,
      inventarios_mes: invMes,
      items_con_diferencia: invItemsConDiferencia,
      controles_vencimientos_total: vencTotal,
      productos_para_devolver: productosParaDevolver,
      productos_por_vencer_30: porVencer.v30,
      productos_por_vencer_60: porVencer.v60,
      productos_por_vencer_90: porVencer.v90,
      ultimos_inventarios: ultimosInv,
      ultimos_vencimientos: ultimosVenc,
      inventario_base_por_sucursal: inventarioBasePorSucursalResuelto,
    },
  });
}
