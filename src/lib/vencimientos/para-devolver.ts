import { ymdAddDays } from '@/lib/utils';
import { macroVencimientosDesdeCategoriaStock } from '@/lib/inventario/categoria-stock';
import {
  esProductoOtcPadron,
  macroBultoParaProducto,
  macroDesdePadronCompleto,
  type MedicamentoDrogueriaMeta,
  type PadronProductoResumen,
} from '@/lib/vencimientos-drogueria-lab';

export type MacroParaDevolver = 'FARMA' | 'BIENESTAR' | 'PSICOTROPICOS';

/** BIENESTAR: entra en la lista 10 días antes de vencer. */
export const DIAS_VENTANA_BIENESTAR = 10;

/** FARMA / PSICOTROPICOS: entran en la lista 40 días antes de vencer. */
export const DIAS_VENTANA_FARMA_PSICO = 40;

/** Subrubros que aplican reglas de devolución FARMA aunque el padrón diga otra macro. */
export const IDSUBRUBROS_REGLA_DEVOLUCION_FARMA = new Set([28]);

export function macroEfectivaParaDevolver(
  catPadron: MacroParaDevolver | null,
  idsubrubro: number | null | undefined
): MacroParaDevolver | null {
  const id = idsubrubro != null && Number.isFinite(Number(idsubrubro)) ? Number(idsubrubro) : null;
  if (id != null && IDSUBRUBROS_REGLA_DEVOLUCION_FARMA.has(id)) return 'FARMA';
  return catPadron;
}

export type MesAnio = { year: number; month: number };

export function mesAnioDesdeYmd(fechaYmd: string): MesAnio | null {
  const [y, m] = String(fechaYmd ?? '').slice(0, 10).split('-').map((n) => parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return null;
  return { year: y, month: m };
}

/** Días calendario entre dos YYYY-MM-DD (hasta − desde). */
export function diasEntreYmd(desdeYmd: string, hastaYmd: string): number {
  const parse = (s: string) => {
    const [y, m, d] = String(s ?? '').slice(0, 10).split('-').map((n) => parseInt(n, 10));
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return NaN;
    return Date.UTC(y, m - 1, d);
  };
  const desde = parse(desdeYmd);
  const hasta = parse(hastaYmd);
  if (!Number.isFinite(desde) || !Number.isFinite(hasta)) return NaN;
  return Math.ceil((hasta - desde) / 86400000);
}

export function mesSiguiente(year: number, month: number): MesAnio {
  if (month >= 12) return { year: year + 1, month: 1 };
  return { year, month: month + 1 };
}

export function mesAnterior(year: number, month: number): MesAnio {
  if (month <= 1) return { year: year - 1, month: 12 };
  return { year, month: month - 1 };
}

function mesAnteriorN(year: number, month: number, n: number): MesAnio {
  let y = year;
  let m = month;
  for (let i = 0; i < n; i++) {
    const prev = mesAnterior(y, m);
    y = prev.year;
    m = prev.month;
  }
  return { year: y, month: m };
}

/** Primer día del mes (YYYY-MM-DD). */
export function primerDiaMes(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/** Último día del mes (YYYY-MM-DD). */
export function ultimoDiaMes(year: number, month: number): string {
  const siguiente = mesSiguiente(year, month);
  const ultimo = ymdAddDays(primerDiaMes(siguiente.year, siguiente.month), -1);
  return ultimo;
}

/**
 * ¿Entra en la lista para devolver? Desde `dias` días antes del vencimiento (ese día incluido)
 * y, si ya venció y sigue pendiente, también.
 */
function entraConVentanaDias(fechaVencYmd: string, hoyYmd: string, dias: number): boolean {
  const fv = String(fechaVencYmd ?? '').trim().slice(0, 10);
  const hoy = String(hoyYmd ?? '').trim().slice(0, 10);
  const diasHastaVencer = diasEntreYmd(hoy, fv);
  if (!Number.isFinite(diasHastaVencer)) return false;
  return diasHastaVencer <= dias;
}

/** BIENESTAR: 10 días antes de vencer (o ya vencido y pendiente). */
export function entraEnListaParaDevolverBienestar(fechaVencYmd: string, hoyYmd: string): boolean {
  return entraConVentanaDias(fechaVencYmd, hoyYmd, DIAS_VENTANA_BIENESTAR);
}

/** FARMA / PSICOTROPICOS: 40 días antes de vencer (o ya vencido y pendiente). */
export function entraEnListaParaDevolverFarma(fechaVencYmd: string, hoyYmd: string): boolean {
  return entraConVentanaDias(fechaVencYmd, hoyYmd, DIAS_VENTANA_FARMA_PSICO);
}

export function entraEnListaParaDevolverConMacro(
  catEfectiva: MacroParaDevolver | null,
  fechaVencYmd: string,
  hoyYmd: string
): boolean {
  const fv = String(fechaVencYmd ?? '').trim().slice(0, 10);
  if (!fv || !catEfectiva) return false;
  if (catEfectiva === 'BIENESTAR') return entraEnListaParaDevolverBienestar(fv, hoyYmd);
  if (catEfectiva === 'FARMA' || catEfectiva === 'PSICOTROPICOS') {
    return entraEnListaParaDevolverFarma(fv, hoyYmd);
  }
  return false;
}

/**
 * Macro para reglas de devolución. Manda `categoriastock` del padrón (el mismo cuadro que la base
 * de inventario: ETICOS → Farma, MAQUILLAJE → Bienestar, etc., salvo nutrición y nutrición
 * deportiva, que acá son Bienestar). Si el producto no tiene una
 * categoría de stock reconocida, se sigue con el criterio anterior: padrón → control →
 * psicofármaco → FARMA por defecto, con el override por idsubrubro (ej. 28).
 */
export function macroParaReglaDevolucion(
  padron: PadronProductoResumen | undefined,
  medicamentoMeta: MedicamentoDrogueriaMeta | undefined,
  nombrePsicoPorId: Map<string, string>,
  idsubrubro?: number | null,
  controlCategoriaMacro?: string | null
): MacroParaDevolver | null {
  const porStock = macroVencimientosDesdeCategoriaStock(padron?.categoriastock);
  if (porStock === 'Farma') return 'FARMA';
  if (porStock === 'Bienestar') return 'BIENESTAR';
  if (porStock === 'Psicotropicos') return 'PSICOTROPICOS';

  if (esProductoOtcPadron(padron)) {
    return macroEfectivaParaDevolver('FARMA', idsubrubro);
  }
  let cat = macroDesdePadronCompleto(padron, controlCategoriaMacro);
  if (!cat) cat = macroBultoParaProducto(padron, medicamentoMeta, nombrePsicoPorId);
  if (!cat) cat = 'FARMA';
  return macroEfectivaParaDevolver(cat, idsubrubro);
}

export function entraEnListaParaDevolver(
  cat: MacroParaDevolver | null,
  fechaVencYmd: string,
  hoyYmd: string,
  idsubrubro?: number | null
): boolean {
  const catEfectiva = macroEfectivaParaDevolver(cat, idsubrubro);
  return entraEnListaParaDevolverConMacro(catEfectiva, fechaVencYmd, hoyYmd);
}

/** Rango de fechas de vencimiento a traer de BD: atrasados (18 meses) hasta la ventana más larga. */
export function rangoFechasVencimientoQuery(hoyYmd: string): { desde: string; hasta: string } {
  const hasta = ymdAddDays(hoyYmd, Math.max(DIAS_VENTANA_FARMA_PSICO, DIAS_VENTANA_BIENESTAR));
  const h = mesAnioDesdeYmd(hoyYmd);
  if (!h) return { desde: hoyYmd, hasta };
  const lookback = mesAnteriorN(h.year, h.month, 18);
  return { desde: primerDiaMes(lookback.year, lookback.month), hasta };
}
