/**
 * Cuánto hay que inventariar por día en cada sucursal y categoría macro.
 *
 * Es el total de la categoría repartido entre los días hábiles del trimestre. Los
 * psicotrópicos se multiplican por las vueltas configuradas para la sucursal
 * (`sucursales.vueltas_psicos`), que es lo que la app usa para medir el progreso.
 * «Sin padrón» tiene un mínimo de 50 por día.
 */

import { query } from '@/lib/db/app-db';
import { contarDiasHabiles } from '@/lib/fechas/feriados-argentina';
import { normalizarVueltasPsicos, VUELTAS_PSICOS_DEFAULT } from '@/lib/inventario/vueltas-psicos-sucursal';
import type { CategoriaMacro } from '@/lib/inventario/generar-base/padron';

/** Cantidad diaria mínima de «Sin padrón» (ver construirCantidadInventario). */
export const CANTIDAD_DIARIA_MINIMA_SIN_PADRON = 50;

export interface FilaCantidadInventario {
  idSucursal: number;
  categoriaMacro: string;
  trimestre: string;
  cantidadTotal: number;
  cantidadDiaria: number;
  dias: number;
}

export interface EntradaCantidad {
  idsucursal: number;
  categoriamacro: CategoriaMacro;
}

/** Vueltas de psicotrópicos por sucursal, desde la configuración de la app. */
export async function leerVueltasPsicos(
  sucursales: number[]
): Promise<Map<number, number>> {
  const vueltas = new Map<number, number>();
  if (sucursales.length === 0) return vueltas;

  let data: Array<{ sucursal: number; vueltas_psicos: unknown }>;
  try {
    data = await query('select sucursal, vueltas_psicos from sucursales where sucursal = any($1::int[])', [
      sucursales,
    ]);
  } catch (e) {
    console.warn('leerVueltasPsicos:', e instanceof Error ? e.message : e);
    for (const s of sucursales) vueltas.set(s, VUELTAS_PSICOS_DEFAULT);
    return vueltas;
  }

  for (const s of sucursales) vueltas.set(s, VUELTAS_PSICOS_DEFAULT);
  for (const row of data) {
    vueltas.set(Number(row.sucursal), normalizarVueltasPsicos(row.vueltas_psicos));
  }

  return vueltas;
}

export function construirCantidadInventario(opts: {
  entradas: EntradaCantidad[];
  trimestre: string;
  fechaInicio: string;
  fechaFin: string;
  /** Sucursal → vueltas de psicotrópicos. Sin entrada, no se multiplica. */
  vueltasPsicos: Map<number, number>;
}): FilaCantidadInventario[] {
  const { entradas, trimestre, fechaInicio, fechaFin, vueltasPsicos } = opts;

  const dias = contarDiasHabiles(fechaInicio, fechaFin);
  if (dias <= 0) {
    throw new Error(`El trimestre ${trimestre} no tiene días hábiles (${fechaInicio} a ${fechaFin}).`);
  }

  const totales = new Map<string, { idSucursal: number; categoriaMacro: string; total: number }>();

  for (const e of entradas) {
    const clave = `${e.idsucursal}|${e.categoriamacro}`;
    const actual = totales.get(clave);
    if (actual) actual.total += 1;
    else
      totales.set(clave, {
        idSucursal: e.idsucursal,
        categoriaMacro: e.categoriamacro,
        total: 1,
      });
  }

  const filas: FilaCantidadInventario[] = [];

  for (const { idSucursal, categoriaMacro, total } of totales.values()) {
    let cantidadDiaria = Math.ceil(total / dias);

    if (categoriaMacro === 'Psicotropicos') {
      const vueltas = vueltasPsicos.get(idSucursal);
      if (vueltas && vueltas > 1) cantidadDiaria = Math.ceil(cantidadDiaria * vueltas);
    }

    // «Sin padrón» se habilita recién cuando la sucursal terminó el resto de la base, casi a fin
    // de trimestre: repartida en todos los días hábiles daría 2 o 3 por día. Se abre de a 50.
    if (categoriaMacro === 'Sin padron') {
      cantidadDiaria = Math.max(cantidadDiaria, CANTIDAD_DIARIA_MINIMA_SIN_PADRON);
    }

    filas.push({
      idSucursal,
      categoriaMacro,
      trimestre,
      cantidadTotal: total,
      cantidadDiaria,
      dias,
    });
  }

  filas.sort((a, b) =>
    a.idSucursal !== b.idSucursal
      ? a.idSucursal - b.idSucursal
      : a.categoriaMacro.localeCompare(b.categoriaMacro, 'es')
  );

  return filas;
}
