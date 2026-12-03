'use client';

import { useState } from 'react';
import { Ban, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAppNotify } from '@/components/notifications/AppNotificationProvider';

/** Etiqueta de una diferencia que no cuenta en KPIs; el motivo va en el tooltip. */
export function BadgeExcluidaMetricas({ motivo }: { motivo: string | null }) {
  return (
    <span
      title={motivo ? `No cuenta en KPIs: ${motivo}` : 'No cuenta en KPIs'}
      className="inline-flex cursor-help items-center gap-1 rounded-full bg-gray-200 px-2 py-0.5 text-[10px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200"
    >
      <Ban className="h-3 w-3" />
      No cuenta en KPIs
    </span>
  );
}

type FilaSeleccionable = { detalle_id: string; excluida_metricas?: boolean };

/**
 * Barra de acciones sobre las diferencias seleccionadas: excluir de los KPIs (pide el motivo) o
 * volver a contarlas. Se muestra solo si hay algo seleccionado.
 */
export function BarraExclusionDiferencias({
  seleccionadas,
  onLimpiar,
  onHecho,
}: {
  seleccionadas: FilaSeleccionable[];
  onLimpiar: () => void;
  onHecho: () => void;
}) {
  const notify = useAppNotify();
  const [pidiendoMotivo, setPidiendoMotivo] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);

  const aExcluir = seleccionadas.filter((f) => !f.excluida_metricas);
  const aIncluir = seleccionadas.filter((f) => f.excluida_metricas);
  if (seleccionadas.length === 0) return null;

  async function enviar(excluir: boolean) {
    const ids = (excluir ? aExcluir : aIncluir).map((f) => f.detalle_id);
    if (ids.length === 0) return;
    setEnviando(true);
    try {
      const res = await fetch('/api/inventario/diferencias/excluir-metricas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, excluir, motivo: excluir ? motivo.trim() : undefined }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; cambiadas?: number };
      if (!res.ok) {
        notify.error(json.error ?? 'No se pudo actualizar');
        return;
      }
      const n = json.cambiadas ?? ids.length;
      notify.success(
        excluir
          ? `${n} diferencia${n === 1 ? '' : 's'} excluida${n === 1 ? '' : 's'} de los KPIs`
          : `${n} diferencia${n === 1 ? '' : 's'} vuelve${n === 1 ? '' : 'n'} a contar en los KPIs`
      );
      setPidiendoMotivo(false);
      setMotivo('');
      onLimpiar();
      onHecho();
    } catch {
      notify.error('No se pudo actualizar');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100">
        <span className="font-medium">
          {seleccionadas.length} seleccionada{seleccionadas.length === 1 ? '' : 's'}
        </span>
        {aExcluir.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => setPidiendoMotivo(true)} disabled={enviando}>
            <Ban className="mr-1 h-4 w-4" /> Excluir de KPIs ({aExcluir.length})
          </Button>
        )}
        {aIncluir.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => void enviar(false)} disabled={enviando}>
            <RotateCcw className="mr-1 h-4 w-4" /> Volver a contar ({aIncluir.length})
          </Button>
        )}
        <button type="button" onClick={onLimpiar} className="ml-auto text-xs underline-offset-2 hover:underline">
          Quitar selección
        </button>
      </div>

      {pidiendoMotivo && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Excluir diferencias de los KPIs"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 px-4"
          onClick={() => !enviando && setPidiendoMotivo(false)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl dark:bg-gray-900"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-semibold text-gray-900 dark:text-gray-100">
              Excluir {aExcluir.length} diferencia{aExcluir.length === 1 ? '' : 's'} de los KPIs
            </h2>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              No van a contar en los KPIs, el tablero, los informes ni el dashboard de la sucursal. Se siguen viendo acá,
              marcadas, y se pueden volver a contar.
            </p>
            <label className="mt-4 flex flex-col gap-1">
              <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Motivo (obligatorio)</span>
              <textarea
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                rows={3}
                autoFocus
                placeholder="Ej: error de carga del auditor, se puso 33 en vez de 3"
                className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm outline-none ring-blue-500 focus:ring-2 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setPidiendoMotivo(false)} disabled={enviando}>
                Cancelar
              </Button>
              <Button size="sm" onClick={() => void enviar(true)} disabled={enviando || motivo.trim().length < 3} loading={enviando}>
                Excluir de KPIs
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
