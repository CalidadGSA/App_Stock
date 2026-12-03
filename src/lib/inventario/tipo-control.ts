export type TipoControlInventario =
  | 'diario'
  | 'ocasional_sucursal'
  | 'ocasional_auditoria'
  | 'auditoria'
  | 'auditoria_integral'
  /** Todos los productos activos de Farma de un laboratorio (solo admin). */
  | 'laboratorio'
  /** Hasta 50 productos activos con stock negativo de una categoría macro (todos los roles). */
  | 'stock_negativo';

/** Prefijo en `controles_inventario.descripcion`. */
export const PREFIJO_DESCRIPCION_AUDITORIA_INTEGRAL = 'Auditoría integral — ';
const PREFIJO_DESCRIPCION_AUDITORIA_INTEGRAL_LEGACY = 'Auditoría sorpresa — ';

interface ControlInventarioBasico {
  origen?: string | null;
  tipo?: string | null;
  categoria_macro?: string | null;
  descripcion?: string | null;
}

function normalizarTexto(value: string | null | undefined) {
  return (value ?? '').trim().toLowerCase();
}

export function esDescripcionAuditoriaIntegral(descripcion: string | null | undefined): boolean {
  const d = normalizarTexto(descripcion);
  return (
    d.includes('auditoría integral') ||
    d.includes('auditoria integral') ||
    d.includes('auditoría sorpresa') ||
    d.includes('auditoria sorpresa')
  );
}

export function extraerReferenciaAuditoriaIntegral(descripcion: string | null | undefined): string {
  const d = String(descripcion ?? '').trim();
  for (const prefijo of [
    PREFIJO_DESCRIPCION_AUDITORIA_INTEGRAL,
    PREFIJO_DESCRIPCION_AUDITORIA_INTEGRAL_LEGACY,
  ]) {
    if (d.startsWith(prefijo)) return d.slice(prefijo.length).trim() || d;
  }
  return d;
}

export function inferirTipoControlInventario(
  control: ControlInventarioBasico
): TipoControlInventario {
  if (
    control.tipo === 'diario' ||
    control.tipo === 'ocasional_sucursal' ||
    control.tipo === 'ocasional_auditoria' ||
    control.tipo === 'auditoria' ||
    control.tipo === 'auditoria_integral' ||
    control.tipo === 'laboratorio' ||
    control.tipo === 'stock_negativo'
  ) {
    return control.tipo;
  }

  // Compatibilidad pre-migración 008
  if (control.tipo === 'auditoria_sorpresa') {
    return 'auditoria_integral';
  }

  if (esDescripcionAuditoriaIntegral(control.descripcion)) {
    return 'auditoria_integral';
  }

  if (control.categoria_macro) {
    return 'diario';
  }
  if (normalizarTexto(control.descripcion).includes('ocasional')) {
    return control.origen === 'Auditoria'
      ? 'ocasional_auditoria'
      : 'ocasional_sucursal';
  }

  if (control.origen === 'Auditoria') {
    return 'auditoria';
  }

  return 'ocasional_sucursal';
}

export function nombreTipoControlInventario(tipo: TipoControlInventario) {
  if (tipo === 'diario') return 'inventario diario';
  if (tipo === 'ocasional_sucursal') return 'inventario ocasional de sucursal';
  if (tipo === 'ocasional_auditoria') return 'inventario ocasional de auditoría';
  if (tipo === 'auditoria_integral') return 'auditoría integral';
  if (tipo === 'laboratorio') return 'inventario por laboratorio';
  if (tipo === 'stock_negativo') return 'inventario de stock negativo';
  return 'auditoría';
}

export function etiquetaTipoControlInventario(tipo: TipoControlInventario) {
  if (tipo === 'diario') return 'Inventario diario';
  if (tipo === 'auditoria_integral') return 'Auditoría integral';
  if (tipo === 'laboratorio') return 'Inventario por laboratorio';
  if (tipo === 'stock_negativo') return 'Inventario stock negativo';
  if (tipo === 'ocasional_sucursal' || tipo === 'ocasional_auditoria') {
    return 'Inventario ocasional';
  }
  return 'Auditoría';
}

/** Escaneo libre + búsqueda en medicamentos; stock on-demand (como ocasional). */
export function esTipoInventarioEscaneoLibre(tipo: TipoControlInventario) {
  return (
    tipo === 'ocasional_sucursal' ||
    tipo === 'ocasional_auditoria' ||
    tipo === 'auditoria_integral'
  );
}

/** Tipos de control que ven, abren y cierran los usuarios de sucursal (no admin). */
export const TIPOS_CONTROL_VISIBLES_OPERADOR_SUCURSAL: TipoControlInventario[] = [
  'diario',
  'ocasional_sucursal',
  'stock_negativo',
];

export function esTipoControlVisibleParaOperadorSucursal(
  tipo: TipoControlInventario
) {
  return TIPOS_CONTROL_VISIBLES_OPERADOR_SUCURSAL.includes(tipo);
}

/** Todos los tipos, en el orden en que se ofrecen en el filtro del listado. */
export const TIPOS_CONTROL_INVENTARIO: TipoControlInventario[] = [
  'diario',
  'ocasional_sucursal',
  'stock_negativo',
  'laboratorio',
  'ocasional_auditoria',
  'auditoria',
  'auditoria_integral',
];

/**
 * Etiqueta para filtros: a diferencia de `etiquetaTipoControlInventario`, separa los dos
 * ocasionales (en el listado ya se distinguen por origen, en un filtro no).
 */
export function etiquetaFiltroTipoControlInventario(tipo: TipoControlInventario): string {
  if (tipo === 'ocasional_sucursal') return 'Ocasional de sucursal';
  if (tipo === 'ocasional_auditoria') return 'Ocasional de auditoría';
  if (tipo === 'stock_negativo') return 'Stock negativo';
  if (tipo === 'laboratorio') return 'Por laboratorio';
  if (tipo === 'diario') return 'Diario';
  return etiquetaTipoControlInventario(tipo);
}

/** Tipos que puede filtrar quien ve el listado (el operador de sucursal solo ve los suyos). */
export function tiposControlFiltrables(esAdmin: boolean): TipoControlInventario[] {
  return esAdmin ? TIPOS_CONTROL_INVENTARIO : TIPOS_CONTROL_VISIBLES_OPERADOR_SUCURSAL;
}

/** Tipos que cuentan en el KPI «inventarios este mes» del dashboard de sucursal. */
export const TIPOS_CONTROL_INVENTARIO_KPI_SUCURSAL = ['diario', 'ocasional_sucursal', 'stock_negativo'] as const;

/**
 * Se cierran hasta donde se llegó: lo no contado se quita al cerrar, así no figura como
 * inventariado ni genera diferencias.
 */
export function esTipoCierreParcial(tipo: TipoControlInventario): boolean {
  return tipo === 'laboratorio' || tipo === 'stock_negativo';
}

export function esTipoAuditoria(tipo: TipoControlInventario) {
  return tipo === 'auditoria';
}

/**
 * Controles de sucursal cuyas diferencias ajustadas alimentan la auditoría de stock.
 * Excluye auditorías / ocasionales de auditoría y el inventario por laboratorio (lo hace
 * auditoría: sus diferencias no se vuelven a auditar).
 */
export function esTipoOrigenDiferenciasParaAuditoria(tipo: TipoControlInventario) {
  return (
    tipo !== 'auditoria' &&
    tipo !== 'auditoria_integral' &&
    tipo !== 'ocasional_auditoria' &&
    tipo !== 'laboratorio'
  );
}

export function esTipoDiario(tipo: TipoControlInventario) {
  return tipo === 'diario';
}

export function detalleEstaInventariado(detalle: {
  stock_real_cajas?: number | null;
  stock_real_unidades?: number | null;
}): boolean {
  return detalle.stock_real_cajas != null || detalle.stock_real_unidades != null;
}

/** Lista precargada: pendientes arriba (orden de armado), ya contados abajo. */
export function ordenarDetallesListaPrecargada<
  T extends {
    fecha_registro: string;
    stock_real_cajas?: number | null;
    stock_real_unidades?: number | null;
  },
>(detalles: T[]): T[] {
  return [...detalles].sort((a, b) => {
    const aInventariado = detalleEstaInventariado(a);
    const bInventariado = detalleEstaInventariado(b);
    if (aInventariado !== bInventariado) {
      return aInventariado ? 1 : -1;
    }
    // Dentro del grupo, conservar el orden de armado (fecha_registro / inserción).
    return new Date(a.fecha_registro).getTime() - new Date(b.fecha_registro).getTime();
  });
}

/** Lista precargada: pendientes arriba, contados abajo. */
export function esInventarioListaPrecargada(
  tipo: TipoControlInventario,
  categoriaMacro?: string | null,
  descripcion?: string | null
): boolean {
  // Auditoría (reconteo de diferencias), auditoría integral/sorpresa, inventario por laboratorio
  // e inventario de stock negativo.
  if (
    tipo === 'auditoria' ||
    tipo === 'auditoria_integral' ||
    tipo === 'laboratorio' ||
    tipo === 'stock_negativo'
  ) {
    return true;
  }
  if (esDescripcionAuditoriaIntegral(descripcion)) return true;
  // Inventario diario guiado por categoría macro.
  return categoriaMacro != null && tipo === 'diario';
}

/** Ítems editables tras cerrar el control (salvo líneas ya ajustadas). */
export function esTipoInventarioEditableCerrado(tipo: TipoControlInventario): boolean {
  return (
    tipo === 'diario' ||
    tipo === 'auditoria' ||
    tipo === 'auditoria_integral' ||
    tipo === 'ocasional_sucursal' ||
    tipo === 'ocasional_auditoria' ||
    tipo === 'laboratorio' ||
    tipo === 'stock_negativo'
  );
}
