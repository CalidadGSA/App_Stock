/**
 * Monto de lo vendido de una línea de vencimientos.
 * Usa `monto_vendido` del servidor (cada venta al PVP de lista del día en que se registró); si no
 * viene, lo estima con el PVP actual × cajas vendidas. `null` si no hay precio.
 */
export function montoVendidoLinea(item: {
  precio?: number | null;
  cantidad_vendida_acumulada?: number | null;
  monto_vendido?: number | null;
}): number | null {
  if (item.monto_vendido != null && Number.isFinite(Number(item.monto_vendido))) {
    return Number(item.monto_vendido);
  }
  const vendidas = Number(item.cantidad_vendida_acumulada) || 0;
  if (vendidas === 0) return item.precio != null ? 0 : null;
  if (item.precio == null || !Number.isFinite(Number(item.precio))) return null;
  return Number(item.precio) * vendidas;
}

/** Suma el monto vendido de varias líneas; `null` si ninguna tiene precio. */
export function sumarMontoVendido(
  items: Array<{
    precio?: number | null;
    cantidad_vendida_acumulada?: number | null;
    monto_vendido?: number | null;
  }>
): number | null {
  let total = 0;
  let alguno = false;
  for (const i of items) {
    const m = montoVendidoLinea(i);
    if (m == null) continue;
    total += m;
    alguno = true;
  }
  return alguno ? total : null;
}

/**
 * Nuevo `monto_vendido` de una línea tras registrar (o corregir) `deltaCajas` vendidas hoy:
 * se suman al PVP actual, que es el de hoy. Sin `monto_vendido` previo queda sin definir y se
 * estima con el PVP actual.
 */
export function montoVendidoTrasVenta(
  item: { precio?: number | null; monto_vendido?: number | null },
  deltaCajas: number
): number | null | undefined {
  if (item.monto_vendido == null) return item.monto_vendido;
  if (item.precio == null) return item.monto_vendido;
  return Number(item.monto_vendido) + Number(item.precio) * deltaCajas;
}
