export type DiferenciaSucursalCajasUnidades = {
  cajas: number;
  unidades: number;
  /** Operador del control de sucursal donde se contó la línea (solo en el mapa de auditoría). */
  operador?: string | null;
};

export function clavesProductoId(id: string | number | null | undefined): string[] {
  const s = String(id ?? '').trim();
  if (!s) return [];
  const keys = new Set<string>([s]);
  const n = Number(s);
  if (Number.isFinite(n)) keys.add(String(n));
  return Array.from(keys);
}

export function calcularDiferenciaCajasUnidades(
  stockSistCajas: number | null | undefined,
  stockSistUnidades: number | null | undefined,
  stockRealCajas: number | null | undefined,
  stockRealUnidades: number | null | undefined
): DiferenciaSucursalCajasUnidades | null {
  if (
    stockSistCajas == null &&
    stockSistUnidades == null &&
    stockRealCajas == null &&
    stockRealUnidades == null
  ) {
    return null;
  }
  const sistC = Number(stockSistCajas ?? 0);
  const sistU = Number(stockSistUnidades ?? 0);
  const realC = Number(stockRealCajas ?? 0);
  const realU = Number(stockRealUnidades ?? 0);
  return {
    cajas: realC - sistC,
    unidades: realU - sistU,
  };
}

export function diferenciaSucursalParaProducto(
  map: Map<string, DiferenciaSucursalCajasUnidades>,
  productoId: string
): DiferenciaSucursalCajasUnidades | null {
  for (const k of clavesProductoId(productoId)) {
    const hit = map.get(k);
    if (hit) return hit;
  }
  return null;
}

/** Ajuste sucursal con el mismo valor en cajas y unidades que la dif. auditoría pero signo opuesto. */
export function esAjusteSucursalInversoAuditoria(
  diffAuditoriaCajas: number,
  diffAuditoriaUnidades: number,
  difSucursalCajas: number | null | undefined,
  difSucursalUnidades: number | null | undefined
): boolean {
  if (difSucursalCajas == null && difSucursalUnidades == null) return false;
  const sucC = Number(difSucursalCajas ?? 0);
  const sucU = Number(difSucursalUnidades ?? 0);
  if (diffAuditoriaCajas === 0 && diffAuditoriaUnidades === 0) return false;
  return sucC === -diffAuditoriaCajas && sucU === -diffAuditoriaUnidades;
}
