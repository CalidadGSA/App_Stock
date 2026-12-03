import { Minus, TrendingDown, TrendingUp } from 'lucide-react';

/**
 * Celdas compactas de cajas/unidades para las tablas de los controles de inventario.
 * En mobile se abrevian las etiquetas y se achica el padding para que la tabla entre en el
 * ancho de la pantalla sin deslizar hacia el costado; desde `sm` se ven completas.
 */

/** Padding de celdas: chico en mobile, el de siempre desde `sm`. */
export const TH_INV = 'px-2 py-2 sm:px-4 sm:py-3 font-medium text-gray-500';
export const TD_INV = 'px-2 py-2 sm:px-4 sm:py-3';

export function EtiquetaCU({ tipo, className = '' }: { tipo: 'cajas' | 'unidades'; className?: string }) {
  const completa = tipo === 'cajas' ? 'Cajas' : 'Unidades';
  return (
    <span
      className={`text-[11px] uppercase tracking-wide text-gray-400 ${className}`}
      title={completa}
    >
      <span className="sm:hidden">{tipo === 'cajas' ? 'Cj' : 'Un'}</span>
      <span className="hidden sm:inline">{completa}</span>
    </span>
  );
}

/** Stock (sistema o real): cajas arriba, unidades abajo. `null` se muestra como "-". */
export function CeldaStockCU({
  cajas,
  unidades,
  mostrarUnidades,
}: {
  cajas: number | null | undefined;
  unidades: number | null | undefined;
  mostrarUnidades: boolean;
}) {
  return (
    <div className="flex flex-col items-end gap-0.5">
      <EtiquetaCU tipo="cajas" />
      <span>{cajas == null ? '-' : cajas}</span>
      {mostrarUnidades ? (
        <>
          <EtiquetaCU tipo="unidades" className="mt-1" />
          <span>{unidades == null ? '-' : unidades}</span>
        </>
      ) : null}
    </div>
  );
}

function ValorDif({ n }: { n: number }) {
  const Icono = n > 0 ? TrendingUp : n < 0 ? TrendingDown : Minus;
  return (
    <span
      className={`inline-flex items-center gap-0.5 font-semibold ${
        n === 0 ? 'text-gray-500' : n > 0 ? 'text-blue-600' : 'text-red-600'
      }`}
    >
      <Icono className="hidden h-3 w-3 sm:inline" />
      {n > 0 ? '+' : ''}
      {n}
    </span>
  );
}

/** Diferencia en cajas/unidades con signo y color. Sin datos → "—". */
export function CeldaDifCU({
  cajas,
  unidades,
  mostrarUnidades = true,
}: {
  cajas: number | null | undefined;
  unidades: number | null | undefined;
  mostrarUnidades?: boolean;
}) {
  if (cajas == null && unidades == null) {
    return <span className="text-gray-400">—</span>;
  }
  return (
    <div className="flex flex-col items-end gap-0.5">
      <ValorDif n={Number(cajas ?? 0)} />
      {mostrarUnidades ? <ValorDif n={Number(unidades ?? 0)} /> : null}
    </div>
  );
}

/** Texto corto de una diferencia: "+1 cj · -2 un". */
export function textoDifCU(cajas: number, unidades: number, mostrarUnidades: boolean): string {
  const f = (n: number) => `${n > 0 ? '+' : ''}${n}`;
  return mostrarUnidades ? `${f(cajas)} cj · ${f(unidades)} un` : `${f(cajas)} cj`;
}
