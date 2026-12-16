import type { LineaQuiebre } from '@/lib/estado/quiebres';

/** Textos de los badges de una línea de quiebre: los usan la pantalla Estado y el PDF. */

export function ddmmaaaa(ymd: string | null): string {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}

/**
 * «Excluido: motivo · hasta dd/mm/aaaa (posterior al cálculo)», o «No centralizado»; null si no
 * tiene exclusión.
 */
export function textoExcluido(l: LineaQuiebre): string | null {
  if (l.no_centralizado) return 'No centralizado';
  const ex = l.exclusion;
  if (!ex && !l.excluido) return null;
  const base = ex?.motivo ? `Excluido: ${ex.motivo}${ex.hasta ? ` · hasta ${ddmmaaaa(ex.hasta)}` : ''}` : 'Excluido';
  return `${base}${ex?.posterior_al_calculo ? ' (posterior al cálculo)' : ''}`;
}

export function tooltipExcluido(l: LineaQuiebre): string {
  if (l.no_centralizado) {
    return 'No se compra por la app de Abastecimiento (centralizado = N en el padrón): no se pide desde la grilla.\nNo cuenta en el indicador de quiebres.';
  }
  const ex = l.exclusion;
  return [
    ex?.motivo ? `Motivo: ${ex.motivo}` : null,
    ex?.hasta ? `Hasta: ${ddmmaaaa(ex.hasta)}` : null,
    ex?.cargada_por ? `Cargada por: ${ex.cargada_por}` : null,
    ex?.posterior_al_calculo
      ? 'Exclusión posterior al cálculo: cuenta como quiebre hasta el próximo cálculo.'
      : 'No cuenta en el indicador de quiebres.',
  ]
    .filter(Boolean)
    .join('\n');
}

/** «Acción comercial: nombre · descuento · ×mult · hasta … · sin stock en Marrone»; null si no tiene. */
export function textoAccion(l: LineaQuiebre): string | null {
  const ac = l.accion;
  if (!ac) return null;
  const partes = [
    ac.nombre,
    ac.descuento,
    ac.multiplicador ? `×${ac.multiplicador}` : null,
    ac.hasta ? `hasta ${ddmmaaaa(ac.hasta)}` : null,
  ].filter(Boolean);
  return `Acción comercial${partes.length > 0 ? `: ${partes.join(' · ')}` : ''}${
    ac.sin_stock_marrone ? ' · sin stock en Marrone' : ''
  }`;
}

export function tooltipAccion(l: LineaQuiebre): string {
  const ac = l.accion;
  return [
    'Producto con acción comercial vigente: se pide solo a Marrone.',
    ac?.nombre ? `Acción: ${ac.nombre}` : null,
    ac?.descuento ? `Descuento: ${ac.descuento}` : null,
    ac?.hasta ? `Hasta: ${ddmmaaaa(ac.hasta)}` : null,
    ac?.multiplicador ? `Multiplicador: ×${ac.multiplicador}` : null,
    ac?.sin_stock_marrone
      ? 'Marrone no tenía stock al calcular: el sugerido quedó en 0 y no se pidió a otra droguería.'
      : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Ya tiene stock en la sucursal desde el cálculo de la noche. */
export function esRepuesto(l: LineaQuiebre): boolean {
  return l.tipo !== 'stock_negativo' && ((l.stock_actual ?? 0) > 0 || (l.stock_actual_unidades ?? 0) > 0);
}
