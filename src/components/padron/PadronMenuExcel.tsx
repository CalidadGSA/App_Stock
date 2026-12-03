'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileDown, FileSpreadsheet, FileUp, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Opcion = {
  icono: React.ReactNode;
  titulo: string;
  detalle: string;
  onClick: () => void;
};

/** Menú «Excel ▾»: exportar, plantilla de modificación e importar, en un solo botón. */
export default function PadronMenuExcel({
  disabled,
  exportando,
  onExportar,
  onPlantilla,
  onImportar,
}: {
  disabled: boolean;
  exportando: boolean;
  onExportar: () => void;
  onPlantilla: () => void;
  onImportar: () => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setAbierto(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAbierto(false);
    };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', fuera);
      document.removeEventListener('keydown', esc);
    };
  }, [abierto]);

  const opciones: Opcion[] = [
    {
      icono: <FileSpreadsheet className="h-4 w-4" />,
      titulo: 'Exportar Excel',
      detalle: 'Lo que muestra la tabla',
      onClick: onExportar,
    },
    {
      icono: <FileDown className="h-4 w-4" />,
      titulo: 'Plantilla de modificación',
      detalle: 'Vacía o con los datos de la tabla',
      onClick: onPlantilla,
    },
    {
      icono: <FileUp className="h-4 w-4" />,
      titulo: 'Importar modificaciones',
      detalle: 'Subir una plantilla completada',
      onClick: onImportar,
    },
  ];

  return (
    <div ref={ref} className="relative">
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => setAbierto((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={abierto}
        title="Exportar, plantilla de modificación e importar"
      >
        {exportando ? (
          <Loader2 className="h-4 w-4 mr-1 animate-spin" />
        ) : (
          <FileSpreadsheet className="h-4 w-4 mr-1" />
        )}
        Excel
        <ChevronDown className={`ml-1 h-3.5 w-3.5 transition-transform ${abierto ? 'rotate-180' : ''}`} />
      </Button>
      {abierto && (
        <div
          role="menu"
          className="absolute right-0 z-40 mt-1 w-64 overflow-hidden rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-900"
        >
          {opciones.map((o) => (
            <button
              key={o.titulo}
              type="button"
              role="menuitem"
              onClick={() => {
                setAbierto(false);
                o.onClick();
              }}
              className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-800"
            >
              <span className="mt-0.5 text-blue-600">{o.icono}</span>
              <span>
                <span className="block text-sm font-medium text-gray-900 dark:text-gray-100">{o.titulo}</span>
                <span className="block text-xs text-gray-500">{o.detalle}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
