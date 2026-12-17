'use client';

import { useId, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Sección del menú lateral con título que abre y cierra sus opciones.
 * Cerrada, el contenido se oculta pero no se desmonta: los botones con un proceso en curso
 * (sincronizar, mantenimiento) no pierden su estado.
 */
export default function SidebarSection({
  label,
  abierta,
  onToggle,
  contieneActiva = false,
  aviso,
  children,
}: {
  label: string;
  abierta: boolean;
  onToggle: () => void;
  /** La pantalla actual está en esta sección: con la sección cerrada, el título se resalta. */
  contieneActiva?: boolean;
  /** Texto de algo a tener en cuenta adentro; con la sección cerrada se ve como un punto. */
  aviso?: string;
  children: ReactNode;
}) {
  const contenidoId = useId();
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={abierta}
        aria-controls={contenidoId}
        className={cn(
          'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wider transition-colors hover:bg-gray-100 dark:hover:bg-gray-800',
          contieneActiva && !abierta
            ? 'text-blue-600 dark:text-blue-400'
            : 'text-gray-500 dark:text-gray-400'
        )}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {aviso && !abierta ? (
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" role="img" aria-label={aviso} title={aviso} />
        ) : null}
        <ChevronDown
          className={cn('h-4 w-4 shrink-0 transition-transform', !abierta && '-rotate-90')}
          aria-hidden
        />
      </button>
      <div id={contenidoId} className={abierta ? 'mt-0.5' : 'hidden'}>
        {children}
      </div>
    </div>
  );
}
