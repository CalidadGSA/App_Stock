'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { PageSpinner } from '@/components/ui/spinner';
import {
  etiquetaFiltroTipoControlInventario,
  etiquetaTipoControlInventario,
  inferirTipoControlInventario,
  type TipoControlInventario,
} from '@/lib/inventario/tipo-control';
import { CATEGORIAS_MACRO, CATEGORIA_MACRO_SIN_PADRON } from '@/lib/inventario/categoria-macro';
import { MOTIVOS_INVENTARIO_OCASIONAL } from '@/lib/inventario/motivos-ocasional';
import { cn, formatDateTime } from '@/lib/utils';
import type { ControlInventario } from '@/types';
import { ArrowLeft } from 'lucide-react';
import {
  CollapsibleFiltrosPanel,
  FiltrosToggleButton,
} from '@/components/list/CollapsibleFiltros';
import { guardarFiltrosEnUrl, paginaDesdeUrl } from '@/lib/ui/filtros-en-url';

type OperadorOpcion = { id: number; nombre: string };

/**
 * Filtros del listado. Cada clave es también el parámetro de la URL y del API; vacío = sin
 * filtro. Viven en la URL para conservarse al entrar a un control y volver.
 */
const CLAVES_FILTRO = [
  'desde',
  'hasta',
  'fecha_por',
  'tipo',
  'estado',
  'operador',
  'macro',
  'origen',
  'motivo',
  'diferencias',
  'producto',
  'q',
] as const;
type Filtros = Record<(typeof CLAVES_FILTRO)[number], string>;

function filtrosDesdeUrl(sp: { get(k: string): string | null }): Filtros {
  const f = {} as Filtros;
  for (const k of CLAVES_FILTRO) f[k] = sp.get(k) ?? '';
  return f;
}

/** `fecha_por` solo cambia cómo se leen las fechas: no cuenta como filtro aparte. */
function contarFiltrosActivos(f: Filtros): number {
  return CLAVES_FILTRO.filter((k) => k !== 'fecha_por' && f[k].trim() !== '').length;
}

const CLASE_SELECT =
  'w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20';

function SelectFiltro({
  label,
  value,
  onChange,
  children,
  className = '',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="text-sm font-medium text-gray-700">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${CLASE_SELECT} ${className}`}
      >
        {children}
      </select>
    </div>
  );
}

export default function InventarioListPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [items, setItems] = useState<ControlInventario[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(() => paginaDesdeUrl(searchParams.get('page')));
  const [hasMore, setHasMore] = useState(false);
  const [filtros, setFiltros] = useState<Filtros>(() => filtrosDesdeUrl(searchParams));
  const [operadoresOpciones, setOperadoresOpciones] = useState<OperadorOpcion[]>([]);
  const [tiposOpciones, setTiposOpciones] = useState<TipoControlInventario[]>([]);
  const [puedeFiltrarOrigen, setPuedeFiltrarOrigen] = useState(false);
  const [filtrosAbiertos, setFiltrosAbiertos] = useState(false);
  const omitirDebounceFiltros = useRef(true);
  const cargarSeq = useRef(0);

  const setFiltro = (k: keyof Filtros) => (v: string) =>
    setFiltros((prev) => ({ ...prev, [k]: v }));

  async function cargar(p = 1, f: Filtros = filtros) {
    const seq = ++cargarSeq.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      params.set('page', String(p));
      params.set('pageSize', '20');
      for (const k of CLAVES_FILTRO) {
        const v = f[k].trim();
        if (v) params.set(k, v);
      }

      const res = await fetch(`/api/inventario?${params.toString()}`);
      const json = (await res.json()) as {
        data?: ControlInventario[];
        error?: string;
        total?: number;
        pageSize?: number;
        operadores?: OperadorOpcion[];
        tipos?: TipoControlInventario[];
        puede_filtrar_origen?: boolean;
      };
      if (seq !== cargarSeq.current) return;
      if (!res.ok) {
        setError(json.error ?? 'Error al cargar inventarios');
        return;
      }
      setItems(json.data ?? []);
      if (Array.isArray(json.operadores)) setOperadoresOpciones(json.operadores);
      if (Array.isArray(json.tipos)) setTiposOpciones(json.tipos);
      setPuedeFiltrarOrigen(Boolean(json.puede_filtrar_origen));
      guardarFiltrosEnUrl({
        ...Object.fromEntries(CLAVES_FILTRO.map((k) => [k, f[k].trim()])),
        page: p > 1 ? p : null,
      });
      const total = json.total ?? (json.data?.length ?? 0);
      const pageSize = json.pageSize ?? 20;
      setHasMore(p * pageSize < total);
      setPage(p);
    } catch {
      if (seq !== cargarSeq.current) return;
      setError('Error al cargar inventarios');
    } finally {
      if (seq === cargarSeq.current) setLoading(false);
    }
  }

  useEffect(() => {
    void cargar(page, filtrosDesdeUrl(searchParams));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Los filtros se aplican solos (debounce) para no forzar «Aplicar» en cada cambio.
  useEffect(() => {
    if (omitirDebounceFiltros.current) {
      omitirDebounceFiltros.current = false;
      return;
    }
    const t = window.setTimeout(() => {
      void cargar(1, filtros);
    }, 350);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtros]);

  function handleLimpiarFiltros() {
    setFiltros(filtrosDesdeUrl(new URLSearchParams()));
  }

  const filtrosActivos = contarFiltrosActivos(filtros);
  const hayFechas = Boolean(filtros.desde || filtros.hasta);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => router.back()}
            aria-label="Volver"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-gray-200 bg-white text-sm text-gray-700 hover:bg-gray-50"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">Inventarios</h1>
        </div>
      </div>

      <Card className={cn('relative', filtrosAbiertos ? 'z-10 overflow-visible' : 'overflow-hidden')}>
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <h2 className="font-semibold text-gray-900">Controles de inventario</h2>
          <FiltrosToggleButton
            abierto={filtrosAbiertos}
            onClick={() => setFiltrosAbiertos((v) => !v)}
            activos={filtrosActivos}
          />
        </CardHeader>
        <CardContent className="relative min-h-[12rem] overflow-visible p-0">
          <CollapsibleFiltrosPanel
            abierto={filtrosAbiertos}
            onCerrar={() => setFiltrosAbiertos(false)}
            altoFijo
            descripcion="Se aplican solos. Filtrá por fechas, tipo, estado, operador, macro, diferencias o un producto contado."
          >
            <div className="grid w-full grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              <Input
                label="Producto"
                placeholder="Código de barras o nombre"
                value={filtros.producto}
                onChange={(e) => setFiltro('producto')(e.target.value)}
              />
              <Input
                label="Descripción"
                placeholder="Laboratorio, referencia…"
                value={filtros.q}
                onChange={(e) => setFiltro('q')(e.target.value)}
              />
              <Input
                label="Desde"
                type="date"
                value={filtros.desde}
                onChange={(e) => setFiltro('desde')(e.target.value)}
              />
              <Input
                label="Hasta"
                type="date"
                value={filtros.hasta}
                onChange={(e) => setFiltro('hasta')(e.target.value)}
              />
              {hayFechas ? (
                <SelectFiltro label="Fechas por" value={filtros.fecha_por} onChange={setFiltro('fecha_por')}>
                  <option value="">Inicio</option>
                  <option value="cierre">Cierre</option>
                </SelectFiltro>
              ) : null}
              <SelectFiltro label="Tipo" value={filtros.tipo} onChange={setFiltro('tipo')}>
                <option value="">Todos</option>
                {tiposOpciones.map((t) => (
                  <option key={t} value={t}>
                    {etiquetaFiltroTipoControlInventario(t)}
                  </option>
                ))}
              </SelectFiltro>
              <SelectFiltro label="Estado" value={filtros.estado} onChange={setFiltro('estado')}>
                <option value="">Todos</option>
                <option value="en_progreso">En progreso</option>
                <option value="cerrado">Cerrado</option>
              </SelectFiltro>
              <SelectFiltro label="Operador" value={filtros.operador} onChange={setFiltro('operador')}>
                <option value="">Todos</option>
                {operadoresOpciones.map((op) => (
                  <option key={op.id} value={String(op.id)}>
                    {op.nombre}
                  </option>
                ))}
              </SelectFiltro>
              <SelectFiltro label="Macro" value={filtros.macro} onChange={setFiltro('macro')}>
                <option value="">Todas</option>
                {CATEGORIAS_MACRO.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                <option value={CATEGORIA_MACRO_SIN_PADRON}>Sin padrón</option>
              </SelectFiltro>
              <SelectFiltro label="Motivo" value={filtros.motivo} onChange={setFiltro('motivo')}>
                <option value="">Todos</option>
                {MOTIVOS_INVENTARIO_OCASIONAL.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </SelectFiltro>
              <SelectFiltro
                label="Diferencias"
                value={filtros.diferencias}
                onChange={setFiltro('diferencias')}
              >
                <option value="">Todas</option>
                <option value="con">Con diferencias</option>
                <option value="sin_ajustar">Con diferencias sin ajustar</option>
              </SelectFiltro>
              {puedeFiltrarOrigen ? (
                <SelectFiltro label="Origen" value={filtros.origen} onChange={setFiltro('origen')}>
                  <option value="">Todos</option>
                  <option value="Sucursal">Sucursal</option>
                  <option value="Auditoria">Auditoría</option>
                </SelectFiltro>
              ) : null}
              {filtrosActivos > 0 ? (
                <div className="flex items-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleLimpiarFiltros}
                    disabled={loading}
                  >
                    Limpiar
                  </Button>
                </div>
              ) : null}
            </div>
          </CollapsibleFiltrosPanel>
          {loading ? (
            <div className="py-6">
              <PageSpinner />
            </div>
          ) : error ? (
            <p className="px-5 py-4 text-sm text-red-600">{error}</p>
          ) : items.length === 0 ? (
            <p className="px-5 py-4 text-sm text-gray-400">
              No hay controles de inventario registrados con esos filtros.
            </p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {items.map((inv) => {
                const tipoEtiqueta = etiquetaTipoControlInventario(
                  inferirTipoControlInventario(inv)
                );
                // El join de operadores puede venir con distinta capitalización según la consulta.
                const operadorJoin = inv as { operadores?: { nombrecompleto?: string; nombreCompleto?: string } | null };
                const operadorNombreCompleto =
                  operadorJoin.operadores?.nombrecompleto ??
                  operadorJoin.operadores?.nombreCompleto ??
                  '';
                return (
                  <li key={inv.id}>
                    <Link
                      href={`/inventario/${inv.id}`}
                      className="flex items-center justify-between px-5 py-3 hover:bg-gray-50 transition-colors"
                    >
                      <div className="flex flex-col gap-0.5">
                        <p className="text-sm font-medium text-gray-800">
                          {formatDateTime(inv.fecha_inicio)}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2">
                          <Badge
                            variant="outline"
                            className="text-[10px] px-1.5 py-0 border-gray-300 text-gray-700"
                          >
                            {tipoEtiqueta}
                          </Badge>
                          {inv.categoria_macro && (
                            <Badge
                              variant="outline"
                              className="text-[10px] px-1.5 py-0 border-gray-300 text-gray-700"
                            >
                              {inv.categoria_macro}
                            </Badge>
                          )}
                          {inv.motivo && (
                            <Badge
                              variant="outline"
                              className="text-[10px] px-1.5 py-0 border-amber-300 text-amber-800"
                            >
                              {inv.motivo}
                            </Badge>
                          )}
                          {inv.descripcion && (
                            <p className="text-xs text-gray-500 truncate max-w-[220px]">
                              {inv.descripcion}
                            </p>
                          )}
                        </div>
                        {operadorNombreCompleto && (
                          <p className="text-[11px] text-gray-500">
                            Operador: {operadorNombreCompleto}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={
                            inv.estado === 'cerrado' ? 'success' : 'warning'
                          }
                        >
                          {inv.estado === 'cerrado' ? 'Cerrado' : 'En progreso'}
                        </Badge>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center justify-between gap-3">
        <Button
          size="sm"
          variant="outline"
          disabled={page <= 1 || loading}
          onClick={() => void cargar(page - 1)}
        >
          Página anterior
        </Button>
        <p className="text-xs text-gray-500">Página {page}</p>
        <Button
          size="sm"
          variant="outline"
          disabled={!hasMore || loading}
          onClick={() => void cargar(page + 1)}
        >
          Página siguiente
        </Button>
      </div>
    </div>
  );
}
