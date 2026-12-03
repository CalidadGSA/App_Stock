/**
 * Motivos predefinidos del inventario ocasional (`controles_inventario.motivo`, migración 050).
 * Elegir uno es obligatorio; la descripción es opcional salvo con «Otro», donde explica el motivo.
 */
export const MOTIVOS_INVENTARIO_OCASIONAL = [
  'Robo',
  'Error de conteo',
  'Error de facturación',
  'Error de carga',
  'Mala entrega',
  'Otro',
] as const;

export type MotivoInventarioOcasional = (typeof MOTIVOS_INVENTARIO_OCASIONAL)[number];

export const MOTIVO_OCASIONAL_OTRO: MotivoInventarioOcasional = 'Otro';

/** Largo máximo de la descripción libre. */
export const MAX_DESCRIPCION_OCASIONAL = 200;

export function esMotivoInventarioOcasional(v: unknown): v is MotivoInventarioOcasional {
  return typeof v === 'string' && (MOTIVOS_INVENTARIO_OCASIONAL as readonly string[]).includes(v);
}

/**
 * Valida motivo + descripción. Devuelve el mensaje de error, o `null` si está bien.
 * Lo usan la pantalla (para avisar antes de enviar) y el API (que es quien decide).
 */
export function validarMotivoOcasional(motivo: unknown, descripcion: string): string | null {
  if (!esMotivoInventarioOcasional(motivo)) return 'Elegí el motivo del inventario ocasional.';
  if (motivo === MOTIVO_OCASIONAL_OTRO && !descripcion.trim()) {
    return 'Con el motivo «Otro» la descripción es obligatoria.';
  }
  if (descripcion.trim().length > MAX_DESCRIPCION_OCASIONAL) {
    return `La descripción puede tener hasta ${MAX_DESCRIPCION_OCASIONAL} caracteres.`;
  }
  return null;
}
