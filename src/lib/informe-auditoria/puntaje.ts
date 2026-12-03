/**
 * Informe de auditoría de stock y cumplimiento de procedimientos (el Word «Auditoría de Stock y
 * Cumplimiento de Procedimientos»): datos que carga el auditor y cálculo del puntaje final.
 * Lo usan la pantalla (vista previa) y el PDF, así los dos dan lo mismo.
 */

export const PUNTAJE_INICIAL = 100;

/** Rangos de antigüedad de los pendientes de entrega sin confirmar, con su penalización por unidad. */
export const RANGOS_PENDIENTES = [
  { clave: 'hasta_10', etiqueta: 'Hasta 10 días', desde: 0, hasta: 10, puntos: 2 },
  { clave: 'de_11_a_20', etiqueta: '11 a 20 días', desde: 11, hasta: 20, puntos: 4 },
  { clave: 'de_21_a_30', etiqueta: '21 días a 1 mes', desde: 21, hasta: 30, puntos: 6 },
  { clave: 'mas_de_30', etiqueta: 'Más de 1 mes', desde: 31, hasta: Infinity, puntos: 10 },
] as const;

export type ClaveRangoPendiente = (typeof RANGOS_PENDIENTES)[number]['clave'];

export const PUNTOS_POR_DIFERENCIA = 1;
export const PUNTOS_POR_INTERFARMACIA = 3;
export const PUNTOS_POR_NO_CUMPLE = 5;
/** Por cada punto porcentual (entero) de atraso del inventario diario. */
export const PUNTOS_POR_PP_ATRASO = 1;

export const PROCEDIMIENTOS = [
  { clave: 'pendientes', etiqueta: 'Confirmación oportuna de pendientes de entrega' },
  { clave: 'interfarmacia', etiqueta: 'Confirmación oportuna de interfarmacia' },
  { clave: 'ubicacion', etiqueta: 'Productos correctamente ubicados e identificados' },
  { clave: 'diferencias', etiqueta: 'Tratamiento adecuado de diferencias detectadas' },
  { clave: 'seguimiento', etiqueta: 'Seguimiento de acciones correctivas anteriores' },
] as const;

export type ClaveProcedimiento = (typeof PROCEDIMIENTOS)[number]['clave'];

export type ItemChecklist = { cumple: boolean | null; comentario: string };

export type DatosInforme = {
  fecha: string;
  sucursal: string;
  auditor: string;
  responsable: string;
  bien_contados: number;
  mal_recontados: number;
  mal_facturados: number;
  /** Con diferencia, pero no se pudo determinar si fue un error de conteo o de facturación. */
  origen_no_detectado: number;
  pendientes: Record<ClaveRangoPendiente, number>;
  interfarmacias: number;
  checklist: Record<ClaveProcedimiento, ItemChecklist>;
  /** Atraso del inventario diario en puntos porcentuales (esperado hasta ayer − real). */
  atraso_inventario_pp: number;
  /** Para mostrar cómo se llegó al atraso. */
  avance: { real_pct: number; esperado_pct: number; trimestre: string } | null;
  observaciones: string;
  compromisos: string;
  responsable_acciones: string;
  fecha_seguimiento: string;
};

export type Descuento = { concepto: string; criterio: string; puntos: number };

export type ResultadoInforme = {
  auditados: number;
  con_diferencia: number;
  /** % de productos con diferencia sobre los auditados (0–100, entero). */
  pct_diferencia: number;
  pendientes_total: number;
  no_cumple: number;
  descuentos: Descuento[];
  puntaje_final: number;
};

function entero(v: number): number {
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export function calcularInforme(d: DatosInforme): ResultadoInforme {
  const bien = entero(d.bien_contados);
  const malRecontados = entero(d.mal_recontados);
  const malFacturados = entero(d.mal_facturados);
  const origenNoDetectado = entero(d.origen_no_detectado);
  const conDiferencia = malRecontados + malFacturados + origenNoDetectado;
  const auditados = bien + conDiferencia;
  const interfarmacias = entero(d.interfarmacias);
  const noCumple = PROCEDIMIENTOS.filter((p) => d.checklist[p.clave]?.cumple === false).length;
  const atrasoPuntos = entero(d.atraso_inventario_pp) * PUNTOS_POR_PP_ATRASO;

  const descuentos: Descuento[] = [
    {
      concepto: 'Diferencias de stock',
      criterio: `Resta ${PUNTOS_POR_DIFERENCIA} punto por cada producto con diferencia (mal recontado, mal facturado u origen no detectado)`,
      puntos: conDiferencia * PUNTOS_POR_DIFERENCIA,
    },
    ...RANGOS_PENDIENTES.map((r) => ({
      concepto: `Pendientes sin confirmar: ${r.etiqueta.toLowerCase()}`,
      criterio: `Resta ${r.puntos} puntos por unidad`,
      puntos: entero(d.pendientes[r.clave]) * r.puntos,
    })),
    {
      concepto: 'Interfarmacia sin confirmar',
      criterio: `Resta ${PUNTOS_POR_INTERFARMACIA} puntos por caso`,
      puntos: interfarmacias * PUNTOS_POR_INTERFARMACIA,
    },
    {
      concepto: 'Incumplimientos de procedimiento',
      criterio: `Resta ${PUNTOS_POR_NO_CUMPLE} puntos por cada «No cumple»`,
      puntos: noCumple * PUNTOS_POR_NO_CUMPLE,
    },
    {
      concepto: 'Retraso en inventario diario',
      criterio: `Resta ${PUNTOS_POR_PP_ATRASO} punto por cada 1 % de retraso`,
      puntos: atrasoPuntos,
    },
  ];

  const totalDescuentos = descuentos.reduce((a, x) => a + x.puntos, 0);
  return {
    auditados,
    con_diferencia: conDiferencia,
    pct_diferencia: auditados > 0 ? Math.round((conDiferencia / auditados) * 100) : 0,
    pendientes_total: RANGOS_PENDIENTES.reduce((a, r) => a + entero(d.pendientes[r.clave]), 0),
    no_cumple: noCumple,
    descuentos,
    puntaje_final: Math.max(0, PUNTAJE_INICIAL - totalDescuentos),
  };
}

/** Rango de antigüedad (en días) de un pendiente. */
export function rangoDeAntiguedad(dias: number): ClaveRangoPendiente {
  return (RANGOS_PENDIENTES.find((r) => dias >= r.desde && dias <= r.hasta) ?? RANGOS_PENDIENTES[3]).clave;
}

/** «DALILA CHAPARRO» → «Dalila Chaparro». */
export function nombrePropio(s: string): string {
  return s
    .toLocaleLowerCase('es-AR')
    .replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, l: string) => sep + l.toLocaleUpperCase('es-AR'))
    .trim();
}
