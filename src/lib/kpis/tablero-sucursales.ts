/**
 * Tablero mensual de todas las sucursales en una sola pantalla.
 *
 * Reúne, por sucursal y para un mes:
 *  - avance de inventario real vs esperado (días hábiles transcurridos del trimestre);
 *  - faltantes a costo y su peso sobre el **stock efectivamente controlado**, que es el
 *    denominador correcto: comparar contra el stock total subestima el desvío cuando se
 *    controló poco. Se muestra también sobre el stock total, para comparar con el histórico;
 *  - bajas de pérdida efectiva a PVP sobre la facturación neta;
 *  - vales generados.
 *
 * Mes en curso: avance y stock salen del estado actual (igual que KPIs).
 * Mes pasado: se leen las fotos de `kpi_avance_inventario_mensual` y
 * `kpi_stock_valorizado_mensual`; si falta alguna, se usa el dato de hoy marcado como
 * aproximado (salvo el último mes de un trimestre ya cerrado, donde el avance ya no se mueve).
 *
 * Todo sale de consultas por lote: una llamada por fuente, no una por sucursal.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { rangoFechasArgentinaIso, ymdAddDays } from '@/lib/utils';
import { rangoMesCalendarioYm } from '@/lib/inventario/informe-mensual-metricas';
import { contarDiasHabiles } from '@/lib/fechas/feriados-argentina';
import {
  leerSnapshotsAvanceMensual,
  trimestreDelMes,
} from '@/lib/kpis/avance-inventario';
import { leerSnapshotsStockValorizadoMensual } from '@/lib/kpis/kpis-mensuales';
import {
  cargarProgresoBasePorSucursal,
  totalesProgresoMacro,
} from '@/lib/inventario/agregados-informes';
import { leerVueltasPsicos } from '@/lib/inventario/generar-base/cantidad-inventario';
import { obtenerProgresoPorMacroDrogueria } from '@/lib/inventario/base-productos-drogueria';
import { VUELTAS_PSICOS_DEFAULT } from '@/lib/inventario/vueltas-psicos-sucursal';
import {
  sumarValorizacionPorSucursal,
  valorizacionVacia,
  type ValorizacionSucursalMes,
} from '@/lib/inventario/valorizar-control';
import {
  queryBajasPorSucursalYMotivo,
  queryFacturacionPorSucursal,
  queryStockValorizado,
  queryValesPorSucursal,
  VALES_VACIO,
  type StockValorizado,
} from '@/lib/legacy-db/mysql-kpis-mensuales';
import { claseMotivoBaja } from '@/lib/legacy-db/motivos-baja';
import { queryBajasQuantio, totalesPorClaseQuantio } from '@/lib/legacy-db/quantio-bajas-stock';
import type { ProgresoTrimestreMacro } from '@/lib/inventario/trimestre-base';

export interface FilaTableroSucursal {
  sucursal_id: number;
  sucursal_nombre: string;
  es_drogueria: boolean;

  /** Avance del trimestre que contiene el mes. */
  avance_pct: number;
  esperado_pct: number;
  desvio_pp: number;
  avance_total: number;
  avance_inventariados: number;
  por_macro: ProgresoTrimestreMacro[];

  /** Faltantes a costo del mes (controles cerrados en el mes). */
  faltantes: number;
  sobrantes: number;
  /** Stock teórico a costo de lo efectivamente controlado. */
  stock_controlado: number;
  /** faltantes / stock controlado (%). El indicador principal. */
  faltantes_sobre_controlado_pct: number | null;
  /** faltantes / stock total valorizado (%). El de antes, para comparar. */
  faltantes_sobre_stock_pct: number | null;
  stock_total: number;
  controles: number;
  controles_sin_valorizar: number;

  /** Bajas de pérdida efectiva a PVP (vencidos, roturas, uso interno…). */
  bajas_perdida: number;
  /** Devoluciones al proveedor o a depósito, a PVP. */
  bajas_recuperable: number;
  facturacion: number;
  /** pérdidas / facturación neta (%). */
  bajas_sobre_facturacion_pct: number | null;

  vales: number;
}

export interface TableroSucursales {
  ym: string;
  trimestre: string;
  dias_habiles_totales: number;
  dias_habiles_transcurridos: number;
  esperado_pct: number;
  filas: FilaTableroSucursal[];
  /** Fuentes que no respondieron; la pantalla lo avisa en vez de mostrar ceros. */
  avisos: string[];
  /** La migración 033 no está aplicada o faltan controles por valorizar. */
  valorizacion_disponible: boolean;
}

function pct(numerador: number, denominador: number): number | null {
  if (!Number.isFinite(numerador) || !Number.isFinite(denominador) || denominador <= 0) return null;
  return Math.round((numerador / denominador) * 10000) / 100;
}

async function cargarAvanceTablero(
  admin: SupabaseClient,
  params: {
    ym: string;
    trimestre: string;
    triFin: string;
    corte: string;
    hoyYmd: string;
    esMesActual: boolean;
    sucursales: Array<{ sucursal: number; es_drogueria: boolean }>;
    vueltasPsicos: Map<number, number>;
  }
): Promise<{
  progreso: Map<number, ProgresoTrimestreMacro[]> | null;
  progresoDrogueria: ProgresoTrimestreMacro[];
  avisos: string[];
}> {
  const { ym, trimestre, triFin, corte, hoyYmd, esMesActual, sucursales, vueltasPsicos } = params;
  const ids = sucursales.map((s) => s.sucursal);
  const drogueria = sucursales.find((s) => s.es_drogueria);
  const avisos: string[] = [];

  async function cargarLive(): Promise<{
    progreso: Map<number, ProgresoTrimestreMacro[]> | null;
    progresoDrogueria: ProgresoTrimestreMacro[];
  }> {
    const [progreso, progresoDrogueria] = await Promise.all([
      cargarProgresoBasePorSucursal(admin, trimestre, vueltasPsicos),
      drogueria
        ? obtenerProgresoPorMacroDrogueria(
            admin,
            trimestre,
            vueltasPsicos.get(drogueria.sucursal) ?? VUELTAS_PSICOS_DEFAULT
          ).catch(() => [])
        : Promise.resolve([] as ProgresoTrimestreMacro[]),
    ]);
    return { progreso, progresoDrogueria };
  }

  if (esMesActual) {
    const live = await cargarLive();
    if (!live.progreso) {
      avisos.push('Falta aplicar la migración 030: el avance de inventario va en 0.');
    }
    return { ...live, avisos };
  }

  // Mes cerrado: preferir la foto guardada ese mes (misma fuente que KPIs).
  const snaps = await leerSnapshotsAvanceMensual(admin, ym, ids);
  if (!snaps) {
    avisos.push(
      'No se pudieron leer las fotos de avance del mes; se muestra el avance actual como aproximado.'
    );
    const live = await cargarLive();
    if (!live.progreso) {
      avisos.push('Falta aplicar la migración 030: el avance de inventario va en 0.');
    }
    return { ...live, avisos };
  }

  const faltan = ids.filter((id) => !snaps.has(id));
  const trimestreCerrado = triFin < hoyYmd;
  const esDatoFinal = trimestreCerrado && corte === triFin;

  let progresoLive: Map<number, ProgresoTrimestreMacro[]> | null = null;
  let progresoDrogueriaLive: ProgresoTrimestreMacro[] = [];

  if (faltan.length > 0) {
    const necesitaFarmacia = faltan.some(
      (id) => !sucursales.find((s) => s.sucursal === id)?.es_drogueria
    );
    const necesitaDrogueria = Boolean(
      drogueria && faltan.includes(drogueria.sucursal)
    );
    if (necesitaFarmacia || necesitaDrogueria) {
      const live = await cargarLive();
      progresoLive = live.progreso;
      progresoDrogueriaLive = live.progresoDrogueria;
    }
    if (!esDatoFinal) {
      avisos.push(
        `Avance aproximado (sin foto de cierre) en ${faltan.length} sucursal` +
          (faltan.length === 1 ? '' : 'es') +
          '.'
      );
    }
  }

  const progreso = new Map<number, ProgresoTrimestreMacro[]>();
  for (const s of sucursales) {
    if (s.es_drogueria) continue;
    const snap = snaps.get(s.sucursal);
    if (snap) progreso.set(s.sucursal, snap);
    else if (progresoLive?.has(s.sucursal)) {
      progreso.set(s.sucursal, progresoLive.get(s.sucursal)!);
    }
  }

  const progresoDrogueria = drogueria
    ? snaps.get(drogueria.sucursal) ?? progresoDrogueriaLive
    : [];

  return { progreso, progresoDrogueria, avisos };
}

async function cargarStockTablero(
  admin: SupabaseClient,
  params: {
    ym: string;
    esMesActual: boolean;
    idsFarmacia: number[];
  }
): Promise<{
  stock: Map<number, StockValorizado>;
  avisos: string[];
  ok: boolean;
}> {
  const { ym, esMesActual, idsFarmacia } = params;
  const avisos: string[] = [];

  if (idsFarmacia.length === 0) {
    return { stock: new Map(), avisos, ok: true };
  }

  if (esMesActual) {
    const live = await queryStockValorizado(idsFarmacia);
    if (!live.ok) {
      avisos.push(`Stock valorizado no disponible: ${live.error}`);
      return { stock: new Map(), avisos, ok: false };
    }
    return { stock: live.data, avisos, ok: true };
  }

  const snaps = await leerSnapshotsStockValorizadoMensual(admin, ym, idsFarmacia);
  if (!snaps) {
    avisos.push(
      'No se pudieron leer las fotos de stock del mes; se muestra el stock actual como aproximado.'
    );
    const live = await queryStockValorizado(idsFarmacia);
    if (!live.ok) {
      avisos.push(`Stock valorizado no disponible: ${live.error}`);
      return { stock: new Map(), avisos, ok: false };
    }
    return { stock: live.data, avisos, ok: true };
  }

  const faltan = idsFarmacia.filter((id) => !snaps.has(id));
  const stock = new Map(snaps);

  if (faltan.length > 0) {
    const live = await queryStockValorizado(faltan);
    if (live.ok) {
      for (const [id, v] of live.data) stock.set(id, v);
    }
    avisos.push(
      `Stock aproximado (sin foto de cierre) en ${faltan.length} sucursal` +
        (faltan.length === 1 ? '' : 'es') +
        '.'
    );
  }

  return { stock, avisos, ok: true };
}

export async function cargarTableroSucursales(
  admin: SupabaseClient,
  params: {
    year: number;
    month: number;
    sucursales: Array<{ sucursal: number; nombre: string; es_drogueria: boolean }>;
    /** Hasta qué día medir el avance esperado (normalmente hoy). */
    hoyYmd: string;
  }
): Promise<TableroSucursales> {
  const { year, month, sucursales, hoyYmd } = params;
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const ids = sucursales.map((s) => s.sucursal);
  const idsFarmacia = sucursales.filter((s) => !s.es_drogueria).map((s) => s.sucursal);
  const esMesActual = ym === hoyYmd.slice(0, 7);

  const { fecha_inicio: mesInicio, fecha_fin: mesFin } = rangoMesCalendarioYm(year, month);
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(mesInicio, mesFin);
  const hastaExclusivo = ymdAddDays(mesFin, 1);

  const { trimestre, fecha_inicio: triInicio, fecha_fin: triFin } = trimestreDelMes(year, month);
  const corte = mesFin < hoyYmd ? mesFin : hoyYmd;
  const diasTotales = contarDiasHabiles(triInicio, triFin);
  const diasTranscurridos = Math.min(
    diasTotales,
    contarDiasHabiles(triInicio, corte < triInicio ? triInicio : corte > triFin ? triFin : corte)
  );
  const esperadoPct = diasTotales > 0 ? Math.round((diasTranscurridos / diasTotales) * 1000) / 10 : 0;

  const avisos: string[] = [];

  const vueltasPsicos = await leerVueltasPsicos(admin, ids);

  const [avance, valorizacion, bajasRes, bajasDrogueriaRes, factRes, valesRes, stockTablero] = await Promise.all([
    cargarAvanceTablero(admin, {
      ym,
      trimestre,
      triFin,
      corte: corte < triInicio ? triInicio : corte > triFin ? triFin : corte,
      hoyYmd,
      esMesActual,
      sucursales,
      vueltasPsicos,
    }),
    sumarValorizacionPorSucursal(admin, desdeIso, hastaIso, ids),
    queryBajasPorSucursalYMotivo(idsFarmacia, mesInicio, hastaExclusivo),
    // La droguería opera con Quantio: sus bajas salen de ahí (no de onze_center).
    sucursales.some((s) => s.es_drogueria)
      ? queryBajasQuantio(mesInicio, hastaExclusivo)
      : Promise.resolve(null),
    queryFacturacionPorSucursal(idsFarmacia, mesInicio, hastaExclusivo),
    queryValesPorSucursal(idsFarmacia, mesInicio, hastaExclusivo),
    cargarStockTablero(admin, { ym, esMesActual, idsFarmacia }),
  ]);

  avisos.push(...avance.avisos);
  avisos.push(...stockTablero.avisos);

  if (!valorizacion) {
    avisos.push(
      'Falta aplicar la migración 033: no hay faltantes valorizados por control.'
    );
  }
  if (!bajasRes.ok) avisos.push(`Bajas de stock no disponibles: ${bajasRes.error}`);
  if (bajasDrogueriaRes && !bajasDrogueriaRes.ok) {
    avisos.push(`Bajas de la droguería (Quantio) no disponibles: ${bajasDrogueriaRes.error}`);
  }
  const bajasDrogueria =
    bajasDrogueriaRes?.ok ? totalesPorClaseQuantio(bajasDrogueriaRes.data) : null;
  if (!factRes.ok) avisos.push(`Facturación no disponible: ${factRes.error}`);
  if (!valesRes.ok) avisos.push(`Vales no disponibles: ${valesRes.error}`);

  const bajas = bajasRes.ok ? bajasRes.data : new Map();
  const facturacion = factRes.ok ? factRes.data : new Map();
  const vales = valesRes.ok ? valesRes.data : new Map();
  const stock = stockTablero.stock;
  const progreso = avance.progreso;
  const progresoDrogueria = avance.progresoDrogueria;

  let sinValorizarTotal = 0;

  const filas: FilaTableroSucursal[] = sucursales.map((s) => {
    const porMacro = s.es_drogueria ? progresoDrogueria : progreso?.get(s.sucursal) ?? [];
    const totales = totalesProgresoMacro(porMacro);
    const val: ValorizacionSucursalMes = valorizacion?.get(s.sucursal) ?? valorizacionVacia();
    sinValorizarTotal += val.sin_valorizar;

    let perdida = 0;
    let recuperable = 0;
    if (s.es_drogueria) {
      perdida = bajasDrogueria?.perdida ?? 0;
      recuperable = bajasDrogueria?.recuperable ?? 0;
    } else {
      for (const m of bajas.get(s.sucursal) ?? []) {
        if (m.alta_baja !== 'B') continue;
        const clase = claseMotivoBaja(m.motivo_id, m.descripcion);
        if (clase === 'perdida') perdida += m.valor_pvp;
        else if (clase === 'recuperable') recuperable += m.valor_pvp;
      }
    }

    const fact = facturacion.get(s.sucursal)?.neta ?? 0;
    const stockTotal = stock.get(s.sucursal)?.valor_costo ?? 0;
    const avancePct = totales.porcentaje;

    return {
      sucursal_id: s.sucursal,
      sucursal_nombre: s.nombre,
      es_drogueria: s.es_drogueria,

      avance_pct: avancePct,
      esperado_pct: esperadoPct,
      desvio_pp: Math.round((avancePct - esperadoPct) * 10) / 10,
      avance_total: totales.total,
      avance_inventariados: totales.inventariados,
      por_macro: porMacro,

      faltantes: val.dif_negativa_costo,
      sobrantes: val.dif_positiva_costo,
      stock_controlado: val.stock_controlado_costo,
      faltantes_sobre_controlado_pct: pct(val.dif_negativa_costo, val.stock_controlado_costo),
      faltantes_sobre_stock_pct: pct(val.dif_negativa_costo, stockTotal),
      stock_total: stockTotal,
      controles: val.controles,
      controles_sin_valorizar: val.sin_valorizar,

      bajas_perdida: perdida,
      bajas_recuperable: recuperable,
      facturacion: fact,
      bajas_sobre_facturacion_pct: pct(perdida, fact),

      vales: (vales.get(s.sucursal) ?? VALES_VACIO).vales,
    };
  });

  if (sinValorizarTotal > 0) {
    avisos.push(
      `${sinValorizarTotal} controles cerrados todavía no están valorizados: corré ` +
        'scripts/valorizar-controles-cerrados.cjs para completar el histórico.'
    );
  }

  return {
    ym,
    trimestre,
    dias_habiles_totales: diasTotales,
    dias_habiles_transcurridos: diasTranscurridos,
    esperado_pct: esperadoPct,
    filas,
    avisos,
    valorizacion_disponible: valorizacion !== null,
  };
}
