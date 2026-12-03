'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, RotateCcw, Save } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PageSpinner } from '@/components/ui/spinner';
import type { CorreoSucursalRow } from '@/app/api/admin/sucursales/correos/route';

type EditableRow = CorreoSucursalRow & {
  draft: string;
  dirty: boolean;
};

function aEditable(r: CorreoSucursalRow): EditableRow {
  return { ...r, draft: r.email_informes, dirty: false };
}

export default function CorreosSucursalesAdminPage() {
  const router = useRouter();
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savingId, setSavingId] = useState<number | null>(null);
  const [successMsg, setSuccessMsg] = useState('');

  const pendientes = useMemo(() => rows.filter((r) => r.dirty).length, [rows]);
  const sinCorreo = useMemo(() => rows.filter((r) => !r.email_destino).length, [rows]);

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const res = await fetch('/api/admin/sucursales/correos', { cache: 'no-store' });
      if (res.status === 403) {
        router.replace('/dashboard');
        return;
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Error al cargar sucursales');
      setRows(((json.data ?? []) as CorreoSucursalRow[]).map(aEditable));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar datos');
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  function actualizarDraft(sucursalId: number, valor: string) {
    setRows((prev) =>
      prev.map((r) =>
        r.sucursal_id === sucursalId ? { ...r, draft: valor, dirty: valor.trim() !== r.email_informes } : r
      )
    );
    setSuccessMsg('');
  }

  function revertirFila(sucursalId: number) {
    setRows((prev) => prev.map((r) => (r.sucursal_id === sucursalId ? aEditable(r) : r)));
  }

  async function guardarFila(row: EditableRow) {
    setSavingId(row.sucursal_id);
    setError('');
    setSuccessMsg('');
    try {
      const res = await fetch('/api/admin/sucursales/correos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sucursal_id: row.sucursal_id, email_informes: row.draft }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(`${row.nombre}: ${json.error ?? 'Error al guardar'}`);

      const actualizado = json.data as CorreoSucursalRow;
      setRows((prev) => prev.map((r) => (r.sucursal_id === actualizado.sucursal_id ? aEditable(actualizado) : r)));
      setSuccessMsg(
        actualizado.email_destino
          ? `Guardado: ${actualizado.nombre} → ${actualizado.email_destino}`
          : `Guardado: ${actualizado.nombre} queda sin correo`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al guardar');
    } finally {
      setSavingId(null);
    }
  }

  async function guardarPendientes() {
    for (const row of rows.filter((r) => r.dirty)) {
      await guardarFila(row);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <PageSpinner />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 pb-10 md:p-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Correos de sucursales</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          A dónde se envían los informes de cada sucursal. Si lo dejás vacío se usa el correo del ERP. Podés poner
          varios separados por coma.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
          {error}
        </div>
      )}

      {successMsg && (
        <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900 dark:border-green-900 dark:bg-green-950 dark:text-green-100">
          {successMsg}
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-2">
          <h2 className="text-lg font-semibold">
            Sucursales
            {sinCorreo > 0 && (
              <span className="ml-2 text-sm font-normal text-amber-700 dark:text-amber-300">
                {sinCorreo} sin correo
              </span>
            )}
          </h2>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void cargar()}>
              <RefreshCw className="mr-1 h-4 w-4" />
              Recargar
            </Button>
            {pendientes > 0 && (
              <Button type="button" size="sm" onClick={() => void guardarPendientes()}>
                <Save className="mr-1 h-4 w-4" />
                Guardar {pendientes} cambio{pendientes === 1 ? '' : 's'}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="p-6 text-sm text-gray-500">No hay sucursales activas.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-slate-800/60">
                    <th className="px-4 py-3 font-medium">ID</th>
                    <th className="px-4 py-3 font-medium">Sucursal</th>
                    <th className="px-4 py-3 font-medium">Correo para informes</th>
                    <th className="px-4 py-3 font-medium">Correo del ERP</th>
                    <th className="px-4 py-3 font-medium text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.sucursal_id} className="border-b border-gray-100 dark:border-gray-800">
                      <td className="px-4 py-3 text-gray-500">{row.sucursal_id}</td>
                      <td className="px-4 py-3 font-medium text-gray-900 dark:text-gray-100">{row.nombre}</td>
                      <td className="px-4 py-3">
                        <input
                          type="text"
                          inputMode="email"
                          autoComplete="off"
                          spellCheck={false}
                          value={row.draft}
                          placeholder={row.email_erp ? `Usa el del ERP` : 'Sin correo'}
                          onChange={(e) => actualizarDraft(row.sucursal_id, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && row.dirty) void guardarFila(row);
                          }}
                          className={`w-full min-w-[240px] rounded-lg border bg-white px-2 py-1.5 dark:bg-slate-900 ${
                            !row.draft.trim() && !row.email_erp
                              ? 'border-amber-400 dark:border-amber-600'
                              : 'border-gray-300 dark:border-gray-600'
                          }`}
                        />
                      </td>
                      <td className="break-all px-4 py-3 text-gray-500 dark:text-gray-400">
                        {row.email_erp || '—'}
                        {row.origen === 'erp' && (
                          <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-800 dark:bg-sky-950 dark:text-sky-200">
                            en uso
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex gap-2">
                          {row.dirty && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => revertirFila(row.sucursal_id)}
                              disabled={savingId === row.sucursal_id}
                            >
                              <RotateCcw className="h-4 w-4" />
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant={row.dirty ? 'primary' : 'outline'}
                            disabled={!row.dirty || savingId === row.sucursal_id}
                            onClick={() => void guardarFila(row)}
                          >
                            {savingId === row.sucursal_id ? '…' : 'Guardar'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
