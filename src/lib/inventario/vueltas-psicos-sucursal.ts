import { queryOne } from '@/lib/db/app-db';

/** Vueltas de psicotrópicos por trimestre cuando la sucursal no tiene valor configurado. */
export const VUELTAS_PSICOS_DEFAULT = 4;

/** Seed inicial por sucursal (sucursal_id → vueltas). */
export const VUELTAS_PSICOS_POR_SUCURSAL: Readonly<Record<number, number>> = {
  1: 3,
  2: 5,
  3: 4,
  4: 3,
  5: 4,
  6: 4,
  7: 4,
  8: 3,
  11: 4,
  12: 4,
  16: 4,
  17: 4,
  19: 5,
  20: 4,
  21: 3,
};

export function normalizarVueltasPsicos(valor: unknown): number {
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 1) return VUELTAS_PSICOS_DEFAULT;
  return Math.floor(n);
}

export async function leerVueltasPsicosSucursal(sucursalId: number): Promise<number> {
  let raw: number | null | undefined;
  try {
    const fila = await queryOne<{ vueltas_psicos: number | null }>(
      'select vueltas_psicos from sucursales where sucursal = $1',
      [sucursalId]
    );
    raw = fila?.vueltas_psicos;
  } catch (e) {
    console.warn('leerVueltasPsicosSucursal:', e instanceof Error ? e.message : e, { sucursalId });
    raw = null;
  }
  if (raw == null) {
    return VUELTAS_PSICOS_POR_SUCURSAL[sucursalId] ?? VUELTAS_PSICOS_DEFAULT;
  }
  return normalizarVueltasPsicos(raw);
}

export type SumaVecesPsicotropicos = {
  cantidadProductos: number;
  sumaVecesInventariado: number;
};

/** Suma vecesinventariado de todos los PSICOTROPICOS del trimestre en base_productos. */
export async function sumarVecesInventariadoPsicotropicos(
  sucursalId: number,
  trimestreDb: string
): Promise<SumaVecesPsicotropicos> {
  try {
    const fila = await queryOne<{ cantidad: number; suma: number }>(
      `select count(*) as cantidad, coalesce(sum(greatest(vecesinventariado, 0)), 0) as suma
         from base_productos
        where idsucursal = $1 and trimestre = $2 and categoriamacro ilike 'PSICOTROPICOS'`,
      [sucursalId, trimestreDb]
    );
    return {
      cantidadProductos: Number(fila?.cantidad ?? 0),
      sumaVecesInventariado: Number(fila?.suma ?? 0),
    };
  } catch (e) {
    console.error('sumarVecesInventariadoPsicotropicos:', e instanceof Error ? e.message : e);
    return { cantidadProductos: 0, sumaVecesInventariado: 0 };
  }
}

export function calcularProgresoPsicotropicos(
  cantidadProductos: number,
  sumaVecesInventariado: number,
  vueltasPsicos: number
): { total: number; inventariados: number; pendientes: number; porcentaje: number } {
  const vueltas = normalizarVueltasPsicos(vueltasPsicos);
  const total = cantidadProductos * vueltas;
  const inventariados = sumaVecesInventariado;
  const pendientes = Math.max(0, total - sumaVecesInventariado);
  const porcentaje =
    total > 0 ? Math.min(100, Math.round((sumaVecesInventariado / total) * 100)) : 0;
  return { total, inventariados, pendientes, porcentaje };
}
