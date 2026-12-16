import { getPadronPool } from '@/lib/padron-final-db';
import {
  normalizarColumnaCompra,
  type DrogueriaCompra,
} from '@/lib/padron/compra-droguerias';

/**
 * Códigos de droguería para `padron_final.compra_exclusiva`, leídos de
 * `public.droguerias_codigo_compra` (base de Abastecimiento; se administran allá, en Parámetros
 * droguerías). Se releen cada minuto.
 */
const TTL_MS = 60_000;
let cache: { at: number; data: DrogueriaCompra[] } | null = null;

export async function leerDrogueriasCompra(): Promise<DrogueriaCompra[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;
  const { rows } = await getPadronPool().query<{ nombre: string; codigo: string; alias: string[] | null }>(
    'select nombre, codigo, alias from public.droguerias_codigo_compra order by nombre'
  );
  const data = rows.map((r) => ({
    nombre: String(r.nombre ?? '').trim(),
    codigo: String(r.codigo ?? '').trim().toUpperCase(),
    alias: (r.alias ?? []).map((a) => String(a).trim()).filter(Boolean),
  }));
  cache = { at: Date.now(), data };
  return data;
}

/** Error de un dato cargado por el usuario (responde 400, no 500). */
export class PadronDatoInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PadronDatoInvalidoError';
  }
}

/**
 * true si el error es de un dato inválido: validación propia o rechazo de un CHECK / trigger de
 * la base (SQLSTATE 23514, el que usa la validación de compra de padron_final).
 */
export function esErrorDatoInvalidoPadron(e: unknown): boolean {
  if (e instanceof PadronDatoInvalidoError) return true;
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === '23514';
}

/**
 * Normaliza en el lugar los valores de `centralizado` / `compra_exclusiva` de una escritura
 * (columnas y valores en paralelo). Lanza PadronDatoInvalidoError si alguno no es válido.
 */
export async function normalizarColumnasCompra(cols: string[], values: unknown[]): Promise<void> {
  if (!cols.some((c) => normalizarColumnaCompra(c, '', []) !== null)) return;
  const droguerias = await leerDrogueriasCompra();
  cols.forEach((c, i) => {
    const r = normalizarColumnaCompra(c, values[i], droguerias);
    if (!r) return;
    if (!r.ok) throw new PadronDatoInvalidoError(r.error);
    values[i] = r.valor;
  });
}
