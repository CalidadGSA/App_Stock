/**
 * Estado del ajuste de una línea en los listados de diferencias. Una línea que no tiene
 * diferencia (contado = sistema) no tiene nada que ajustar: no es "Pendiente".
 */
export type EstadoAjusteDiferencia = 'ajustado' | 'pendiente' | 'sin_diferencia';

export function estadoAjusteDiferencia(r: {
  diffCajas: number;
  diffUnidades: number;
  ajustado?: boolean | null;
}): EstadoAjusteDiferencia {
  if (Number(r.diffCajas || 0) === 0 && Number(r.diffUnidades || 0) === 0) return 'sin_diferencia';
  return r.ajustado ? 'ajustado' : 'pendiente';
}

export const ETIQUETA_ESTADO_AJUSTE: Record<EstadoAjusteDiferencia, string> = {
  ajustado: 'Ajustado',
  pendiente: 'Pendiente',
  sin_diferencia: 'Sin diferencia',
};

/** Variante del `Badge` para cada estado. */
export const VARIANTE_BADGE_ESTADO_AJUSTE: Record<
  EstadoAjusteDiferencia,
  'outline' | 'warning' | 'default'
> = {
  ajustado: 'outline',
  pendiente: 'warning',
  sin_diferencia: 'default',
};
