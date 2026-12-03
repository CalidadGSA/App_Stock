'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { PageSpinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type LaboratorioOpcion = { laboratorio: string; productos: number };

function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

export default function NuevoInventarioLaboratorioPage() {
  const router = useRouter();
  const [laboratorios, setLaboratorios] = useState<LaboratorioOpcion[]>([]);
  const [cargandoLista, setCargandoLista] = useState(true);
  const [buscar, setBuscar] = useState('');
  const [elegido, setElegido] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let vigente = true;
    fetch('/api/inventario/laboratorio', { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as {
          data?: LaboratorioOpcion[];
          error?: string;
        };
        if (!vigente) return;
        if (!res.ok) setError(json.error ?? 'No se pudieron cargar los laboratorios');
        else setLaboratorios(json.data ?? []);
      })
      .catch(() => {
        if (vigente) setError('No se pudieron cargar los laboratorios');
      })
      .finally(() => {
        if (vigente) setCargandoLista(false);
      });
    return () => {
      vigente = false;
    };
  }, []);

  const filtrados = useMemo(() => {
    const q = normalizar(buscar);
    if (!q) return laboratorios;
    return laboratorios.filter((l) => normalizar(l.laboratorio).includes(q));
  }, [buscar, laboratorios]);

  const seleccionado = laboratorios.find((l) => l.laboratorio === elegido) ?? null;

  async function handleCrear(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setError('');
    if (!seleccionado) {
      setError('Elegí un laboratorio.');
      return;
    }
    setCreando(true);
    try {
      const res = await fetch('/api/inventario/laboratorio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          laboratorio: seleccionado.laboratorio,
          descripcion: descripcion.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: { id: string }; error?: string };
      if (!res.ok || !json.data?.id) {
        setError(json.error ?? 'No se pudo abrir el inventario');
        return;
      }
      router.replace(`/inventario/${json.data.id}`);
    } catch {
      setError('No se pudo abrir el inventario');
    } finally {
      setCreando(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <div className="mb-6 flex items-center gap-3">
        <Link href="/dashboard">
          <Button variant="ghost" size="sm" className="gap-1">
            <ArrowLeft className="h-4 w-4" /> Volver
          </Button>
        </Link>
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">Inventario por laboratorio</h1>
          <p className="text-sm text-gray-500">
            Trae todos los productos activos de Farma del laboratorio, en orden alfabético. Lo podés
            cerrar sin terminar: lo que no se contó se quita al cerrar.
          </p>
        </div>
      </div>

      <div className="w-full rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-gray-800 dark:bg-slate-900">
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          {cargandoLista ? (
            <PageSpinner />
          ) : (
            <form onSubmit={handleCrear} className="flex flex-col gap-4">
              <Input
                label="Buscar laboratorio"
                value={buscar}
                onChange={(e) => setBuscar(e.target.value)}
                placeholder="Ej: BAGO"
              />

              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-sm font-medium text-gray-800 dark:text-gray-200">
                  Laboratorio ({filtrados.length})
                </span>
                {/* Lista propia en vez de <select size>: en el celular el select con varias filas
                    no respeta el ancho y los nombres largos se desbordan. */}
                <div
                  role="listbox"
                  aria-label="Laboratorios"
                  className="max-h-[45vh] w-full overflow-y-auto overscroll-contain rounded-lg border border-gray-300 bg-white dark:border-gray-700 dark:bg-slate-900"
                >
                  {filtrados.length === 0 ? (
                    <p className="px-3 py-3 text-sm text-gray-500">Ningún laboratorio coincide.</p>
                  ) : (
                    filtrados.map((l) => {
                      const activo = l.laboratorio === elegido;
                      return (
                        <button
                          key={l.laboratorio}
                          type="button"
                          role="option"
                          aria-selected={activo}
                          onClick={() => setElegido(l.laboratorio)}
                          className={`flex w-full items-start justify-between gap-3 border-b border-gray-100 px-3 py-2.5 text-left text-sm last:border-b-0 dark:border-gray-800 ${
                            activo
                              ? 'bg-blue-600 text-white'
                              : 'text-gray-900 hover:bg-gray-50 dark:text-gray-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span className="min-w-0 break-words">{l.laboratorio}</span>
                          <span
                            className={`shrink-0 tabular-nums text-xs ${
                              activo ? 'text-blue-100' : 'text-gray-500 dark:text-gray-400'
                            }`}
                          >
                            {l.productos}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {seleccionado ? (
                <p className="break-words text-sm text-gray-700 dark:text-gray-300">
                  Se van a cargar <strong>{seleccionado.productos}</strong> productos de{' '}
                  <strong>{seleccionado.laboratorio}</strong>.
                </p>
              ) : null}

              <Input
                label="Descripción (opcional)"
                value={descripcion}
                onChange={(e) => setDescripcion(e.target.value)}
                placeholder="Ej: control de stock por faltantes"
              />

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                  {error}
                </div>
              )}

              <Button type="submit" size="lg" loading={creando} disabled={!seleccionado} className="w-full">
                Abrir inventario
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
