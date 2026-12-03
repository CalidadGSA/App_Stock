/**
 * Cantidad de una línea de vencimientos: cajas (`cantidad`) más unidades sueltas
 * (`cantidad_unidades`, solo productos fraccionables; migración 038).
 */

function numero(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Cajas sin decimales; si quedó alguna con decimales (error de carga) se muestra igual. */
function formatearCajas(n: number): string {
  return n.toLocaleString('es-AR', { maximumFractionDigits: 2 });
}

/** "3", "3 + 5 un." o "5 un.". */
export function formatearCantidadVencimiento(cajas: unknown, unidades?: unknown): string {
  const c = numero(cajas);
  const u = Math.trunc(numero(unidades));
  if (u <= 0) return formatearCajas(c);
  if (c === 0) return `${u} un.`;
  return `${formatearCajas(c)} + ${u} un.`;
}

/** Una línea tiene algo cargado si hay cajas o unidades sueltas. */
export function tieneCantidadVencimiento(cajas: unknown, unidades?: unknown): boolean {
  return numero(cajas) > 0 || numero(unidades) > 0;
}
