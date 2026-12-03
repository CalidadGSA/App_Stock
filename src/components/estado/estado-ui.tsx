import { AlertTriangle } from 'lucide-react';
import { CardHeader } from '@/components/ui/card';

/** Sección de la respuesta de /api/estado. */
export type Seccion<T> = { estado: 'ok'; data: T } | { estado: 'unavailable' | 'no_aplica'; error: string };

export type SucursalOpcion = { id: string; nombre: string };

export const INPUT_CLASS =
  'h-9 rounded-md border border-gray-300 bg-white px-2 text-sm shadow-sm outline-none ring-blue-500 focus:ring-2 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100';

export const TH = 'px-3 py-2 text-left text-xs font-medium text-gray-600 dark:text-gray-300';
export const TD = 'px-3 py-2 align-top text-sm text-gray-800 dark:text-gray-200';

export function AvisoFuente({ s, fuente }: { s: { estado: string; error?: string }; fuente: string }) {
  if (s.estado === 'ok') return null;
  const noAplica = s.estado === 'no_aplica';
  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
        noAplica
          ? 'border-gray-200 bg-gray-50 text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300'
          : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
      }`}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        {noAplica ? 'No aplica: ' : `${fuente} no disponible: `}
        {s.error ?? 'sin detalle'}
      </span>
    </div>
  );
}

export function Encabezado({
  icono,
  titulo,
  subtitulo,
  extra,
}: {
  icono: React.ReactNode;
  titulo: string;
  subtitulo?: string;
  /** Algo a la derecha del título (un contador, un botón). */
  extra?: React.ReactNode;
}) {
  return (
    <CardHeader className="flex items-center gap-3 px-4 sm:px-5">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white sm:h-10 sm:w-10">
        {icono}
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold leading-tight text-gray-900 dark:text-gray-100">{titulo}</h2>
        {subtitulo && <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{subtitulo}</p>}
      </div>
      {extra && <div className="shrink-0">{extra}</div>}
    </CardHeader>
  );
}
