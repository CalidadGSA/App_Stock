'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, Gauge, Receipt, Scale, Target, TrendingDown } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { PageSpinner } from '@/components/ui/spinner';
import { formatDateTime, formatMoneda, formatPorcentaje } from '@/lib/utils';
import {
  calendarioActualArgentina,
  clampAnioMes,
  clampYmNoFuturo,
  mesesCalendarioSeleccionables,
  opcionesAnioHastaActual,
} from '@/lib/vencimientos-mes-anio-filtro';

/** YYYY-MM sin pasarse del mes en curso (al cambiar al año actual, el mes se ajusta). */
function ymDe(anio: number, mes: number): string {
  const c = clampAnioMes(anio, mes);
  return `${c.anio}-${String(c.mes).padStart(2, '0')}`;
}
import type { KpisMensualesSucursal } from '@/lib/kpis/kpis-mensuales';
import { etiquetaClaseMotivo } from '@/lib/legacy-db/motivos-baja';

type Respuesta = KpisMensualesSucursal & {
  sucursal_nombre: string;
  puede_elegir_sucursal: boolean;
  /** Sucursal con la que está logueado el usuario (opción por defecto del selector). */
  sucursal_sesion: { id: string; nombre: string };
};

type SucursalOpcion = { id: string; nombre: string };

const INPUT_CLASS =
  'h-9 rounded-md border border-gray-300 bg-white px-2 text-sm shadow-sm outline-none ring-blue-500 focus:ring-2 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100';

function formatoMesLargo(ym: string): string {
  const [y, m] = ym.split('-').map((n) => parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m)) return ym;
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('es-AR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function pctTexto(v: number | null | undefined): string {
  return v == null ? '—' : `${formatPorcentaje(v)} %`;
}

/** Positivo / negativo / neto en una fila compacta. */
function TrioSigno({
  positivo,
  negativo,
  neto,
  etiquetaPos = 'Positivo',
  etiquetaNeg = 'Negativo',
}: {
  positivo: number;
  negativo: number;
  neto: number;
  etiquetaPos?: string;
  etiquetaNeg?: string;
}) {
  return (
    <div className="grid grid-cols-3 gap-2 text-center">
      <div className="rounded-lg bg-green-50 px-2 py-2 dark:bg-green-950/30">
        <p className="text-[11px] uppercase tracking-wide text-green-700 dark:text-green-300">{etiquetaPos}</p>
        <p className="text-sm font-semibold text-green-800 dark:text-green-200">{formatMoneda(positivo)}</p>
      </div>
      <div className="rounded-lg bg-red-50 px-2 py-2 dark:bg-red-950/30">
        <p className="text-[11px] uppercase tracking-wide text-red-700 dark:text-red-300">{etiquetaNeg}</p>
        <p className="text-sm font-semibold text-red-800 dark:text-red-200">−{formatMoneda(negativo)}</p>
      </div>
      <div className="rounded-lg bg-gray-100 px-2 py-2 dark:bg-gray-800">
        <p className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-300">Neto</p>
        <p
          className={`text-sm font-semibold ${
            neto < 0 ? 'text-red-700 dark:text-red-300' : 'text-gray-900 dark:text-gray-100'
          }`}
        >
          {neto < 0 ? '−' : ''}
          {formatMoneda(Math.abs(neto))}
        </p>
      </div>
    </div>
  );
}

function AvisoFuente({ estado, error }: { estado: 'ok' | 'unavailable' | 'no_aplica'; error?: string }) {
  if (estado === 'ok') return null;
  const esNoAplica = estado === 'no_aplica';
  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
        esNoAplica
          ? 'border-gray-200 bg-gray-50 text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300'
          : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
      }`}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        {esNoAplica ? 'No aplica: ' : 'Onze no disponible: '}
        {error ?? 'sin detalle'}
      </span>
    </div>
  );
}

function Ratio({ label, value, hint }: { label: string; value: number | null; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2 dark:border-gray-700">
      <div>
        <p className="text-xs font-medium text-gray-700 dark:text-gray-300">{label}</p>
        {hint && <p className="text-[11px] text-gray-500 dark:text-gray-400">{hint}</p>}
      </div>
      <p className="text-xl font-bold text-gray-900 dark:text-gray-100">{pctTexto(value)}</p>
    </div>
  );
}

/** Una barra con la marca de lo esperado a la fecha. */
function BarraAvance({
  realPct,
  esperadoPct,
}: {
  realPct: number;
  esperadoPct: number;
}) {
  const atrasado = realPct + 0.05 < esperadoPct;
  return (
    <div className="relative h-3 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-800">
      <div
        className={`h-full rounded-full ${atrasado ? 'bg-amber-500' : 'bg-emerald-500'}`}
        style={{ width: `${Math.min(100, Math.max(0, realPct))}%` }}
      />
      <div
        className="absolute top-0 h-full w-0.5 bg-gray-900 dark:bg-gray-100"
        style={{ left: `${Math.min(100, Math.max(0, esperadoPct))}%` }}
        title={`Esperado: ${formatPorcentaje(esperadoPct)} %`}
      />
    </div>
  );
}

function Desvio({ pp }: { pp: number }) {
  const cls =
    pp < -5
      ? 'text-red-700 dark:text-red-300'
      : pp < 0
        ? 'text-amber-700 dark:text-amber-300'
        : 'text-emerald-700 dark:text-emerald-300';
  return (
    <span className={`font-semibold tabular-nums ${cls}`}>
      {pp > 0 ? '+' : ''}
      {formatPorcentaje(pp)} %
    </span>
  );
}

const ETIQUETA_MACRO: Record<string, string> = {
  FARMA: 'Farma',
  BIENESTAR: 'Bienestar',
  PSICOTROPICOS: 'Psicotrópicos',
};

function KpisMensualesContenido() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const mesMaximo = calendarioActualArgentina().ym;

  const [mes, setMes] = useState(() => clampYmNoFuturo(searchParams.get('mes') ?? '', mesMaximo));
  const [sucursalId, setSucursalId] = useState(() => searchParams.get('sucursal_id') ?? '');
  const [sucursales, setSucursales] = useState<SucursalOpcion[]>([]);
  const [data, setData] = useState<Respuesta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({ mes });
      if (sucursalId) q.set('sucursal_id', sucursalId);
      const res = await fetch(`/api/kpis/mensuales?${q.toString()}`, { cache: 'no-store' });
      const json = (await res.json()) as { data?: Respuesta; error?: string };
      if (!res.ok || !json.data) {
        setError(json.error ?? 'No se pudieron cargar los KPIs');
        setData(null);
        return;
      }
      setData(json.data);
      // Sin permiso para elegir sucursal, la API responde con la de la sesión: limpiar el parámetro.
      const sucursalUrl = json.data.puede_elegir_sucursal ? sucursalId : '';
      if (sucursalUrl !== sucursalId) setSucursalId('');
      const url = new URLSearchParams({ mes });
      if (sucursalUrl) url.set('sucursal_id', sucursalUrl);
      router.replace(`/kpis?${url.toString()}`, { scroll: false });
    } catch {
      setError('Error de red al cargar los KPIs');
    } finally {
      setLoading(false);
    }
  }, [mes, sucursalId, router]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Selector de sucursal solo para admin (la API lo confirma con puede_elegir_sucursal).
  useEffect(() => {
    if (!data?.puede_elegir_sucursal || sucursales.length > 0) return;
    fetch('/api/sucursales')
      .then((r) => r.json())
      .then((j: { data?: SucursalOpcion[] }) => setSucursales(j.data ?? []))
      .catch(() => undefined);
  }, [data?.puede_elegir_sucursal, sucursales.length]);

  const d = data;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">KPIs mensuales</h1>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {d ? `${d.sucursal_nombre} · ${formatoMesLargo(d.ym)}` : 'Diferencias y bajas del mes de la sucursal'}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {d?.puede_elegir_sucursal && (
            <div className="flex flex-col gap-1">
              <label htmlFor="kpi-sucursal" className="text-xs font-medium text-gray-700 dark:text-gray-300">
                Sucursal
              </label>
              <select
                id="kpi-sucursal"
                value={sucursalId}
                onChange={(e) => setSucursalId(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">{d.sucursal_sesion.nombre}</option>
                {sucursales
                  .filter((s) => s.id !== d.sucursal_sesion.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.nombre}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <label htmlFor="kpi-mes" className="text-xs font-medium text-gray-700 dark:text-gray-300">
              Mes
            </label>
            {/* Listas en lugar de <input type="month">: Firefox de escritorio lo muestra como texto. */}
            <div className="flex gap-2">
              <select
                id="kpi-mes"
                aria-label="Mes"
                value={Number(mes.slice(5, 7))}
                onChange={(e) => setMes(ymDe(Number(mes.slice(0, 4)), Number(e.target.value)))}
                className={INPUT_CLASS}
              >
                {mesesCalendarioSeleccionables(Number(mes.slice(0, 4))).map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Año"
                value={Number(mes.slice(0, 4))}
                onChange={(e) => setMes(ymDe(Number(e.target.value), Number(mes.slice(5, 7))))}
                className={INPUT_CLASS}
              >
                {opcionesAnioHastaActual(4).map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {loading && <PageSpinner />}

      {!loading && error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center">
          <p className="text-red-700">{error}</p>
        </div>
      )}

      {!loading && d && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          {/* KPI 1: diferencias vs stock valorizado */}
          <Card className="flex flex-col">
            <CardHeader className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
                <Scale className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">Diferencias de inventario</h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Todos los orígenes · a costo · {d.diferencias.lineas} líneas en {d.diferencias.controles} controles
                </p>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <TrioSigno
                positivo={d.diferencias.positivo}
                negativo={d.diferencias.negativo}
                neto={d.diferencias.neto}
                etiquetaPos="Sobrante"
                etiquetaNeg="Faltante"
              />

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Ratio
                  label="Faltante / inventariado"
                  value={d.ratios.faltantes_sobre_controlado_pct}
                  hint="faltante sobre lo efectivamente inventariado, a costo"
                />
                <Ratio
                  label="Neto / inventariado"
                  value={d.ratios.neto_sobre_controlado_pct}
                  hint="|neto| sobre lo efectivamente inventariado"
                />
              </div>

              <div className="rounded-lg border border-gray-200 px-3 py-2 dark:border-gray-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Scale className="h-4 w-4 text-gray-500" />
                    <p className="text-xs font-medium text-gray-700 dark:text-gray-300">
                      Valorizado de lo inventariado
                    </p>
                  </div>
                  <p className="text-lg font-bold text-gray-900 dark:text-gray-100">
                    {d.controlado.disponible ? formatMoneda(d.controlado.stock_controlado_costo) : '—'}
                  </p>
                </div>
                <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                  {d.controlado.disponible
                    ? `${d.controlado.lineas_controladas.toLocaleString('es-AR')} líneas en ${d.controlado.controles.toLocaleString('es-AR')} controles cerrados del mes` +
                      (d.controlado.sin_valorizar > 0
                        ? ` · ${d.controlado.sin_valorizar} sin valorizar`
                        : '')
                    : 'Falta aplicar la migración 033 en la base gestionstock.'}
                </p>
              </div>

              <div className="rounded-lg border border-gray-200 px-3 py-2 dark:border-gray-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Gauge className="h-4 w-4 text-gray-500" />
                    <p className="text-xs font-medium text-gray-700 dark:text-gray-300">Stock valorizado</p>
                    {d.stock_valorizado.estado === 'ok' && (
                      <Badge
                        variant={
                          d.stock_valorizado.fuente === 'aproximado'
                            ? 'warning'
                            : d.stock_valorizado.fuente === 'snapshot'
                              ? 'info'
                              : 'success'
                        }
                      >
                        {d.stock_valorizado.fuente === 'actual'
                          ? 'stock actual'
                          : d.stock_valorizado.fuente === 'snapshot'
                            ? 'cierre del mes'
                            : 'aprox. (stock de hoy)'}
                      </Badge>
                    )}
                  </div>
                  <p className="text-lg font-bold text-gray-900 dark:text-gray-100">
                    {d.stock_valorizado.estado === 'ok' ? formatMoneda(d.stock_valorizado.valor_costo) : '—'}
                  </p>
                </div>
                {d.stock_valorizado.estado === 'ok' && (
                  <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                    {d.stock_valorizado.productos.toLocaleString('es-AR')} productos ·{' '}
                    {d.stock_valorizado.cajas.toLocaleString('es-AR')} cajas
                    {d.stock_valorizado.sin_ppp
                      ? ' · a costo de Quantio (sin costo PPP)'
                      : ` · a costo PPP ${formatMoneda(d.stock_valorizado.valor_ppp)}`}
                    {d.stock_valorizado.tomado_at ? ` · ${formatDateTime(d.stock_valorizado.tomado_at)}` : ''}
                  </p>
                )}
                <div className="mt-2">
                  <AvisoFuente estado={d.stock_valorizado.estado} error={d.stock_valorizado.error} />
                </div>
              </div>

              {d.diferencias.lineas === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400">Sin diferencias en controles cerrados este mes.</p>
              )}
            </CardContent>
          </Card>

          {/* KPI 2: bajas por motivo vs facturación */}
          <Card className="flex flex-col">
            <CardHeader className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white">
                <TrendingDown className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">Bajas y altas de stock</h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {d.fuente_bajas === 'quantio'
                    ? `Bajas de stock de Quantio por motivo (a costo y precio actuales) · ${d.bajas.lineas} líneas`
                    : `Operaciones de stock Onze por motivo · ${d.bajas.lineas} líneas en ${d.bajas.operaciones} operaciones`}
                </p>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <AvisoFuente estado={d.bajas.estado} error={d.bajas.error} />

              <div>
                <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  A precio de venta
                </p>
                <TrioSigno
                  positivo={d.bajas.pvp.positivo}
                  negativo={d.bajas.pvp.negativo}
                  neto={d.bajas.pvp.neto}
                  etiquetaPos="Altas"
                  etiquetaNeg="Bajas"
                />
              </div>
              <div>
                <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  A costo
                </p>
                <TrioSigno
                  positivo={d.bajas.costo.positivo}
                  negativo={d.bajas.costo.negativo}
                  neto={d.bajas.costo.neto}
                  etiquetaPos="Altas"
                  etiquetaNeg="Bajas"
                />
              </div>

              {/* Mismo número que «Pérdidas $» del tablero: bajas sin las devoluciones recuperables. */}
              <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2 dark:border-rose-900 dark:bg-rose-950/30">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-rose-900 dark:text-rose-200">Pérdida efectiva</p>
                    <p className="text-[11px] text-rose-800/80 dark:text-rose-300/80">
                      Vencidos, roturas, uso interno y egreso de mercadería.
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-bold tabular-nums text-rose-700 dark:text-rose-300">
                      −{formatMoneda(d.bajas.pvp_por_clase.perdida)}
                    </p>
                    <p className="text-[11px] tabular-nums text-rose-800/80 dark:text-rose-300/80">
                      a costo −{formatMoneda(d.bajas.costo_por_clase.perdida)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Ratio
                  label="Pérdidas / facturación"
                  value={d.ratios.perdidas_sobre_facturacion_pct}
                  hint="pérdida efectiva a PVP (como el tablero)"
                />
                <Ratio
                  label="Bajas / facturación"
                  value={d.ratios.bajas_sobre_facturacion_pct}
                  hint="todas las bajas a PVP, con devoluciones"
                />
                <Ratio
                  label="Neto / facturación"
                  value={d.ratios.bajas_neto_sobre_facturacion_pct}
                  hint="|altas − bajas| a PVP"
                />
              </div>

              <div className="rounded-lg border border-gray-200 px-3 py-2 dark:border-gray-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Receipt className="h-4 w-4 text-gray-500" />
                    <p className="text-xs font-medium text-gray-700 dark:text-gray-300">Facturación neta del mes</p>
                  </div>
                  <p className="text-lg font-bold text-gray-900 dark:text-gray-100">
                    {d.facturacion.estado === 'ok' ? formatMoneda(d.facturacion.neta) : '—'}
                  </p>
                </div>
                {d.facturacion.estado === 'ok' && (
                  <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                    {d.facturacion.comprobantes.toLocaleString('es-AR')} comprobantes FV/TF/TK por{' '}
                    {formatMoneda(d.facturacion.ventas_brutas)} − {d.facturacion.notas_credito_comprobantes} NC
                    vinculadas por {formatMoneda(d.facturacion.notas_credito)}
                  </p>
                )}
                <div className="mt-2">
                  <AvisoFuente estado={d.facturacion.estado} error={d.facturacion.error} />
                </div>
              </div>

              {d.bajas.por_motivo.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        <th className="py-1 font-medium">Motivo</th>
                        <th className="py-1 text-right font-medium">Líneas</th>
                        <th className="py-1 text-right font-medium">Cajas</th>
                        <th className="py-1 text-right font-medium">A costo</th>
                        <th className="py-1 text-right font-medium">A PVP</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.bajas.por_motivo.map((m) => {
                        const esBaja = m.alta_baja === 'B';
                        const cls = esBaja ? 'text-red-700 dark:text-red-300' : 'text-green-700 dark:text-green-300';
                        return (
                          <tr key={m.motivo_id} className="border-t border-gray-100 dark:border-gray-800">
                            <td className="py-1.5 text-gray-800 dark:text-gray-200">
                              <span className="mr-2 inline-block w-5 text-center text-[10px] font-bold uppercase text-gray-400">
                                {esBaja ? 'B' : 'A'}
                              </span>
                              {m.descripcion}
                              {esBaja && m.clase !== 'perdida' ? (
                                <span className="ml-1.5 rounded bg-gray-100 px-1 py-px text-[10px] text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                                  {etiquetaClaseMotivo(m.clase)}
                                </span>
                              ) : null}
                            </td>
                            <td className="py-1.5 text-right tabular-nums">{m.lineas}</td>
                            <td className="py-1.5 text-right tabular-nums">{m.cajas.toLocaleString('es-AR')}</td>
                            <td className={`py-1.5 text-right tabular-nums ${cls}`}>
                              {esBaja ? '−' : ''}
                              {formatMoneda(m.valor_costo)}
                            </td>
                            <td className={`py-1.5 text-right tabular-nums ${cls}`}>
                              {esBaja ? '−' : ''}
                              {formatMoneda(m.valor_pvp)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {d.bajas.estado === 'ok' && d.bajas.por_motivo.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400">Sin operaciones de stock este mes.</p>
              )}
            </CardContent>
          </Card>

          {/* KPI 3: avance de inventario esperado vs real */}
          <Card className="flex flex-col xl:col-span-2">
            <CardHeader className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
                <Target className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">Avance de inventario</h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {d.avance_inventario.trimestre} · día hábil{' '}
                  {d.avance_inventario.dias_habiles_transcurridos} de{' '}
                  {d.avance_inventario.dias_habiles_totales}
                </p>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {d.avance_inventario.estado !== 'ok' ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {d.avance_inventario.error ?? 'Sin base de productos para el trimestre.'}
                </p>
              ) : (
                <>
                  <div className="flex flex-col gap-2">
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="flex items-baseline gap-2">
                        <p className="text-3xl font-bold text-gray-900 dark:text-gray-100">
                          {formatPorcentaje(d.avance_inventario.real_pct)} %
                        </p>
                        <p className="text-sm text-gray-500 dark:text-gray-400">
                          vs {formatPorcentaje(d.avance_inventario.esperado_pct)} % esperado
                        </p>
                      </div>
                      <Desvio pp={d.avance_inventario.desvio_pp} />
                    </div>
                    <BarraAvance
                      realPct={d.avance_inventario.real_pct}
                      esperadoPct={d.avance_inventario.esperado_pct}
                    />
                    <p className="text-[11px] text-gray-500 dark:text-gray-400">
                      {d.avance_inventario.inventariados.toLocaleString('es-AR')} conteos hechos de{' '}
                      {d.avance_inventario.esperado.toLocaleString('es-AR')} esperados a la fecha {' '}
                      {d.avance_inventario.fuente !== 'actual' ? (
                        <>
                          {' '}
                          ·{' '}
                          <Badge variant={d.avance_inventario.fuente === 'snapshot' ? 'info' : 'warning'}>
                            {d.avance_inventario.fuente === 'snapshot'
                              ? 'cierre del mes'
                              : 'aprox. (avance de hoy)'}
                          </Badge>
                        </>
                      ) : null}
                    </p>
                  </div>

                  <div className="flex flex-col gap-3">
                    {d.avance_inventario.por_macro.map((m) => (
                      <div key={m.macro} className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="font-medium text-gray-700 dark:text-gray-300">
                            {ETIQUETA_MACRO[m.macro] ?? m.macro}
                          </span>
                          <span className="text-gray-500 dark:text-gray-400">
                            {m.inventariados.toLocaleString('es-AR')} /{' '}
                            {m.esperado.toLocaleString('es-AR')} esperados · <Desvio pp={m.desvio_pp} />
                          </span>
                        </div>
                        <BarraAvance realPct={m.real_pct} esperadoPct={m.esperado_pct} />
                      </div>
                    ))}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

        </div>
      )}

      {!loading && d && (
        <p className="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
          Diferencias: controles cerrados en el mes (fecha de cierre), diferencia en cajas × costo de lista.
          Stock valorizado: onze_center.stock × costo de lista (misma base); para meses cerrados se usa el
          último valor guardado del mes. Bajas: stock_operaciones por motivo, signo según alta/baja, costo y
          PVP de cada línea. Facturación: FV/TF/TK del mes menos notas de crédito vinculadas a esas ventas
          (las NC a obras sociales no descuentan). Avance de inventario: el esperado es la fracción de días
          hábiles del trimestre ya transcurridos, así que arranca en 0 % y llega a 100 % el último día; el
          real cuenta productos inventariados, y en psicotrópicos las vueltas completas de la sucursal.
        </p>
      )}
    </div>
  );
}

export default function KpisMensualesPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <KpisMensualesContenido />
    </Suspense>
  );
}
