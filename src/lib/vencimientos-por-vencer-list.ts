import { EXPORT_MAX_ROWS } from '@/lib/api/pagination';
import { fechaHoyArgentinaYmd, ymdAddDays } from '@/lib/utils';
import { esLineaSinLiquidar } from '@/lib/vencimientos/por-vencer-saldo';
import { getPadronPorProductos, getPadronPerfumeriaMap } from '@/lib/padron-final-db';
import { cargarPreciosVigentes } from '@/lib/vencimientos/precios-vigentes';
import { getUnidadesPorCajaOnze } from '@/lib/legacy-db/onze-medicamentos';
import { sumarCantidadVendidaPorDetalle } from '@/lib/vencimientos-detalle-ventas';
import { createAdminClient } from '@/lib/supabase/server';
import { pasaFiltroMesAnioYmd } from '@/lib/vencimientos-mes-anio-filtro';
import { normalizarTextoBusqueda } from '@/lib/text-normalize';
import { macroDesdeCategoriaStock } from '@/lib/inventario/categoria-stock';

type AdminClient = Awaited<ReturnType<typeof createAdminClient>>;

/**
 * Categoría macro de un producto: manda `categoriastock` (la misma que inventarios y devoluciones);
 * si no está clasificado, queda `cat_macro` del padrón.
 */
function catMacroDe(
  p: { cat_macro: string | null; categoriastock?: string | null } | undefined
): string | null {
  const m = macroDesdeCategoriaStock(p?.categoriastock);
  return m === 'Sin padron' ? (p?.cat_macro ?? null) : m;
}

/** Control padre según el join de PostgREST (con `sucursales` sólo en consolidado). */
type ControlVencimientoJoin = {
  sucursal_id?: number;
  sucursales?: { nombrefantasia?: string | null } | null;
  /** Quien abrió el control de vencimientos: es quien cargó sus productos. */
  operadores?: { nombrecompleto?: string | null } | null;
};

/** Fila cruda de `controles_vencimientos_detalle` (columnas de `columnasDetalle` + join). */
type DetalleRow = {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  fecha_vencimiento: string;
  fecha_registro: string | null;
  cantidad: number | null;
  cantidad_unidades: number | null;
  vendido: number | null;
  accion_observacion: string | null;
  controles_vencimientos?: ControlVencimientoJoin | ControlVencimientoJoin[] | null;
};

type ItemRow = {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  fecha_vencimiento: string;
  fecha_registro: string;
  /** Cajas restantes. */
  cantidad: number;
  /** Unidades sueltas restantes (fraccionables). */
  cantidad_unidades: number;
  accion_observacion: string | null;
  cantidad_vendida_acumulada: number;
  /** Cantidad cargada originalmente (`cantidad` es el saldo restante). */
  cantidad_original: number;
  /** Cantidad descontada por el chequeo automático de ventas. */
  cantidad_vendida_auto: number;
  ventas_auto_check_at: string | null;
  vendido: number;
  sucursal_id: number;
  sucursal_nombre?: string | null;
  /** Operador que cargó la línea (el del control de vencimientos). */
  cargado_por: string | null;
};

type ReglaColumnas = {
  diasMinField: string;
  diasMaxField: string;
};

const DIAS_MIN_FIELDS = ['dias_min', 'diasmin', 'diasMin', 'fecha_min'] as const;
const DIAS_MAX_FIELDS = ['dias_max', 'diasmax', 'diasMax', 'fecha_max'] as const;
const SUBRUBRO_TODOS = '-';

async function resolverColumnasReglas(admin: AdminClient): Promise<ReglaColumnas | null> {
  for (const dMin of DIAS_MIN_FIELDS) {
    for (const dMax of DIAS_MAX_FIELDS) {
      const { error } = await admin
        .from('descuentos_vencimientos_reglas')
        .select(`id, id_categoriafinal, descuento, ${dMin}, ${dMax}`)
        .limit(1);
      if (!error) return { diasMinField: dMin, diasMaxField: dMax };
    }
  }
  return null;
}

function parseFechaISOaUTC(fecha: string): number {
  const [y, m, d] = String(fecha).split('-').map((n) => parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return NaN;
  return Date.UTC(y, m - 1, d);
}

/** Rango [primer día, último día] del mes/año de vencimiento elegido (si hay año). */
function limitesMesAnioVencimiento(
  mes: number | undefined,
  anio: number | undefined
): { desde: string; hasta: string } | null {
  if (anio == null || !Number.isFinite(anio) || anio <= 0) return null;
  const mesIni = mes != null && mes >= 1 && mes <= 12 ? mes : 1;
  const mesFin = mes != null && mes >= 1 && mes <= 12 ? mes : 12;
  const ultimoDia = new Date(Date.UTC(anio, mesFin, 0)).getUTCDate();
  return {
    desde: `${anio}-${String(mesIni).padStart(2, '0')}-01`,
    hasta: `${anio}-${String(mesFin).padStart(2, '0')}-${String(ultimoDia).padStart(2, '0')}`,
  };
}

export type VistaPorVencerList = 'por_vencer' | 'vendidos' | 'vencidos' | 'vendido_parcial';

export type SortKeyPorVencerList =
  | 'producto'
  | 'categoria'
  | 'carga'
  | 'vencimiento'
  | 'restante'
  | 'vendido';

export type GetPorVencerListArgs = {
  admin: AdminClient;
  consolidado: boolean;
  sucursalCookie: string | null;
  sucursalFiltroNum: number;
  days: number;
  daysMin: number;
  catMacroFiltro: string;
  categoriaFiltro: string;
  laboratorioFiltro?: string;
  vista: VistaPorVencerList;
  /**
   * Si es false, no filtra por cat_macro/categoría en el servidor (el cliente filtra sobre el lote ya cargado).
   * Consolidado y APIs que dependen del filtro server-side siguen con true (default).
   */
  aplicarFiltrosPadronEnServidor?: boolean;
  page?: number;
  pageSize?: number;
  unpaginated?: boolean;
  busqueda?: string;
  mesVenc?: number;
  anioVenc?: number;
  /** Solo líneas donde el chequeo automático detectó ventas posteriores a la carga. */
  soloConVentasDetectadas?: boolean;
  sortBy?: SortKeyPorVencerList;
  sortDir?: 'asc' | 'desc';
  /** Paginar por filas agrupadas (producto + vencimiento). Solo vista sucursal. */
  agruparFilas?: boolean;
  /** Enriquecer todo el lote y devolver solo líneas con descuento (export/listado descuentos). */
  modoListaDescuentos?: boolean;
};

export type PorVencerListPayload = {
  data: unknown[];
  total: number;
  total_lineas: number;
  page: number;
  pageSize: number;
  cat_macros: string[];
  /** Años de vencimiento con líneas en el período; el filtro solo ofrece estos. */
  anios_venc?: number[];
  /** Meses con líneas, condicionado al año elegido; el filtro solo ofrece estos. */
  meses_venc?: number[];
  categorias: string[];
  laboratorios: string[];
  sucursales?: Array<{ sucursal: number; nombrefantasia: string }>;
  consolidado: boolean;
  days: number;
  daysMin: number;
  vista: VistaPorVencerList;
  desde: string;
  hasta: string;
  /** Suma de PVP × cantidad restante sobre el lote filtrado (no solo la página). */
  montoTotal: number;
  totales?: {
    lineas: number;
    cajasRestantes: number;
    cajasVendidasHist: number;
    cajasMovimientoTotal: number;
    lineasLiquidados: number;
    montoTotal: number;
  };
};

export type GetPorVencerListResult =
  | { ok: true; payload: PorVencerListPayload }
  | { ok: false; error: string; status: number };

export async function getPorVencerListPayload(args: GetPorVencerListArgs): Promise<GetPorVencerListResult> {
  const {
    admin,
    consolidado,
    sucursalCookie,
    sucursalFiltroNum,
    days,
    daysMin,
    catMacroFiltro,
    categoriaFiltro,
    laboratorioFiltro = '',
    vista,
    aplicarFiltrosPadronEnServidor = true,
    page = 1,
    pageSize = 20,
    unpaginated = false,
    busqueda = '',
    mesVenc,
    anioVenc,
    soloConVentasDetectadas = false,
    sortBy = 'vencimiento',
    sortDir = 'asc',
    agruparFilas = false,
    modoListaDescuentos = false,
  } = args;

  if (!consolidado && !sucursalCookie) {
    return { ok: false, error: 'Sucursal no seleccionada', status: 400 };
  }

  const hoyStr = fechaHoyArgentinaYmd();
  const hoyMid = parseFechaISOaUTC(hoyStr);

  // El filtro "Mes/Año de vencimiento" es absoluto y puede apuntar a un mes fuera de la
  // ventana relativa de "Periodo" (days/daysMin). Como todo vence a fin de mes, ensanchamos
  // esa ventana (solo para esta consulta, no se devuelve en el payload) para que ambos
  // filtros compongan bien y no desaparezcan productos por una interacción no evidente.
  let diasQuery = days;
  let diasMinQuery = daysMin;
  const limiteMesAnio = limitesMesAnioVencimiento(mesVenc, anioVenc);
  if (limiteMesAnio) {
    const diasHastaInicioLimite = Math.floor(
      (parseFechaISOaUTC(limiteMesAnio.desde) - hoyMid) / 86400000
    );
    const diasHastaFinLimite = Math.floor(
      (parseFechaISOaUTC(limiteMesAnio.hasta) - hoyMid) / 86400000
    );
    if (vista === 'vencidos') {
      if (diasHastaInicioLimite < 0) {
        diasQuery = Math.max(diasQuery, Math.abs(diasHastaInicioLimite));
      }
    } else {
      if (diasHastaFinLimite > diasQuery) diasQuery = diasHastaFinLimite;
      if (diasHastaInicioLimite < diasMinQuery) diasMinQuery = Math.max(0, diasHastaInicioLimite);
    }
  }

  const hasta = ymdAddDays(hoyStr, diasQuery);
  const desdePasado = ymdAddDays(hoyStr, -diasQuery);

  const columnasDetalle =
    'id, control_id, producto_id_sistema, codigo_barras, descripcion, presentacion, laboratorio, fecha_vencimiento, fecha_registro, cantidad, cantidad_unidades, vendido, accion_observacion';
  const selectNormal = `${columnasDetalle}, controles_vencimientos!inner(sucursal_id, operadores(nombrecompleto))`;
  const selectConsolidado = `${columnasDetalle}, controles_vencimientos!inner(sucursal_id, sucursales(nombrefantasia), operadores(nombrecompleto))`;

  const buildDetalleQuery = () => {
    let q = admin
      .from('controles_vencimientos_detalle')
      .select(consolidado ? selectConsolidado : selectNormal)
      .eq('eliminado', 0);
    // Vencidos: no filtrar por devuelto (muchas líneas quedan devuelto=1 con saldo aún cargado).
    if (vista !== 'vencidos') {
      q = q.eq('devuelto', 0);
    }
    q = q.order('fecha_vencimiento', { ascending: vista !== 'vencidos' });

    if (vista === 'vencidos') {
      q = q.gte('fecha_vencimiento', desdePasado).lt('fecha_vencimiento', hoyStr);
    } else {
      q = q.gte('fecha_vencimiento', hoyStr).lte('fecha_vencimiento', hasta);
    }

    if (consolidado) {
      if (Number.isFinite(sucursalFiltroNum) && sucursalFiltroNum > 0) {
        q = q.eq('controles_vencimientos.sucursal_id', sucursalFiltroNum);
      }
    } else {
      q = q.eq('controles_vencimientos.sucursal_id', parseInt(sucursalCookie!, 10));
    }
    return q;
  };

  // Supabase puede devolver un maximo de ~1000 filas por consulta.
  // Leemos en paginas para evitar truncar consolidado y exportaciones.
  const rows: DetalleRow[] = [];
  const chunkSize = 1000;
  let from = 0;
  while (true) {
    const to = from + chunkSize - 1;
    const { data: batch, error } = await buildDetalleQuery().range(from, to);
    if (error) {
      return { ok: false, error: error.message, status: 500 };
    }
    const parsed = (batch ?? []) as unknown as DetalleRow[];
    rows.push(...parsed);
    if (parsed.length < chunkSize) break;
    from += chunkSize;
  }
  const rowsDentroRango = rows.filter((r) => {
    const fechaV = parseFechaISOaUTC(String(r.fecha_vencimiento));
    if (!Number.isFinite(fechaV)) return false;
    const dias = Math.floor((fechaV - hoyMid) / 86400000);
    if (vista === 'vencidos') {
      if (!esLineaSinLiquidar(r.cantidad, r.vendido, r.cantidad_unidades)) return false;
      return dias < 0 && dias >= -diasQuery;
    }
    if (vista === 'vendidos') {
      if (dias < diasMinQuery) return false;
      return !esLineaSinLiquidar(r.cantidad, r.vendido, r.cantidad_unidades);
    }
    return dias >= diasMinQuery;
  });

  const ventasPorDetalle = await sumarCantidadVendidaPorDetalle(
    admin,
    rowsDentroRango.map((r) => String(r.id))
  );

  const sucursalIdCookieNum = sucursalCookie ? parseInt(sucursalCookie, 10) : 0;

  const items: ItemRow[] = rowsDentroRango.map((r) => {
    const cv = (Array.isArray(r.controles_vencimientos)
      ? r.controles_vencimientos[0]
      : r.controles_vencimientos) as ControlVencimientoJoin | undefined;
    const sid = consolidado ? Number(cv?.sucursal_id ?? 0) : sucursalIdCookieNum;
    const sn = consolidado
      ? String(cv?.sucursales?.nombrefantasia ?? '').trim() || (sid ? `Sucursal ${sid}` : '')
      : undefined;
    return {
      id: r.id,
      control_id: r.control_id,
      producto_id_sistema: r.producto_id_sistema,
      codigo_barras: r.codigo_barras,
      descripcion: r.descripcion,
      presentacion: r.presentacion ?? null,
      laboratorio: r.laboratorio ?? null,
      fecha_vencimiento: r.fecha_vencimiento,
      fecha_registro: String(r.fecha_registro ?? ''),
      cantidad: Number(r.cantidad ?? 0),
      cantidad_unidades: Number(r.cantidad_unidades ?? 0),
      accion_observacion: (() => {
        const t = String(r.accion_observacion ?? '').trim();
        return t ? t : null;
      })(),
      cantidad_vendida_acumulada: ventasPorDetalle.get(String(r.id)) ?? 0,
      // Sin migración 027: original = restante + vendido acumulado del historial.
      cantidad_original:
        Number(r.cantidad ?? 0) + (ventasPorDetalle.get(String(r.id)) ?? 0),
      cantidad_vendida_auto: 0,
      ventas_auto_check_at: null,
      vendido: Number(r.vendido ?? 0) ? 1 : 0,
      sucursal_id: sid,
      sucursal_nombre: sn,
      cargado_por: String(cv?.operadores?.nombrecompleto ?? '').trim() || null,
    };
  });

  const itemsForPipeline =
    vista === 'vendido_parcial'
      ? items.filter(
          (i) =>
            Number(i.cantidad) > 0 &&
            Number(i.cantidad_vendida_acumulada ?? 0) >= 1 &&
            Number(i.vendido ?? 0) === 0
        )
      : vista === 'por_vencer' || vista === 'vencidos'
        ? items.filter((i) => esLineaSinLiquidar(i.cantidad, i.vendido, i.cantidad_unidades))
        : items;

  let padronMap = new Map<
    string,
    { cat_macro: string | null; categoria: string | null; subrubro: string | null; categoriastock?: string | null }
  >();
  let padronPerfumeria: Awaited<ReturnType<typeof getPadronPerfumeriaMap>> | null = null;
  try {
    padronMap = await getPadronPorProductos(itemsForPipeline.map((i) => i.producto_id_sistema));
    padronPerfumeria = await getPadronPerfumeriaMap();
  } catch (e) {
    return {
      ok: false,
      error: `Error consultando base de abastecimiento: ${(e as Error).message}`,
      status: 500,
    };
  }

  type ItemConPadron = ItemRow & { cat_macro: string | null; categoria: string | null };

  let candidatos: ItemConPadron[] = itemsForPipeline.map((i) => {
    const p = padronMap.get(String(i.producto_id_sistema));
    return {
      ...i,
      cat_macro: catMacroDe(p),
      categoria: p?.categoria ?? null,
    };
  });

  const termBusqueda = normalizarTextoBusqueda(busqueda).trim().toLowerCase();
  if (termBusqueda) {
    candidatos = candidatos.filter((i) => {
      const texto = [
        i.descripcion,
        i.presentacion ?? '',
        i.laboratorio ?? '',
        i.codigo_barras,
        i.producto_id_sistema,
        i.sucursal_nombre ?? '',
        String(i.sucursal_id ?? ''),
      ]
        .join(' ')
        .toLowerCase();
      return texto.includes(termBusqueda);
    });
  }

  if (mesVenc || anioVenc) {
    candidatos = candidatos.filter((i) =>
      pasaFiltroMesAnioYmd(i.fecha_vencimiento, mesVenc, anioVenc)
    );
  }

  const laboratorioFiltroTrim = laboratorioFiltro.trim();
  if (laboratorioFiltroTrim) {
    candidatos = candidatos.filter(
      (i) => String(i.laboratorio ?? '').trim() === laboratorioFiltroTrim
    );
  }

  if (aplicarFiltrosPadronEnServidor) {
    candidatos = candidatos.filter((i) => {
      if (catMacroFiltro && String(i.cat_macro ?? '') !== catMacroFiltro) return false;
      if (categoriaFiltro && String(i.categoria ?? '') !== categoriaFiltro) return false;
      return true;
    });
  }

  const catMacros = Array.from(
    new Set(
      itemsForPipeline
        .map((i) => String(catMacroDe(padronMap.get(String(i.producto_id_sistema))) ?? '').trim())
        .filter((v) => v.length > 0)
    )
  ).sort((a, b) => a.localeCompare(b));

  const categorias = Array.from(
    new Set(
      itemsForPipeline
        .map((i) => String(padronMap.get(String(i.producto_id_sistema))?.categoria ?? '').trim())
        .filter((v) => v.length > 0)
    )
  ).sort((a, b) => a.localeCompare(b));

  const laboratorios = Array.from(
    new Set(
      itemsForPipeline
        .map((i) => String(i.laboratorio ?? '').trim())
        .filter((v) => v.length > 0)
    )
  ).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));

  // Años de vencimiento que realmente tienen líneas, para no ofrecer opciones vacías.
  // Sale de lo que ya se trajo, así que no agrega ninguna consulta.
  const aniosVenc = Array.from(
    new Set(
      itemsForPipeline
        .map((i) => parseInt(String(i.fecha_vencimiento ?? '').slice(0, 4), 10))
        .filter((a) => Number.isFinite(a) && a >= 2000 && a <= 2100)
    )
  ).sort((a, b) => a - b);

  // Meses con líneas, condicionado al año elegido (si hay uno): mismo criterio que los años,
  // sin consulta adicional. Cuando hay año elegido, `limitesMesAnioVencimiento` ya ensanchó la
  // consulta a ese año completo, así que `itemsForPipeline` cubre los 12 meses para filtrarlos.
  const itemsParaMeses = anioVenc
    ? itemsForPipeline.filter(
        (i) => parseInt(String(i.fecha_vencimiento ?? '').slice(0, 4), 10) === anioVenc
      )
    : itemsForPipeline;
  const mesesVenc = Array.from(
    new Set(
      itemsParaMeses
        .map((i) => parseInt(String(i.fecha_vencimiento ?? '').slice(5, 7), 10))
        .filter((m) => Number.isFinite(m) && m >= 1 && m <= 12)
    )
  ).sort((a, b) => a - b);

  if (soloConVentasDetectadas) {
    // Se consulta la facturación real y se dejan las líneas donde lo vendido después de la carga
    // alcanza para cubrir lo que todavía figura pendiente: los «probablemente vendidos».
    const sucursalParaVentas = consolidado
      ? Number.isFinite(sucursalFiltroNum) && sucursalFiltroNum > 0
        ? sucursalFiltroNum
        : null
      : parseInt(sucursalCookie!, 10);

    if (sucursalParaVentas == null) {
      // En consolidado sin sucursal elegida no hay a qué base legacy preguntarle.
      candidatos = [];
    } else {
      const { detectarVentasPosteriores } = await import(
        '@/lib/vencimientos/ventas-posteriores'
      );
      const res = await detectarVentasPosteriores(
        admin,
        sucursalParaVentas,
        candidatos.map((i) => String(i.id))
      );
      if (res.ok) {
        candidatos = candidatos.filter((i) => {
          const v = res.porDetalle[String(i.id)];
          if (!v) return false;
          const pendiente = Math.max(0, Number(i.cantidad) || 0);
          return pendiente > 0 && v.unidades >= pendiente;
        });
      }
      // Si la base legacy no responde, se deja el listado como está en vez de vaciarlo.
    }
  }

  const paginado = modoListaDescuentos
    ? {
        data: candidatos,
        total: candidatos.length,
        total_lineas: candidatos.length,
        page: 1,
        pageSize: candidatos.length,
      }
    : paginarListadoPorVencer(candidatos, {
        page,
        pageSize,
        unpaginated,
        agruparFilas,
        sortBy,
        sortDir,
      });

  const idsCandidatos = candidatos.map((i) => i.producto_id_sistema);
  // Precio por línea: corrige códigos de producto viejos (lista de hace años) con el vigente.
  const [precioDeLinea, unidadesPorCaja] = await Promise.all([
    cargarPreciosVigentes(candidatos),
    getUnidadesPorCajaOnze(idsCandidatos),
  ]);
  /**
   * Lo que queda, en cajas: las unidades sueltas (fraccionados) cuentan como fracción de caja.
   * El precio es por caja; sin esto una línea cargada solo en unidades valía $0.
   */
  const cajasRestantes = (i: {
    producto_id_sistema: number | string;
    cantidad: number;
    cantidad_unidades: number;
  }) => {
    const upc = unidadesPorCaja.get(String(i.producto_id_sistema)) ?? 1;
    const sueltas = upc > 1 ? (Number(i.cantidad_unidades) || 0) / upc : 0;
    return (Number(i.cantidad) || 0) + sueltas;
  };

  let montoTotal = 0;
  for (const i of candidatos) {
    const precio = precioDeLinea(i);
    if (precio == null) continue;
    montoTotal += precio * cajasRestantes(i);
  }

  let totales: PorVencerListPayload['totales'];
  if (consolidado) {
    let cajasRestantes = 0;
    let cajasVendidasHist = 0;
    let lineasLiquidados = 0;
    for (const i of candidatos) {
      const r = Number(i.cantidad) || 0;
      const v = Number(i.cantidad_vendida_acumulada) || 0;
      cajasRestantes += r;
      cajasVendidasHist += v;
      if (r <= 0) lineasLiquidados += 1;
    }
    totales = {
      lineas: candidatos.length,
      cajasRestantes,
      cajasVendidasHist,
      cajasMovimientoTotal: cajasRestantes + cajasVendidasHist,
      lineasLiquidados,
      montoTotal,
    };
  }

  const paginaItems = paginado.data;

  const reglaCols = await resolverColumnasReglas(admin);
  let descuentosRows: Array<Record<string, unknown>> = [];
  let categoriasFinalesRows: Array<{
    id: number;
    subrubro_nombre: string;
    categoria: string;
    categoria_final: string;
  }> = [];
  if (reglaCols) {
    const { data: categoriasFinales } = await admin
      .from('categorias_finales')
      .select('id, subrubro_nombre, categoria, categoria_final');
    categoriasFinalesRows = (categoriasFinales ?? []) as typeof categoriasFinalesRows;

    const { data: descuentos } = await admin
      .from('descuentos_vencimientos_reglas')
      .select(`id, id_categoriafinal, descuento, ${reglaCols.diasMinField}, ${reglaCols.diasMaxField}`);
    descuentosRows = (descuentos ?? []) as unknown as Array<Record<string, unknown>>;
  }

  const catFinalByKey = new Map<string, number>();
  const catFinalByCategoria = new Map<string, number>();
  for (const c of categoriasFinalesRows) {
    const subrubroNorm = String(c.subrubro_nombre ?? '').trim();
    const categoriaNorm = String(c.categoria ?? '').trim();
    const key = `${subrubroNorm}|${categoriaNorm}`;
    if (!catFinalByKey.has(key)) catFinalByKey.set(key, Number(c.id));
    if (subrubroNorm === SUBRUBRO_TODOS && !catFinalByCategoria.has(categoriaNorm)) {
      catFinalByCategoria.set(categoriaNorm, Number(c.id));
    }
  }

  const reglas = reglaCols
    ? descuentosRows.map((r) => ({
        categoriaFinalId: Number(r.id_categoriafinal),
        descuento: Number(r.descuento),
        diasMin: Number(r[reglaCols.diasMinField]),
        diasMax: Number(r[reglaCols.diasMaxField]),
      }))
    : [];

  const enriquecidos = paginaItems.map((i) => {
    const padronRef =
      (i.codigo_barras ? padronPerfumeria?.byCodebar.get(String(i.codigo_barras).trim()) : undefined) ??
      (i.producto_id_sistema ? padronPerfumeria?.byCodplex.get(String(i.producto_id_sistema).trim()) : undefined);
    const fechaV = parseFechaISOaUTC(String(i.fecha_vencimiento));
    const diasHasta = Number.isFinite(fechaV) ? Math.floor((fechaV - hoyMid) / 86400000) : 0;

    const categoria = i.categoria;
    const categoriaParaRegla = String(padronRef?.categoria ?? categoria ?? '').trim() || null;
    const subrubroParaRegla = String(padronRef?.subrubro ?? padronMap.get(String(i.producto_id_sistema))?.subrubro ?? '').trim() || null;
    const catFinalId =
      (categoriaParaRegla && subrubroParaRegla
        ? catFinalByKey.get(`${subrubroParaRegla}|${categoriaParaRegla}`)
        : undefined) ??
      (categoriaParaRegla ? catFinalByCategoria.get(categoriaParaRegla) : undefined);
    const candidatas = reglas
      .filter((x) => x.categoriaFinalId === catFinalId && diasHasta >= x.diasMin && diasHasta <= x.diasMax)
      .sort((a, b) => {
        const rA = a.diasMax - a.diasMin;
        const rB = b.diasMax - b.diasMin;
        if (rA !== rB) return rA - rB;
        return b.descuento - a.descuento;
      });
    const descuentoAplicado = candidatas.length > 0 ? Number(candidatas[0].descuento) : null;
    const categoriaFinalDescuento =
      catFinalId != null
        ? categoriasFinalesRows.find((c) => Number(c.id) === catFinalId)?.categoria_final ?? null
        : null;

    const precio = precioDeLinea(i);

    return {
      ...i,
      descuento_aplicado: descuentoAplicado,
      categoria_final_descuento: categoriaFinalDescuento,
      tiene_ventas_detectadas: Number(i.cantidad_vendida_acumulada ?? 0) > 0,
      precio,
      monto: precio != null ? precio * cajasRestantes(i) : null,
    };
  });

  let sucursales: Array<{ sucursal: number; nombrefantasia: string }> | undefined;
  if (consolidado) {
    const { data: sucRows } = await admin
      .from('sucursales')
      .select('sucursal, nombrefantasia')
      .order('sucursal', { ascending: true });
    sucursales = (sucRows ?? []).map((s) => ({
      sucursal: Number((s as { sucursal: number }).sucursal),
      nombrefantasia: String((s as { nombrefantasia?: string | null }).nombrefantasia ?? ''),
    }));
  }

  const dataFinal = modoListaDescuentos
    ? enriquecidos.filter(
        (i) => i.descuento_aplicado != null && Number.isFinite(Number(i.descuento_aplicado)) && Number(i.descuento_aplicado) > 0
      )
    : enriquecidos;

  return {
    ok: true,
    payload: {
      data: dataFinal,
      total: modoListaDescuentos ? dataFinal.length : paginado.total,
      total_lineas: modoListaDescuentos ? dataFinal.length : paginado.total_lineas,
      page: paginado.page,
      pageSize: paginado.pageSize,
      cat_macros: catMacros,
      categorias,
      laboratorios,
      anios_venc: aniosVenc,
      meses_venc: mesesVenc,
      sucursales,
      consolidado,
      days,
      daysMin,
      vista,
      desde: hoyStr,
      // Reporta el "hasta" del periodo tal como fue elegido por el usuario (sin el
      // ensanchado interno que se hace para poder combinar con el filtro de mes/año).
      hasta: ymdAddDays(hoyStr, days),
      montoTotal,
      totales,
    },
  };
}

/** Parsea `vista` desde query string (acepta alias `vendidos_parcial`). */
export function parseVistaPorVencerList(raw: string | null | undefined): VistaPorVencerList {
  const vistaRaw = String(raw ?? '').toLowerCase();
  if (vistaRaw === 'vendidos') return 'vendidos';
  if (vistaRaw === 'vencidos') return 'vencidos';
  if (vistaRaw === 'vendido_parcial' || vistaRaw === 'vendidos_parcial') return 'vendido_parcial';
  return 'por_vencer';
}

export function parseSortKeyPorVencerList(raw: string | null | undefined): SortKeyPorVencerList {
  const k = String(raw ?? '').trim();
  if (
    k === 'producto' ||
    k === 'categoria' ||
    k === 'carga' ||
    k === 'vencimiento' ||
    k === 'restante' ||
    k === 'vendido'
  ) {
    return k;
  }
  return 'vencimiento';
}

export type ProductoConDescuentoAplicado = {
  codigo_barras: string;
  categoria_final: string;
  descuento: number;
  cantidad: number;
  dias_hasta: number;
};

/** Misma base que «Por vencer» (sin paginar), solo líneas con regla de descuento aplicable. */
export async function listarProductosConDescuentoAplicado(args: {
  admin: AdminClient;
  sucursalId: number;
  days: number;
  daysMin: number;
}): Promise<
  | { ok: true; productos: ProductoConDescuentoAplicado[] }
  | { ok: false; error: string; status: number }
> {
  const result = await getPorVencerListPayload({
    admin: args.admin,
    consolidado: false,
    sucursalCookie: String(args.sucursalId),
    sucursalFiltroNum: NaN,
    days: args.days,
    daysMin: args.daysMin,
    catMacroFiltro: '',
    categoriaFiltro: '',
    vista: 'por_vencer',
    aplicarFiltrosPadronEnServidor: true,
    modoListaDescuentos: true,
    agruparFilas: false,
  });

  if (!result.ok) return result;

  const hoyStr = fechaHoyArgentinaYmd();
  const hoyMid = parseFechaISOaUTC(hoyStr);

  const productos: ProductoConDescuentoAplicado[] = [];
  for (const raw of result.payload.data as Array<{
    codigo_barras?: string | null;
    fecha_vencimiento?: string | null;
    cantidad?: number | null;
    descuento_aplicado?: number | null;
    categoria_final_descuento?: string | null;
  }>) {
    const desc = raw.descuento_aplicado;
    if (desc == null || !Number.isFinite(Number(desc)) || Number(desc) <= 0) continue;

    const codebar = String(raw.codigo_barras ?? '').trim();
    if (!codebar) continue;

    const fechaV = parseFechaISOaUTC(String(raw.fecha_vencimiento ?? ''));
    const diasHasta = Number.isFinite(fechaV) ? Math.floor((fechaV - hoyMid) / 86400000) : 0;

    productos.push({
      codigo_barras: codebar,
      categoria_final: String(raw.categoria_final_descuento ?? '').trim(),
      descuento: -Math.abs(Number(desc)),
      cantidad: Number(raw.cantidad ?? 0),
      dias_hasta: diasHasta,
    });
  }

  return { ok: true, productos };
}

function valorSortPorVencer(
  item: ItemRow & { categoria?: string | null; cantidad_vendida_acumulada?: number },
  sortKey: SortKeyPorVencerList
): string | number {
  if (sortKey === 'producto') return String(item.descripcion ?? '').toLowerCase();
  if (sortKey === 'categoria') return String(item.categoria ?? '').toLowerCase();
  if (sortKey === 'carga') return String(item.fecha_registro ?? '');
  if (sortKey === 'vencimiento') return String(item.fecha_vencimiento ?? '');
  if (sortKey === 'restante') return Number(item.cantidad ?? 0);
  return Number(item.cantidad_vendida_acumulada ?? 0);
}

function compararSortPorVencer(
  va: string | number,
  vb: string | number,
  sortDir: 'asc' | 'desc'
): number {
  let cmp = 0;
  if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb;
  else cmp = String(va).localeCompare(String(vb), 'es', { sensitivity: 'base' });
  return sortDir === 'asc' ? cmp : -cmp;
}

function agruparItemsPorVencer<T extends ItemRow>(items: T[]): T[][] {
  const map = new Map<string, T[]>();
  for (const i of items) {
    const k = `${i.producto_id_sistema}\t${i.fecha_vencimiento}`;
    const arr = map.get(k) ?? [];
    arr.push(i);
    map.set(k, arr);
  }
  return Array.from(map.values());
}

function paginarListadoPorVencer<T extends ItemRow & { categoria?: string | null }>(
  items: T[],
  opts: {
    page: number;
    pageSize: number;
    unpaginated: boolean;
    agruparFilas: boolean;
    sortBy: SortKeyPorVencerList;
    sortDir: 'asc' | 'desc';
  }
): { data: T[]; total: number; total_lineas: number; page: number; pageSize: number } {
  const pageSafe = Math.max(1, opts.page);
  const sizeSafe = opts.unpaginated
    ? EXPORT_MAX_ROWS
    : Math.min(500, Math.max(5, opts.pageSize));
  const total_lineas = items.length;

  if (opts.agruparFilas) {
    const grupos = agruparItemsPorVencer(items);
    const gruposOrdenados = [...grupos].sort((a, b) => {
      const va =
        opts.sortBy === 'restante'
          ? a.reduce((s, x) => s + (Number(x.cantidad) || 0), 0)
          : opts.sortBy === 'vendido'
            ? a.reduce((s, x) => s + (Number(x.cantidad_vendida_acumulada) || 0), 0)
            : valorSortPorVencer(a[0]!, opts.sortBy);
      const vb =
        opts.sortBy === 'restante'
          ? b.reduce((s, x) => s + (Number(x.cantidad) || 0), 0)
          : opts.sortBy === 'vendido'
            ? b.reduce((s, x) => s + (Number(x.cantidad_vendida_acumulada) || 0), 0)
            : valorSortPorVencer(b[0]!, opts.sortBy);
      return compararSortPorVencer(va, vb, opts.sortDir);
    });
    const total = gruposOrdenados.length;
    const offset = opts.unpaginated ? 0 : (pageSafe - 1) * sizeSafe;
    const pageGroups = gruposOrdenados.slice(
      offset,
      offset + (opts.unpaginated ? Math.min(gruposOrdenados.length, sizeSafe) : sizeSafe)
    );
    return {
      data: pageGroups.flat(),
      total,
      total_lineas,
      page: opts.unpaginated ? 1 : pageSafe,
      pageSize: sizeSafe,
    };
  }

  const ordenados = [...items].sort((a, b) =>
    compararSortPorVencer(valorSortPorVencer(a, opts.sortBy), valorSortPorVencer(b, opts.sortBy), opts.sortDir)
  );
  const total = ordenados.length;
  const offset = opts.unpaginated ? 0 : (pageSafe - 1) * sizeSafe;
  const limit = opts.unpaginated ? Math.min(ordenados.length, sizeSafe) : sizeSafe;
  return {
    data: ordenados.slice(offset, offset + limit),
    total,
    total_lineas: total,
    page: opts.unpaginated ? 1 : pageSafe,
    pageSize: sizeSafe,
  };
}
