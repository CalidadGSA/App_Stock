import { query } from '@/lib/db/app-db';
import { rangoFechasArgentinaIso } from '@/lib/utils';

export type Cuatrimestre = 1 | 2 | 3 | 4;

export interface PeriodoTrimestreCalendario {
  anio: number;
  cuatrimestre: Cuatrimestre;
  fecha_inicio: string;
  fecha_fin: string;
  etiqueta: string;
}

export interface TrimestreDbOpcion {
  trimestre: string;
  fecha_inicio: string;
  fecha_fin: string;
  anio: number;
  cuatrimestre: Cuatrimestre;
}

export function rangoCalendarioCuatrimestre(
  anio: number,
  cuatrimestre: Cuatrimestre
): { fecha_inicio: string; fecha_fin: string } {
  const mesInicio = (cuatrimestre - 1) * 3 + 1;
  const mesFin = cuatrimestre * 3;
  const fecha_inicio = `${anio}-${String(mesInicio).padStart(2, '0')}-01`;
  const ultimoDia = new Date(anio, mesFin, 0).getDate();
  const fecha_fin = `${anio}-${String(mesFin).padStart(2, '0')}-${String(ultimoDia).padStart(2, '0')}`;
  return { fecha_inicio, fecha_fin };
}

export function etiquetaCuatrimestre(anio: number, cuatrimestre: Cuatrimestre): string {
  return `${cuatrimestre}° trimestre ${anio}`;
}

export function inferirCuatrimestreDesdeYmd(ymd: string): { anio: number; cuatrimestre: Cuatrimestre } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd ?? '').trim());
  if (!m) return null;
  const anio = Number(m[1]);
  const mes = Number(m[2]);
  if (!Number.isFinite(anio) || mes < 1 || mes > 12) return null;
  const cuatrimestre = (Math.ceil(mes / 3) || 1) as Cuatrimestre;
  return { anio, cuatrimestre };
}

export function cuatrimestreActualDesdeHoy(hoyYmd: string): PeriodoTrimestreCalendario {
  const inf = inferirCuatrimestreDesdeYmd(hoyYmd);
  const anio = inf?.anio ?? new Date().getFullYear();
  const cuatrimestre = inf?.cuatrimestre ?? 1;
  const { fecha_inicio, fecha_fin } = rangoCalendarioCuatrimestre(anio, cuatrimestre);
  return {
    anio,
    cuatrimestre,
    fecha_inicio,
    fecha_fin,
    etiqueta: etiquetaCuatrimestre(anio, cuatrimestre),
  };
}

export function parseCuatrimestreQuery(value: string | null): Cuatrimestre | null {
  const n = parseInt(String(value ?? ''), 10);
  if (n >= 1 && n <= 4) return n as Cuatrimestre;
  return null;
}

export function parseAnioQuery(value: string | null): number | null {
  const n = parseInt(String(value ?? ''), 10);
  if (Number.isFinite(n) && n >= 2000 && n <= 2100) return n;
  return null;
}

function solapanRangos(iniA: string, finA: string, iniB: string, finB: string): boolean {
  return iniA <= finB && finA >= iniB;
}

function midpointYmd(ini: string, fin: string): string {
  const parse = (ymd: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
    if (!m) return NaN;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };
  const a = parse(ini);
  const b = parse(fin);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return ini;
  const mid = new Date((a + b) / 2);
  const y = mid.getUTCFullYear();
  const mo = String(mid.getUTCMonth() + 1).padStart(2, '0');
  const d = String(mid.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

/** Lista trimestres distintos en base_productos con fechas agregadas. */
export async function listarTrimestresEnBase(): Promise<TrimestreDbOpcion[]> {
  const mapa = new Map<string, { ini: string; fin: string }>();

  try {
    const rows = await query<{ trimestre: string; ini: string; fin: string }>(
      `select trimestre, min(fechainicio) as ini, max(fechafin) as fin
         from base_productos
        group by trimestre`
    );
    for (const r of rows) {
      const trim = String(r.trimestre ?? '').trim();
      const ini = String(r.ini ?? '').slice(0, 10);
      const fin = String(r.fin ?? '').slice(0, 10);
      if (trim && ini && fin) mapa.set(trim, { ini, fin });
    }
  } catch (e) {
    console.error('listarTrimestresEnBase:', e instanceof Error ? e.message : e);
  }

  const opciones: TrimestreDbOpcion[] = [];
  for (const [trimestre, { ini, fin }] of mapa) {
    // Preferir el punto medio del rango: un fechainicio el 31/03 no debe
    // clasificar un Q2 como Q1.
    const inf =
      inferirCuatrimestreDesdeYmd(midpointYmd(ini, fin)) ??
      inferirCuatrimestreDesdeYmd(ini) ??
      inferirCuatrimestreDesdeYmd(fin);
    if (!inf) continue;
    opciones.push({
      trimestre,
      fecha_inicio: ini,
      fecha_fin: fin,
      anio: inf.anio,
      cuatrimestre: inf.cuatrimestre,
    });
  }

  opciones.sort((a, b) => {
    if (a.anio !== b.anio) return b.anio - a.anio;
    return b.cuatrimestre - a.cuatrimestre;
  });

  return opciones;
}

/**
 * Resuelve el período pedido por el usuario (año + trimestre calendario).
 * Las fechas del informe SIEMPRE son las del calendario; la etiqueta de BD
 * solo sirve para matchear base_productos / progreso.
 */
export async function resolverTrimestreDbPorCalendario(
  anio: number,
  cuatrimestre: Cuatrimestre
): Promise<TrimestreDbOpcion | null> {
  const cal = rangoCalendarioCuatrimestre(anio, cuatrimestre);
  const opciones = await listarTrimestresEnBase();

  const exactos = opciones.filter(
    (o) => o.anio === anio && o.cuatrimestre === cuatrimestre
  );

  let label = exactos[0]?.trimestre;

  if (!label) {
    const porMitad = opciones.filter((o) => {
      const mid = midpointYmd(o.fecha_inicio, o.fecha_fin);
      return mid >= cal.fecha_inicio && mid <= cal.fecha_fin;
    });
    label = porMitad[0]?.trimestre;
  }

  if (!label) {
    const solapan = opciones.filter((o) =>
      solapanRangos(o.fecha_inicio, o.fecha_fin, cal.fecha_inicio, cal.fecha_fin)
    );
    label = solapan[0]?.trimestre;
  }

  return {
    trimestre: label ?? etiquetaCuatrimestre(anio, cuatrimestre),
    fecha_inicio: cal.fecha_inicio,
    fecha_fin: cal.fecha_fin,
    anio,
    cuatrimestre,
  };
}

/** Trimestre vigente según hoy (fechainicio <= hoy <= fechafin en base_productos). */
export async function resolverTrimestreVigente(
  hoyYmd: string
): Promise<TrimestreDbOpcion | null> {
  const opciones = await listarTrimestresEnBase();
  const vigente = opciones.find(
    (o) => o.fecha_inicio <= hoyYmd && o.fecha_fin >= hoyYmd
  );
  if (vigente) return vigente;

  const actual = cuatrimestreActualDesdeHoy(hoyYmd);
  return resolverTrimestreDbPorCalendario(actual.anio, actual.cuatrimestre);
}

export function rangoIsoRegistroTrimestre(fechaInicio: string, fechaFin: string) {
  return rangoFechasArgentinaIso(fechaInicio, fechaFin);
}

/** Fecha de corte para “vencido” y ventanas por vencer al visualizar un período. */
export function fechaCorteResumenTrimestre(
  hoyYmd: string,
  fechaInicio: string,
  fechaFin: string
): string {
  if (hoyYmd < fechaInicio) return fechaInicio;
  if (hoyYmd > fechaFin) return fechaFin;
  return hoyYmd;
}
