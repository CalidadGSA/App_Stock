import { queryOne } from '@/lib/db/app-db';

export const OPERADOR_FUENTE_ONZE = 'onze';
export const OPERADOR_FUENTE_QUANTIO = 'quantio';

/** Sucursal droguería central en Supabase (Quantio). */
export const SUCURSAL_ID_DROGUERIA = 13;

/** Desplazamiento de IDs para no colisionar con operadores Onze. */
export const QUANTIO_OPERADOR_ID_OFFSET = 10_000_000;

export function idOperadorQuantioDesdeLegacy(idUsuario: number): number {
  return QUANTIO_OPERADOR_ID_OFFSET + Number(idUsuario);
}

export function idUsuarioQuantioDesdeOperador(idOperador: number): number | null {
  const n = Number(idOperador);
  if (!Number.isFinite(n) || n < QUANTIO_OPERADOR_ID_OFFSET) return null;
  return n - QUANTIO_OPERADOR_ID_OFFSET;
}

export function esSucursalDrogueriaPorId(sucursalId: number): boolean {
  return Number(sucursalId) === SUCURSAL_ID_DROGUERIA;
}

export async function esSucursalDrogueria(sucursalId: number): Promise<boolean> {
  if (!Number.isFinite(sucursalId)) return false;
  if (esSucursalDrogueriaPorId(sucursalId)) return true;

  try {
    const row = await queryOne<{ es_drogueria: boolean | null }>(
      'select es_drogueria from sucursales where sucursal = $1',
      [sucursalId]
    );
    return Boolean(row?.es_drogueria);
  } catch (e) {
    console.warn('esSucursalDrogueria:', e instanceof Error ? e.message : e, { sucursalId });
    return false;
  }
}

export function fuenteOperadorParaSucursal(esDrogueria: boolean): string {
  return esDrogueria ? OPERADOR_FUENTE_QUANTIO : OPERADOR_FUENTE_ONZE;
}
