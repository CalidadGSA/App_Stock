'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { PageSpinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { CategoriaMacro } from '@/lib/inventario/categoria-macro';

type Conteo = { disponibles: number; esperando_ajuste: number; en_inventario_abierto: number };

const OPCIONES: Array<{ valor: CategoriaMacro; etiqueta: string }> = [
  { valor: 'FARMA', etiqueta: 'Farma' },
  { valor: 'BIENESTAR', etiqueta: 'Bienestar' },
  { valor: 'PSICOTROPICOS', etiqueta: 'Psicotrópicos' },
];

export default function NuevoInventarioStockNegativoPage() {
  const router = useRouter();
  const [conteos, setConteos] = useState<Record<CategoriaMacro, Conteo> | null>(null);
  const [maximo, setMaximo] = useState(50);
  const [cargando, setCargando] = useState(true);
  const [elegida, setElegida] = useState<CategoriaMacro | ''>('');
  const [descripcion, setDescripcion] = useState('');
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let vigente = true;
    fetch('/api/inventario/stock-negativo', { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as {
          data?: Record<CategoriaMacro, Conteo>;
          maximo?: number;
          error?: string;
        };
        if (!vigente) return;
        if (!res.ok || !json.data) setError(json.error ?? 'No se pudo leer el stock de la sucursal');
        else {
          setConteos(json.data);
          if (json.maximo) setMaximo(json.maximo);
        }
      })
      .catch(() => {
        if (vigente) setError('No se pudo leer el stock de la sucursal');
      })
      .finally(() => {
        if (vigente) setCargando(false);
      });
    return () => {
      vigente = false;
    };
  }, []);

  async function handleCrear(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setError('');
    if (!elegida) {
      setError('Elegí una categoría.');
      return;
    }
    setCreando(true);
    try {
      const res = await fetch('/api/inventario/stock-negativo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoria_macro: elegida, descripcion: descripcion.trim() || undefined }),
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
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">Inventario stock negativo</h1>
        </div>
      </div>

      <div className="w-full rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-gray-800 dark:bg-slate-900">
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          {cargando ? (
            <PageSpinner />
          ) : (
            <form onSubmit={handleCrear} className="flex flex-col gap-4">
              <div className="flex flex-col gap-2" role="radiogroup" aria-label="Categoría macro">
                <span className="text-sm font-medium text-gray-800 dark:text-gray-200">Categoría macro</span>
                {OPCIONES.map((o) => {
                  const c = conteos?.[o.valor];
                  const cantidad = c?.disponibles ?? 0;
                  const enEspera = (c?.esperando_ajuste ?? 0) + (c?.en_inventario_abierto ?? 0);
                  const activa = elegida === o.valor;
                  const vacia = conteos != null && cantidad === 0;
                  return (
                    <button
                      key={o.valor}
                      type="button"
                      role="radio"
                      aria-checked={activa}
                      disabled={vacia}
                      onClick={() => setElegida(o.valor)}
                      className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-3 text-left text-sm transition ${
                        activa
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : vacia
                            ? 'cursor-not-allowed border-gray-200 text-gray-400 dark:border-gray-800'
                            : 'border-gray-300 text-gray-900 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span className="font-medium">{o.etiqueta}</span>
                      {conteos && (
                        <span className={`text-right text-xs ${activa ? 'text-blue-100' : 'text-gray-500'}`}>
                          {cantidad === 0
                            ? 'nada para contar'
                            : `${cantidad} con stock negativo${cantidad > maximo ? ` · se traen los ${maximo} más negativos` : ''}`}
                          {enEspera > 0 && (
                            <span className="block">
                              {enEspera} ya {enEspera === 1 ? 'contado, espera' : 'contados, esperan'} ajuste
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <Input
                label="Descripción (opcional)"
                value={descripcion}
                onChange={(e) => setDescripcion(e.target.value)}
                placeholder="Ej: góndola 3"
              />

              {error && <p className="text-sm text-red-600">{error}</p>}

              <Button type="submit" disabled={!elegida || creando} loading={creando}>
                Abrir inventario
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
