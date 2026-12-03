/**
 * Saldo pendiente en la línea (no liquidada: le quedan cajas o unidades sueltas y no tiene el
 * flag vendido).
 */
export function esLineaSinLiquidar(
  cantidad: number | undefined | null,
  vendido: number | undefined | null,
  cantidadUnidades?: number | null
): boolean {
  if (Number(vendido ?? 0) === 1) return false;
  const cant = Number(cantidad ?? 0);
  const unidades = Number(cantidadUnidades ?? 0);
  return (Number.isFinite(cant) && cant > 0) || (Number.isFinite(unidades) && unidades > 0);
}
