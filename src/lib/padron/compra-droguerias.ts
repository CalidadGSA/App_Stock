/**
 * Columnas de compra de `padron_final` (vigentes desde el 09/12/2026, las define la app de
 * Abastecimiento):
 *
 *  - `centralizado`: `S` se compra por la app de Abastecimiento (por defecto) · `N` no.
 *  - `compra_exclusiva`: `TODAS` (por defecto) o códigos de droguería separados por coma.
 *
 * La base las valida con el trigger `trg_padron_final_validar_compra` y guarda siempre la forma
 * normalizada. Estas funciones repiten esa regla para validar ANTES de guardar (editor, edición
 * masiva y vista previa de la importación) y mostrar el valor tal como va a quedar. La base sigue
 * siendo la que manda: si la regla cambia allá, su error sale igual al usuario.
 *
 * Los códigos y alias vienen de `public.droguerias_codigo_compra` (no se fijan acá).
 * Archivo sin dependencias de servidor: se usa también en el navegador.
 */

export const COLUMNA_CENTRALIZADO = 'centralizado';
export const COLUMNA_COMPRA_EXCLUSIVA = 'compra_exclusiva';
export const COMPRA_TODAS = 'TODAS';

export interface DrogueriaCompra {
  nombre: string;
  codigo: string;
  alias: string[];
}

export type ResultadoNormalizacion = { ok: true; valor: string } | { ok: false; error: string };

export function esColumnaCompra(columna: string | null | undefined): boolean {
  const c = String(columna ?? '').trim().toLowerCase();
  return c === COLUMNA_CENTRALIZADO || c === COLUMNA_COMPRA_EXCLUSIVA;
}

/** Vacío → S; acepta minúsculas y espacios alrededor; otro valor es inválido. */
export function normalizarCentralizado(raw: unknown): ResultadoNormalizacion {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s === '' || s === 'S') return { ok: true, valor: 'S' };
  if (s === 'N') return { ok: true, valor: 'N' };
  return { ok: false, error: `centralizado inválido: «${String(raw ?? '').trim()}» (usar S o N).` };
}

/**
 * Igual que el trigger: mayúsculas y se descarta todo lo que no sea A-Z o 0-9 (espacios, guiones
 * y también letras acentuadas: «Cofarmén» queda COFARMN y la base lo rechaza).
 */
function claveCodigo(valor: string): string {
  return valor.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Lista legible de los códigos válidos, como en el mensaje de la base. */
export function codigosValidosTexto(droguerias: DrogueriaCompra[]): string {
  const partes = [...droguerias]
    .sort((a, b) => a.codigo.localeCompare(b.codigo))
    .map((d) => (d.alias.length > 0 ? `${d.codigo} (o ${d.alias.join(', ')})` : d.codigo));
  return [COMPRA_TODAS, ...partes].join(', ');
}

/**
 * Vacío → TODAS. Separadores `, ; | / +`. Cada parte se resuelve a su código principal (por
 * código o alias), sin repetidos y en el orden en que vino. TODAS no se combina con otras.
 */
export function normalizarCompraExclusiva(
  raw: unknown,
  droguerias: DrogueriaCompra[]
): ResultadoNormalizacion {
  const partes = String(raw ?? '')
    .split(/[,;|/+]/)
    .map((p) => claveCodigo(p))
    .filter(Boolean);
  if (partes.length === 0) return { ok: true, valor: COMPRA_TODAS };

  const porClave = new Map<string, string>();
  for (const d of droguerias) {
    // El trigger compara contra el código y los alias tal como están guardados.
    porClave.set(d.codigo, d.codigo);
    for (const a of d.alias) porClave.set(a, d.codigo);
  }

  const codigos: string[] = [];
  const inexistentes: string[] = [];
  let hayTodas = false;
  for (const p of partes) {
    if (p === COMPRA_TODAS) {
      hayTodas = true;
      continue;
    }
    const codigo = porClave.get(p);
    if (!codigo) inexistentes.push(p);
    else if (!codigos.includes(codigo)) codigos.push(codigo);
  }

  if (inexistentes.length > 0) {
    return {
      ok: false,
      error: `compra_exclusiva: código(s) inexistente(s): ${inexistentes.join(', ')}. Válidos: ${codigosValidosTexto(droguerias)}.`,
    };
  }
  if (hayTodas && codigos.length > 0) {
    return {
      ok: false,
      error: `compra_exclusiva: TODAS no se combina con otras droguerías («${String(raw ?? '').trim()}»).`,
    };
  }
  return { ok: true, valor: hayTodas ? COMPRA_TODAS : codigos.join(',') };
}

/** Normaliza el valor si la columna es de compra; las demás columnas pasan sin cambios. */
export function normalizarColumnaCompra(
  columna: string,
  raw: unknown,
  droguerias: DrogueriaCompra[]
): ResultadoNormalizacion | null {
  const c = columna.trim().toLowerCase();
  if (c === COLUMNA_CENTRALIZADO) return normalizarCentralizado(raw);
  if (c === COLUMNA_COMPRA_EXCLUSIVA) return normalizarCompraExclusiva(raw, droguerias);
  return null;
}

/** Códigos guardados en `compra_exclusiva` (vacío si es TODAS). */
export function codigosCompraExclusiva(valor: unknown): string[] {
  const s = String(valor ?? '').trim().toUpperCase();
  if (!s || s === COMPRA_TODAS) return [];
  return s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}
