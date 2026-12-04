import { query, queryOne } from '@/lib/db/app-db';
import { esDiferenciaDeControlAuditoria } from '@/lib/inventario/diferencias-resumen-carga';
import {
  calcularProgresoPsicotropicos,
  leerVueltasPsicosSucursal,
  sumarVecesInventariadoPsicotropicos,
} from '@/lib/inventario/vueltas-psicos-sucursal';
import {
  obtenerProgresoPorMacroDrogueria,
  obtenerTrimestreVigenteDrogueria,
} from '@/lib/inventario/base-productos-drogueria';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import { ymdAddDays, rangoFechasArgentinaIso } from '@/lib/utils';
import {
  excluidoDeMetricasDiferencias,
  productosExcluidosDeMetricasDiferencias,
} from '@/lib/inventario/exclusion-metricas-diferencias';
import { rangoIsoRegistroTrimestre } from '@/lib/inventario/trimestre-periodo';
import { sumarCantidadVendidaPorDetalle } from '@/lib/vencimientos-detalle-ventas';

/** Igual que el listado de vencidos: fecha de vencimiento cae dentro de estos días antes de hoy. */
export const VENCIDOS_VENTANA_DIAS_ATRAS = 40;

function menorYmd(a: string, b: string): string {
  return a <= b ? a : b;
}

export interface VentanasPorVencerTrimestre {
  total_trimestre: number;
  /** Vence entre hoy y el menor de (fin de trimestre, hoy+30). */
  por_vencer_primeros_30: number;
  /** Vence entre hoy+31 y el menor de (fin de trimestre, hoy+60). */
  por_vencer_31_a_60: number;
  /** Vence entre hoy+61 y el menor de (fin de trimestre, hoy+90). */
  por_vencer_61_a_90: number;
}

export interface ProgresoTrimestreMacro {
  macro: 'FARMA' | 'BIENESTAR' | 'PSICOTROPICOS';
  total: number;
  inventariados: number;
  pendientes: number;
  porcentaje: number;
}

export interface ProgresoTrimestreSucursal {
  trimestre: string;
  fecha_inicio: string;
  fecha_fin: string;
  total: number;
  inventariados: number;
  pendientes: number;
  porcentaje: number;
  por_macro?: ProgresoTrimestreMacro[];
}

const MACROS_TRIMESTRE = ['FARMA', 'BIENESTAR', 'PSICOTROPICOS'] as const;
/** Columna real en PostgreSQL (schema.sql). */
const CAMPO_MACRO_BASE_PRODUCTOS = 'categoriamacro';

function totalesDesdeProgresoPorMacro(porMacro: ProgresoTrimestreMacro[]): {
  total: number;
  inventariados: number;
  pendientes: number;
  porcentaje: number;
} {
  const total = porMacro.reduce((s, m) => s + m.total, 0);
  const inventariados = porMacro.reduce((s, m) => s + m.inventariados, 0);
  const pendientes = Math.max(0, total - inventariados);
  const porcentaje = total > 0 ? Math.round((inventariados / total) * 100) : 0;
  return { total, inventariados, pendientes, porcentaje };
}

/** El trimestre de padrón está completo (habilita inventario «Sin padron»). */
export function trimestrePadronCompleto(
  progreso: Pick<ProgresoTrimestreSucursal, 'total' | 'pendientes'>
): boolean {
  if (progreso.total <= 0) return true;
  return progreso.pendientes <= 0;
}

async function obtenerProgresoPorMacroTrimestre(
  sucId: number,
  trimestreDb: string
): Promise<ProgresoTrimestreMacro[]> {
  const porMacro: ProgresoTrimestreMacro[] = [];
  const vueltasPsicos = await leerVueltasPsicosSucursal(sucId);

  // Totales de FARMA/BIENESTAR en una sola pasada (antes: dos counts por macro).
  const conteos = new Map<string, { total: number; inventariados: number }>();
  try {
    const rows = await query<{ macro: string; total: number; inventariados: number }>(
      `select upper(${CAMPO_MACRO_BASE_PRODUCTOS}) as macro,
              count(*) as total,
              count(*) filter (where vecesinventariado > 0) as inventariados
         from base_productos
        where idsucursal = $1 and trimestre = $2
          and ${CAMPO_MACRO_BASE_PRODUCTOS} ilike any(array['FARMA', 'BIENESTAR'])
        group by 1`,
      [sucId, trimestreDb]
    );
    for (const r of rows) conteos.set(r.macro, { total: Number(r.total), inventariados: Number(r.inventariados) });
  } catch (e) {
    console.error('obtenerProgresoPorMacroTrimestre:', e instanceof Error ? e.message : e);
  }

  for (const macro of MACROS_TRIMESTRE) {
    if (macro === 'PSICOTROPICOS') {
      const { cantidadProductos, sumaVecesInventariado } =
        await sumarVecesInventariadoPsicotropicos(sucId, trimestreDb);
      const psico = calcularProgresoPsicotropicos(
        cantidadProductos,
        sumaVecesInventariado,
        vueltasPsicos
      );
      porMacro.push({
        macro,
        total: psico.total,
        inventariados: psico.inventariados,
        pendientes: psico.pendientes,
        porcentaje: psico.porcentaje,
      });
      continue;
    }

    const c = conteos.get(macro) ?? { total: 0, inventariados: 0 };
    const t = c.total;
    const inv = c.inventariados;
    porMacro.push({
      macro,
      total: t,
      inventariados: inv,
      pendientes: Math.max(0, t - inv),
      porcentaje: t > 0 ? Math.round((inv / t) * 100) : 0,
    });
  }

  return porMacro;
}

/**
 * Progreso de inventario diario vs base_productos del trimestre vigente
 * (fechainicio <= hoy <= fechafin).
 */
export async function obtenerProgresoTrimestreSucursal(
  sucId: number,
  hoyStrArgentina: string
): Promise<ProgresoTrimestreSucursal> {
  const vacio: ProgresoTrimestreSucursal = {
    trimestre: '',
    fecha_inicio: '',
    fecha_fin: '',
    total: 0,
    inventariados: 0,
    pendientes: 0,
    porcentaje: 0,
  };

  if (await esSucursalDrogueria(sucId)) {
    const tr = await obtenerTrimestreVigenteDrogueria(hoyStrArgentina);
    if (!tr) return vacio;
    const vueltasPsicos = await leerVueltasPsicosSucursal(sucId);
    const por_macro = await obtenerProgresoPorMacroDrogueria(tr.trimestre, vueltasPsicos);
    const { total, inventariados, pendientes, porcentaje } =
      totalesDesdeProgresoPorMacro(por_macro);
    return {
      trimestre: tr.trimestre,
      fecha_inicio: tr.fechainicio,
      fecha_fin: tr.fechafin,
      total,
      inventariados,
      pendientes,
      porcentaje,
      por_macro,
    };
  }

  let row: { trimestre: string; fechainicio: string; fechafin: string } | null;
  try {
    row = await queryOne(
      `select trimestre, fechainicio, fechafin
         from base_productos
        where idsucursal = $1 and fechainicio <= $2 and fechafin >= $2
        limit 1`,
      [sucId, hoyStrArgentina]
    );
  } catch (e) {
    console.error('obtenerProgresoTrimestreSucursal:', e instanceof Error ? e.message : e);
    return vacio;
  }

  const trimestreDb = String(row?.trimestre ?? '').trim();
  if (!trimestreDb) return vacio;

  const por_macro = await obtenerProgresoPorMacroTrimestre(sucId, trimestreDb);
  const { total, inventariados, pendientes, porcentaje } = totalesDesdeProgresoPorMacro(por_macro);

  return {
    trimestre: trimestreDb,
    fecha_inicio: String(row?.fechainicio ?? '').trim(),
    fecha_fin: String(row?.fechafin ?? '').trim(),
    total,
    inventariados,
    pendientes,
    porcentaje,
    por_macro,
  };
}

/**
 * Progreso vs base_productos para una etiqueta de trimestre concreta (histórico o vigente).
 */
export async function obtenerProgresoPorTrimestreLabel(
  sucId: number,
  trimestreDb: string,
  fechaInicio: string,
  fechaFin: string
): Promise<ProgresoTrimestreSucursal> {
  const vacio: ProgresoTrimestreSucursal = {
    trimestre: trimestreDb,
    fecha_inicio: fechaInicio,
    fecha_fin: fechaFin,
    total: 0,
    inventariados: 0,
    pendientes: 0,
    porcentaje: 0,
  };

  if (!trimestreDb.trim()) return vacio;

  const por_macro = await obtenerProgresoPorMacroTrimestre(sucId, trimestreDb);
  const { total, inventariados, pendientes, porcentaje } = totalesDesdeProgresoPorMacro(por_macro);

  return {
    trimestre: trimestreDb,
    fecha_inicio: fechaInicio,
    fecha_fin: fechaFin,
    total,
    inventariados,
    pendientes,
    porcentaje,
    por_macro,
  };
}

type OrigenInventarioTrimestre = 'cadena' | 'auditoria';

/** Tipos de control que cuentan como auditoría (alineado con esDiferenciaDeControlAuditoria). */
const TIPOS_AUDITORIA = ['auditoria', 'ocasional_auditoria', 'auditoria_integral', 'auditoria_sorpresa'];

/** Productos distintos en controles cerrados del trimestre, filtrados por origen. */
async function idsProductosInventarioTrimestrePorOrigen(
  fechaInicio: string,
  fechaFin: string,
  opts: { origen: OrigenInventarioTrimestre; soloConDiferencia: boolean; sucId?: number }
): Promise<Set<string>> {
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(fechaInicio, fechaFin);
  const ids = new Set<string>();
  // Las diferencias de productos baratos no cuentan en los informes; lo inventariado sí.
  const excluidos = opts.soloConDiferencia
    ? await productosExcluidosDeMetricasDiferencias()
    : new Set<string>();

  const params: unknown[] = [desdeIso, hastaIso];
  const filtros: string[] = [];
  if (opts.soloConDiferencia) {
    // Sin las diferencias marcadas como no imputables a la sucursal (migración 044).
    filtros.push('d.con_diferencias = 1', 'd.excluida_metricas = false');
  }
  if (opts.sucId != null) {
    params.push(opts.sucId);
    filtros.push(`c.sucursal_id = $${params.length}`);
  }
  if (opts.origen === 'auditoria') {
    params.push(TIPOS_AUDITORIA);
    filtros.push(`(c.origen = 'Auditoria' or c.tipo = any($${params.length}::text[]))`);
  }

  let rows: Array<{ producto_id_sistema: string; origen: string | null; tipo: string | null }>;
  try {
    rows = await query(
      `select distinct d.producto_id_sistema, c.origen, c.tipo
         from controles_inventario_detalle d
         join controles_inventario c on c.id = d.control_id
        where c.estado = 'cerrado' and c.fecha_fin >= $1 and c.fecha_fin <= $2
          ${filtros.map((f) => `and ${f}`).join(' ')}`,
      params
    );
  } catch (e) {
    console.error('idsProductosInventarioTrimestrePorOrigen:', e instanceof Error ? e.message : e);
    return ids;
  }

  for (const row of rows) {
    const esAud = esDiferenciaDeControlAuditoria(row);
    if (opts.origen === 'cadena' && esAud) continue;
    if (opts.origen === 'auditoria' && !esAud) continue;
    const pid = String(row.producto_id_sistema ?? '').trim();
    if (pid && !excluidoDeMetricasDiferencias(excluidos, pid)) ids.add(pid);
  }

  return ids;
}

/** Productos distintos con diferencia de controles de sucursal (excluye auditoría). */
async function idsProductosConDiferenciaInventarioTrimestre(
  fechaInicio: string,
  fechaFin: string,
  sucId?: number
): Promise<Set<string>> {
  return idsProductosInventarioTrimestrePorOrigen(fechaInicio, fechaFin, {
    origen: 'cadena',
    soloConDiferencia: true,
    sucId,
  });
}

/** Productos distintos con diferencia en controles cerrados dentro del período. */
export async function contarProductosConDiferenciaInventarioTrimestre(
  sucId: number,
  fechaInicio: string,
  fechaFin: string
): Promise<number> {
  const ids = await idsProductosConDiferenciaInventarioTrimestre(
    fechaInicio,
    fechaFin,
    sucId
  );
  return ids.size;
}

/** Productos distintos con diferencia en el período (todas las sucursales, sin duplicar entre sucursales). */
export async function contarProductosConDiferenciaInventarioTrimestreGlobal(
  fechaInicio: string,
  fechaFin: string
): Promise<number> {
  const ids = await idsProductosConDiferenciaInventarioTrimestre(fechaInicio, fechaFin);
  return ids.size;
}

/** Productos distintos inventariados en controles de auditoría (cerrados en el período). */
export async function contarProductosInventariadosAuditoriaTrimestreGlobal(
  fechaInicio: string,
  fechaFin: string
): Promise<number> {
  const ids = await idsProductosInventarioTrimestrePorOrigen(fechaInicio, fechaFin, {
    origen: 'auditoria',
    soloConDiferencia: false,
  });
  return ids.size;
}

/** Productos distintos con diferencia en controles de auditoría (cerrados en el período). */
export async function contarProductosConDiferenciaAuditoriaTrimestreGlobal(
  fechaInicio: string,
  fechaFin: string
): Promise<number> {
  const ids = await idsProductosInventarioTrimestrePorOrigen(fechaInicio, fechaFin, {
    origen: 'auditoria',
    soloConDiferencia: true,
  });
  return ids.size;
}

/** Productos distintos cargados en controles de vencimiento (fecha_registro en el período). */
export async function contarProductosCargadosVencimientosTrimestre(
  sucId: number,
  fechaInicio: string,
  fechaFin: string
): Promise<number> {
  const { desdeIso, hastaIso } = rangoIsoRegistroTrimestre(fechaInicio, fechaFin);

  try {
    const fila = await queryOne<{ n: number }>(
      `select count(distinct nullif(trim(d.producto_id_sistema), '')) as n
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where c.sucursal_id = $1 and d.fecha_registro >= $2 and d.fecha_registro <= $3
          and d.eliminado = 0`,
      [sucId, desdeIso, hastaIso]
    );
    return Number(fila?.n ?? 0);
  } catch {
    return 0;
  }
}

type DetalleVencidoPendienteRow = {
  id: string;
  producto_id_sistema: string;
  fecha_vencimiento?: string | null;
  cantidad?: number | null;
  vendido?: number | null;
};

function ymdFechaVencimiento(fv: string | null | undefined): string {
  return String(fv ?? '').slice(0, 10);
}

/** Ya venció en calendario (fecha_vencimiento YYYY-MM-DD &lt; hoy). */
function esFechaVencida(fv: string | null | undefined, hoyYmd: string): boolean {
  const ymd = ymdFechaVencimiento(fv);
  return Boolean(ymd && ymd < hoyYmd);
}

/**
 * Saldo pendiente de liquidar: cantidad en BD ya descuenta ventas parciales.
 * No usar devuelto=0: muchas líneas quedan devuelto=1 con stock aún cargado.
 */
function saldoPendienteVencido(row: DetalleVencidoPendienteRow): number {
  if (Number(row.vendido ?? 0) === 1) return 0;
  const cant = Number(row.cantidad ?? 0);
  if (!Number.isFinite(cant) || cant <= 0) return 0;
  return cant;
}

async function listarDetallesVencidosExpirados(
  hoyYmd: string,
  sucId?: number
): Promise<DetalleVencidoPendienteRow[]> {
  try {
    return await query<DetalleVencidoPendienteRow>(
      `select d.id, d.producto_id_sistema, d.fecha_vencimiento, d.cantidad, d.vendido
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where d.fecha_vencimiento < $1 and d.eliminado = 0
          ${sucId != null ? 'and c.sucursal_id = $2' : ''}
        order by d.fecha_vencimiento desc`,
      sucId != null ? [hoyYmd, sucId] : [hoyYmd]
    );
  } catch (e) {
    console.error('listarDetallesVencidosExpirados:', e instanceof Error ? e.message : e);
    return [];
  }
}

export interface MetricasVencidosStock {
  /** Productos distintos con saldo pendiente (mismo criterio que KPI vencidos con saldo). */
  productos_con_saldo: number;
  /** Unidades vendidas registradas en vencimientos_detalle_ventas (líneas con venc. &lt; hoy). */
  unidades_vendidas: number;
}

async function acumularMetricasVencidosDesdeFilas(
  rows: DetalleVencidoPendienteRow[],
  hoyYmd: string
): Promise<MetricasVencidosStock> {
  const conSaldo = new Set<string>();
  const idsVencidos: string[] = [];

  for (const row of rows) {
    if (!esFechaVencida(row.fecha_vencimiento, hoyYmd)) continue;
    const pid = String(row.producto_id_sistema ?? '').trim();
    if (!pid) continue;
    const detalleId = String(row.id ?? '').trim();
    if (detalleId) idsVencidos.push(detalleId);
    if (saldoPendienteVencido(row) > 0) conSaldo.add(pid);
  }

  const ventasMap = await sumarCantidadVendidaPorDetalle(idsVencidos);
  let unidades = 0;
  for (const q of ventasMap.values()) {
    if (Number.isFinite(q) && q > 0) unidades += q;
  }

  return {
    productos_con_saldo: conSaldo.size,
    unidades_vendidas: Math.max(0, Math.round(unidades)),
  };
}

export async function obtenerMetricasVencidosStock(
  sucId: number,
  hoyYmd: string
): Promise<MetricasVencidosStock> {
  const rows = await listarDetallesVencidosExpirados(hoyYmd, sucId);
  return acumularMetricasVencidosDesdeFilas(rows, hoyYmd);
}

export async function obtenerMetricasVencidosStockGlobal(
  hoyYmd: string
): Promise<MetricasVencidosStock> {
  const rows = await listarDetallesVencidosExpirados(hoyYmd);
  return acumularMetricasVencidosDesdeFilas(rows, hoyYmd);
}

/**
 * Productos distintos con stock vencido pendiente: fecha_vencimiento &lt; hoy, no eliminado,
 * saldo &gt; 0 y no vendido del todo (ventas parciales con cantidad restante cuentan).
 */
export async function contarProductosVencidosEnTrimestre(
  sucId: number,
  _fechaInicio: string,
  _fechaFin: string,
  hoyYmd: string
): Promise<number> {
  return contarProductosVencidosPendientes(sucId, hoyYmd);
}

export async function contarProductosVencidosPendientes(
  sucId: number,
  hoyYmd: string
): Promise<number> {
  const m = await obtenerMetricasVencidosStock(sucId, hoyYmd);
  return m.productos_con_saldo;
}

/** Productos distintos con stock vencido pendiente (todas las sucursales). */
export async function contarProductosVencidosEnTrimestreGlobal(
  _fechaInicio: string,
  _fechaFin: string,
  hoyYmd: string
): Promise<number> {
  const m = await obtenerMetricasVencidosStockGlobal(hoyYmd);
  return m.productos_con_saldo;
}

export async function contarUnidadesVencidosVendidosEnTrimestre(
  sucId: number,
  _fechaInicio: string,
  _fechaFin: string,
  hoyYmd: string
): Promise<number> {
  const m = await obtenerMetricasVencidosStock(sucId, hoyYmd);
  return m.unidades_vendidas;
}

export async function contarUnidadesVencidosVendidosEnTrimestreGlobal(
  _fechaInicio: string,
  _fechaFin: string,
  hoyYmd: string
): Promise<number> {
  const m = await obtenerMetricasVencidosStockGlobal(hoyYmd);
  return m.unidades_vendidas;
}

export function sumarCantidadDetalle(
  rows: Array<{ cantidad?: number | null }> | null | undefined
): number {
  return Math.max(
    0,
    Math.round(
      (rows ?? []).reduce((acc, r) => acc + Number(r.cantidad ?? 0), 0)
    )
  );
}

/**
 * Una consulta por sucursal: por vencer hasta fin de trimestre y rangos exclusivos por días hasta
 * fecha_vencimiento (calendario, comparado con fecha de hoy).
 */
export async function contarVentanasPorVencerEnTrimestre(
  sucId: number,
  hoyVen: string,
  fechaFinTrimestre: string
): Promise<VentanasPorVencerTrimestre> {
  const vacio: VentanasPorVencerTrimestre = {
    total_trimestre: 0,
    por_vencer_primeros_30: 0,
    por_vencer_31_a_60: 0,
    por_vencer_61_a_90: 0,
  };
  if (!fechaFinTrimestre || fechaFinTrimestre < hoyVen) return vacio;

  let rows: Array<{ cantidad?: number | null; fecha_vencimiento?: string }>;
  try {
    rows = await query(
      `select d.cantidad, d.fecha_vencimiento
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where c.sucursal_id = $1 and d.fecha_vencimiento >= $2 and d.fecha_vencimiento <= $3
          and d.devuelto = 0 and d.eliminado = 0`,
      [sucId, hoyVen, fechaFinTrimestre]
    );
  } catch {
    return vacio;
  }

  const limPrimer30 = menorYmd(fechaFinTrimestre, ymdAddDays(hoyVen, 30));
  const lim60 = menorYmd(fechaFinTrimestre, ymdAddDays(hoyVen, 60));
  const lim90 = menorYmd(fechaFinTrimestre, ymdAddDays(hoyVen, 90));

  const inicioBand60 = ymdAddDays(hoyVen, 31);
  const inicioBand90 = ymdAddDays(hoyVen, 61);

  for (const r of rows) {
    const fv = String(r.fecha_vencimiento ?? '').slice(0, 10);
    if (!fv) continue;
    const q = Number(r.cantidad ?? 0);
    if (!Number.isFinite(q) || q <= 0) continue;

    vacio.total_trimestre += q;

    if (fv <= limPrimer30) vacio.por_vencer_primeros_30 += q;
    else if (fv >= inicioBand60 && fv <= lim60) vacio.por_vencer_31_a_60 += q;
    else if (fv >= inicioBand90 && fv <= lim90) vacio.por_vencer_61_a_90 += q;
  }

  return vacio;
}

/** Unidades por vencer desde hoy hasta el fin del trimestre vigente (suma bandas + resto). */
export async function contarPorVencerEnTrimestre(
  sucId: number,
  hoyVen: string,
  fechaFinTrimestre: string
): Promise<number> {
  const r = await contarVentanasPorVencerEnTrimestre(sucId, hoyVen, fechaFinTrimestre);
  return r.total_trimestre;
}

/**
 * Stock vencido aún cargado en controles (ventana atrás desde
 * fecha_vencimiento, sin vendidos ni devueltos).
 */
export async function contarUnidadesVencidosStock(
  sucId: number,
  hoyVen: string,
  diasAtras: number = VENCIDOS_VENTANA_DIAS_ATRAS
): Promise<number> {
  const desde = ymdAddDays(hoyVen, -Math.max(0, diasAtras));

  try {
    const fila = await queryOne<{ total: number }>(
      `select coalesce(sum(d.cantidad), 0) as total
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where c.sucursal_id = $1 and d.fecha_vencimiento >= $2 and d.fecha_vencimiento < $3
          and d.vendido = 0 and d.devuelto = 0 and d.eliminado = 0`,
      [sucId, desde, hoyVen]
    );
    return Math.max(0, Math.round(Number(fila?.total ?? 0)));
  } catch {
    return 0;
  }
}
