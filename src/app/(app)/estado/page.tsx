'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardX,
  FileWarning,
  PackageX,
  Printer,
  Receipt,
  Search,
  Truck,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import {
  AvisoFuente,
  Encabezado,
  INPUT_CLASS,
  TD,
  TH,
  type Seccion,
  type SucursalOpcion,
} from '@/components/estado/estado-ui';
import { PageSpinner } from '@/components/ui/spinner';
import { formatDate, formatMoneda, formatPorcentaje } from '@/lib/utils';
import type { EnvioPendiente, ValePendiente } from '@/lib/estado/pendientes-onze';
import type { FacturaSinCargar, ResumenFacturasSinCargar } from '@/lib/estado/facturas-sin-erp';
import type {
  FacturaCargadaConDiferencia,
  ResumenFacturasConDiferencia,
  TipoDiferenciaCarga,
} from '@/lib/estado/facturas-con-diferencia';
import type {
  LineaQuiebre,
  QuiebresSucursal,
  ResumenQuiebresSucursal,
  TipoAlertaStock,
} from '@/lib/estado/quiebres';
import type { CategoriaMacro } from '@/lib/inventario/categoria-stock';
import { descargarPdfQuiebres } from '@/lib/estado/pdf-quiebres';
import {
  esRepuesto,
  textoAccion,
  textoExcluido,
  tooltipAccion,
  tooltipExcluido,
} from '@/lib/estado/quiebres-textos';

type Respuesta = {
  sucursal_id: number;
  sucursal_nombre: string;
  puede_elegir_sucursal: boolean;
  sucursal_sesion: { id: string; nombre: string };
  desde_pendientes: string;
  envios: Seccion<EnvioPendiente[]>;
  vales: Seccion<ValePendiente[]>;
  quiebres: Seccion<QuiebresSucursal>;
  resumen_quiebres: Seccion<ResumenQuiebresSucursal[]> | null;
  facturas_sin_cargar: Seccion<FacturaSinCargar[]>;
  resumen_facturas_sin_cargar: Seccion<ResumenFacturasSinCargar[]> | null;
  facturas_con_diferencia: Seccion<FacturaCargadaConDiferencia[]>;
  resumen_facturas_con_diferencia: Seccion<ResumenFacturasConDiferencia> | null;
  puede_descartar_cargadas: boolean;
  dias_facturas_con_diferencia: number;
  nombres_productos: Record<string, string>;
  nombres_sucursales: Record<string, string>;
};

/** Tablas desde `md`; en el celular, fichas apiladas. */
const SOLO_ESCRITORIO = 'hidden md:block';
const SOLO_MOVIL = 'md:hidden';

/** Días corridos desde una fecha YYYY-MM-DD hasta hoy (hora local). */
function diasDesde(ymd: string): number {
  const [y, m, d] = ymd.split('-').map((x) => parseInt(x, 10));
  if (!y || !m || !d) return 0;
  const hoy = new Date();
  const base = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  return Math.max(0, Math.round((base - Date.UTC(y, m - 1, d)) / 86_400_000));
}

function plural(n: number, singular: string, pluralTexto = `${singular}s`): string {
  return n === 1 ? singular : pluralTexto;
}

function BadgeDias({ dias }: { dias: number }) {
  const cls =
    dias > 7
      ? 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-200'
      : dias > 2
        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
        : 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300';
  return (
    <span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}>
      {dias === 0 ? 'hoy' : `${dias} ${plural(dias, 'día')}`}
    </span>
  );
}

/** Contador redondo del encabezado de cada sección. */
function Contador({ n, tono }: { n: number; tono: 'ok' | 'alerta' | 'neutro' }) {
  const cls =
    tono === 'ok'
      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
      : tono === 'alerta'
        ? 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-200'
        : 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200';
  return (
    <span className={`inline-flex min-w-8 justify-center rounded-full px-2.5 py-1 text-sm font-bold tabular-nums ${cls}`}>
      {n.toLocaleString('es-AR')}
    </span>
  );
}

function Vacio({ texto }: { texto: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-3 text-sm text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
      <CheckCircle2 className="h-4 w-4 shrink-0" />
      {texto}
    </div>
  );
}

function ListaProductos({
  productos,
  nombres,
}: {
  productos: Array<{ idproducto: string; cajas: number; unidades: number }>;
  nombres: Record<string, string>;
}) {
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-gray-600 dark:text-gray-400">
      {productos.map((p, i) => (
        <li key={`${p.idproducto}-${i}`}>
          <span className="font-medium text-gray-800 dark:text-gray-200">
            {p.cajas}
            {p.unidades > 0 ? ` + ${p.unidades} un.` : ''}
          </span>{' '}
          × {nombres[String(Number(p.idproducto))] || `Producto ${p.idproducto}`}
        </li>
      ))}
    </ul>
  );
}

// ── Resumen de arriba ────────────────────────────────────────────────────────

type Tono = 'ok' | 'pendiente' | 'urgente' | 'info' | 'sin_dato';

const TONO_TARJETA: Record<Tono, { caja: string; numero: string; icono: string }> = {
  ok: {
    caja: 'border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/30',
    numero: 'text-emerald-800 dark:text-emerald-200',
    icono: 'bg-emerald-600',
  },
  pendiente: {
    caja: 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30',
    numero: 'text-amber-800 dark:text-amber-200',
    icono: 'bg-amber-500',
  },
  urgente: {
    caja: 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30',
    numero: 'text-red-800 dark:text-red-200',
    icono: 'bg-red-600',
  },
  info: {
    caja: 'border-indigo-200 bg-indigo-50 dark:border-indigo-900 dark:bg-indigo-950/30',
    numero: 'text-indigo-900 dark:text-indigo-100',
    icono: 'bg-indigo-600',
  },
  sin_dato: {
    caja: 'border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-900',
    numero: 'text-gray-400',
    icono: 'bg-gray-400',
  },
};

/** Sin pendientes → ok; alguno de más de 7 días → urgente; si no, pendiente. */
function tonoPorAntiguedad(dias: number[]): Tono {
  if (dias.length === 0) return 'ok';
  return dias.some((d) => d > 7) ? 'urgente' : 'pendiente';
}

function TarjetaResumenRapido({
  href,
  icono,
  titulo,
  valor,
  detalle,
  tono,
}: {
  href: string;
  icono: React.ReactNode;
  titulo: string;
  valor: string;
  detalle: string;
  tono: Tono;
}) {
  const t = TONO_TARJETA[tono];
  return (
    <a
      href={href}
      className={`flex flex-col gap-2 rounded-xl border p-3 transition hover:shadow-md sm:p-4 ${t.caja}`}
    >
      <div className="flex items-center gap-2">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white ${t.icono}`}>
          {icono}
        </span>
        <span className="text-xs font-medium leading-tight text-gray-700 dark:text-gray-300">{titulo}</span>
      </div>
      <span className={`text-2xl font-bold tabular-nums sm:text-3xl ${t.numero}`}>{valor}</span>
      <span className="text-[11px] leading-tight text-gray-500 dark:text-gray-400">{detalle}</span>
    </a>
  );
}

function ResumenRapido({ d }: { d: Respuesta }) {
  const envios = d.envios.estado === 'ok' ? d.envios.data : null;
  const vales = d.vales.estado === 'ok' ? d.vales.data : null;
  const facturas = d.facturas_sin_cargar.estado === 'ok' ? d.facturas_sin_cargar.data : null;
  const conDif =
    d.facturas_con_diferencia.estado === 'ok' ? d.facturas_con_diferencia.data.filter((f) => !f.descartada) : null;
  const q = d.quiebres.estado === 'ok' ? d.quiebres.data : null;
  const icono = 'h-4 w-4';

  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <TarjetaResumenRapido
        href="#envios"
        icono={<Truck className={icono} />}
        titulo="Envíos sin recibir"
        valor={envios ? String(envios.length) : '—'}
        detalle={
          envios
            ? envios.length > 0
              ? `el más viejo hace ${Math.max(...envios.map((e) => diasDesde(e.fecha_envio)))} días`
              : 'todo recibido'
            : 'sin dato'
        }
        tono={envios ? tonoPorAntiguedad(envios.map((e) => diasDesde(e.fecha_envio))) : 'sin_dato'}
      />
      <TarjetaResumenRapido
        href="#vales"
        icono={<Receipt className={icono} />}
        titulo="Pendientes de entrega"
        valor={vales ? String(vales.length) : '—'}
        detalle={
          vales ? (vales.length > 0 ? `${plural(vales.length, 'vale')} sin entregar` : 'todo entregado') : 'sin dato'
        }
        tono={vales ? tonoPorAntiguedad(vales.map((v) => diasDesde(v.fecha))) : 'sin_dato'}
      />
      <TarjetaResumenRapido
        href="#facturas"
        icono={<FileWarning className={icono} />}
        titulo="Facturas sin cargar"
        valor={facturas ? String(facturas.length) : '—'}
        detalle={
          facturas
            ? facturas.length > 0
              ? `la más vieja hace ${Math.max(...facturas.map((f) => f.dias))} días`
              : 'todo cargado'
            : 'sin dato'
        }
        tono={facturas ? tonoPorAntiguedad(facturas.map((f) => f.dias)) : 'sin_dato'}
      />
      <TarjetaResumenRapido
        href="#cargadas-con-diferencia"
        icono={<ClipboardX className={icono} />}
        titulo="Cargadas con diferencia"
        valor={conDif ? String(conDif.length) : '—'}
        detalle={
          conDif
            ? conDif.length > 0
              ? `facturas, últimos ${d.dias_facturas_con_diferencia} días`
              : `sin diferencias en ${d.dias_facturas_con_diferencia} días`
            : 'sin dato'
        }
        tono={conDif ? (conDif.length > 0 ? 'pendiente' : 'ok') : 'sin_dato'}
      />
      <TarjetaResumenRapido
        href="#quiebres"
        icono={<PackageX className={icono} />}
        titulo="Quiebres de stock"
        valor={q?.pedido ? String(q.quiebres) : '—'}
        detalle={
          q?.pedido
            ? `tasa ${q.tasa == null ? '—' : `${formatPorcentaje(q.tasa * 100)} %`}`
            : q
              ? 'pedido de hoy sin calcular'
              : 'sin dato'
        }
        tono={q?.pedido ? 'info' : 'sin_dato'}
      />
    </div>
  );
}

// ── Envíos ───────────────────────────────────────────────────────────────────

function TarjetaEnvios({ d }: { d: Respuesta }) {
  const [abierto, setAbierto] = useState<number | null>(null);
  const s = d.envios;
  const envios = s.estado === 'ok' ? s.data : [];
  const valor = envios.reduce((a, e) => a + e.valor, 0);
  const origen = (id: number) => d.nombres_sucursales[String(id)] ?? `Sucursal ${id}`;

  const botonProductos = (e: EnvioPendiente) => {
    const expandido = abierto === e.id_envio;
    return (
      <>
        <button
          type="button"
          onClick={() => setAbierto(expandido ? null : e.id_envio)}
          className="inline-flex items-center gap-1 text-left text-sm font-medium text-blue-700 hover:underline dark:text-blue-300"
        >
          {expandido ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
          {e.descripcion || 'Sin descripción'} ({e.productos.length} {plural(e.productos.length, 'producto')})
        </button>
        {expandido && <ListaProductos productos={e.productos} nombres={d.nombres_productos} />}
      </>
    );
  };

  return (
    <Card id="envios" className="scroll-mt-20">
      <Encabezado
        icono={<Truck className="h-5 w-5" />}
        titulo="Envíos interfarmacia sin recibir"
        subtitulo="Enviados a la sucursal y todavía sin confirmar la recepción"
        extra={s.estado === 'ok' ? <Contador n={envios.length} tono={envios.length ? 'alerta' : 'ok'} /> : undefined}
      />
      <CardContent className="flex flex-col gap-3 px-4 sm:px-5">
        <AvisoFuente s={s} fuente="Onze" />
        {s.estado === 'ok' &&
          (envios.length === 0 ? (
            <Vacio texto="No hay envíos esperando recepción." />
          ) : (
            <>
              <p className="text-sm text-gray-600 dark:text-gray-400">{formatMoneda(valor)} a costo, en camino.</p>
              <ul className={`${SOLO_MOVIL} divide-y divide-gray-100 dark:divide-gray-800`}>
                {envios.map((e) => (
                  <li key={e.id_envio} className="flex flex-col gap-1 py-3 first:pt-0">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-gray-900 dark:text-gray-100">Desde {origen(e.suc_origen)}</span>
                      <BadgeDias dias={diasDesde(e.fecha_envio)} />
                    </div>
                    <span className="text-xs text-gray-500">
                      N.º {e.numero ?? '—'} · {formatDate(e.fecha_envio)} · {e.cajas} {plural(e.cajas, 'caja')} ·{' '}
                      {formatMoneda(e.valor)}
                    </span>
                    <div>{botonProductos(e)}</div>
                  </li>
                ))}
              </ul>
              <div className={`${SOLO_ESCRITORIO} overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800`}>
                <table className="w-full">
                  <thead className="bg-gray-50 dark:bg-gray-900">
                    <tr>
                      <th className={TH}>Enviado</th>
                      <th className={TH}>N.º</th>
                      <th className={TH}>Desde</th>
                      <th className={TH}>Descripción / productos</th>
                      <th className={`${TH} text-right`}>Cajas</th>
                      <th className={`${TH} text-right`}>Valor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {envios.map((e) => (
                      <tr key={e.id_envio}>
                        <td className={`${TD} whitespace-nowrap`}>
                          <div>{formatDate(e.fecha_envio)}</div>
                          <BadgeDias dias={diasDesde(e.fecha_envio)} />
                        </td>
                        <td className={`${TD} whitespace-nowrap tabular-nums`}>{e.numero ?? '—'}</td>
                        <td className={TD}>{origen(e.suc_origen)}</td>
                        <td className={TD}>{botonProductos(e)}</td>
                        <td className={`${TD} text-right tabular-nums`}>{e.cajas}</td>
                        <td className={`${TD} text-right tabular-nums`}>{formatMoneda(e.valor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ))}
      </CardContent>
    </Card>
  );
}

// ── Vales ────────────────────────────────────────────────────────────────────

function TarjetaVales({ d }: { d: Respuesta }) {
  const s = d.vales;
  const vales = s.estado === 'ok' ? s.data : [];
  const cajas = vales.reduce((a, v) => a + v.cajas, 0);
  return (
    <Card id="vales" className="scroll-mt-20">
      <Encabezado
        icono={<Receipt className="h-5 w-5" />}
        titulo="Pendientes de entrega"
        subtitulo="Vales generados por la sucursal que todavía no se entregaron"
        extra={s.estado === 'ok' ? <Contador n={vales.length} tono={vales.length ? 'alerta' : 'ok'} /> : undefined}
      />
      <CardContent className="flex flex-col gap-3 px-4 sm:px-5">
        <AvisoFuente s={s} fuente="Onze" />
        {s.estado === 'ok' &&
          (vales.length === 0 ? (
            <Vacio texto="No hay vales pendientes de entrega." />
          ) : (
            <>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {cajas} {plural(cajas, 'unidad', 'unidades')} por entregar.
              </p>
              <ul className={`${SOLO_MOVIL} divide-y divide-gray-100 dark:divide-gray-800`}>
                {vales.map((v) => (
                  <li key={v.id_comprobante} className="flex flex-col gap-1 py-3 first:pt-0">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono text-xs font-medium text-gray-900 dark:text-gray-100">{v.comprobante}</span>
                      <BadgeDias dias={diasDesde(v.fecha)} />
                    </div>
                    <span className="text-xs text-gray-500">{formatDate(v.fecha)}</span>
                    <ListaProductos productos={v.productos} nombres={d.nombres_productos} />
                  </li>
                ))}
              </ul>
              <div className={`${SOLO_ESCRITORIO} overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800`}>
                <table className="w-full">
                  <thead className="bg-gray-50 dark:bg-gray-900">
                    <tr>
                      <th className={TH}>Fecha</th>
                      <th className={TH}>Comprobante</th>
                      <th className={TH}>Productos</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {vales.map((v) => (
                      <tr key={v.id_comprobante}>
                        <td className={`${TD} whitespace-nowrap`}>
                          <div>{formatDate(v.fecha)}</div>
                          <BadgeDias dias={diasDesde(v.fecha)} />
                        </td>
                        <td className={`${TD} whitespace-nowrap font-mono text-xs`}>{v.comprobante}</td>
                        <td className={TD}>
                          <ListaProductos productos={v.productos} nombres={d.nombres_productos} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ))}
      </CardContent>
    </Card>
  );
}

// ── Facturas sin cargar ──────────────────────────────────────────────────────

/** Fila de un resumen por sucursal (admin): sirve igual en el celular y en la compu. */
function FilaSucursal({
  nombre,
  onClick,
  derecha,
  debajo,
}: {
  nombre: string;
  onClick: () => void;
  derecha: React.ReactNode;
  debajo?: React.ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-gray-50 dark:hover:bg-gray-800/50"
      >
        <span className="min-w-0">
          <span className="block truncate font-medium text-blue-700 dark:text-blue-300">{nombre}</span>
          {debajo && <span className="block text-[11px] text-gray-500">{debajo}</span>}
        </span>
        <span className="shrink-0">{derecha}</span>
      </button>
    </li>
  );
}

function TarjetaFacturas({ d, onElegir }: { d: Respuesta; onElegir: (id: string) => void }) {
  const s = d.facturas_sin_cargar;
  const facturas = s.estado === 'ok' ? s.data : [];
  const resumen = d.resumen_facturas_sin_cargar;
  const total = facturas.reduce((a, f) => a + (f.total ?? 0), 0);
  const sinImporte = facturas.filter((f) => f.total == null).length;
  return (
    <Card id="facturas" className="scroll-mt-20">
      <Encabezado
        icono={<FileWarning className="h-5 w-5" />}
        titulo="Facturas sin cargar en el ERP"
        subtitulo="Facturas de droguería con 2 días o más que todavía no se cargaron"
        extra={s.estado === 'ok' ? <Contador n={facturas.length} tono={facturas.length ? 'alerta' : 'ok'} /> : undefined}
      />
      <CardContent className="flex flex-col gap-3 px-4 sm:px-5">
        <AvisoFuente s={s} fuente="Abastecimiento" />
        {s.estado === 'ok' &&
          (facturas.length === 0 ? (
            <Vacio texto="No hay facturas atrasadas por cargar." />
          ) : (
            <>
              {(total > 0 || sinImporte > 0) && (
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  {total > 0 ? `${formatMoneda(total)} por cargar` : ''}
                  {sinImporte > 0 ? ` (${sinImporte} sin importe informado)` : ''}.
                </p>
              )}
              <ul className={`${SOLO_MOVIL} divide-y divide-gray-100 dark:divide-gray-800`}>
                {facturas.map((f) => (
                  <li key={f.id} className="flex flex-col gap-1 py-3 first:pt-0">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-gray-900 dark:text-gray-100">{f.drogueria}</span>
                      <span className="text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-100">
                        {f.total == null ? '—' : formatMoneda(f.total)}
                      </span>
                    </div>
                    <span className="font-mono text-xs text-gray-700 dark:text-gray-300">{f.comprobante}</span>
                    {f.transfer_de && <span className="text-[11px] text-gray-500">Transfer de {f.transfer_de}</span>}
                    <div className="flex items-center gap-2 text-xs text-gray-500">
                      Emitida el {formatDate(f.fecha_emision)} <BadgeDias dias={f.dias} />
                    </div>
                  </li>
                ))}
              </ul>
              <div className={`${SOLO_ESCRITORIO} overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800`}>
                <table className="w-full">
                  <thead className="bg-gray-50 dark:bg-gray-900">
                    <tr>
                      <th className={TH}>Droguería</th>
                      <th className={TH}>Comprobante</th>
                      <th className={TH}>Emisión</th>
                      <th className={`${TH} text-right`}>Importe</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {facturas.map((f) => (
                      <tr key={f.id}>
                        <td className={TD}>{f.drogueria}</td>
                        <td className={`${TD} whitespace-nowrap`}>
                          <div className="font-mono text-xs">{f.comprobante}</div>
                          {f.transfer_de && <div className="text-[11px] text-gray-500">Transfer de {f.transfer_de}</div>}
                        </td>
                        <td className={`${TD} whitespace-nowrap`}>
                          <div>{formatDate(f.fecha_emision)}</div>
                          <BadgeDias dias={f.dias} />
                        </td>
                        <td className={`${TD} text-right tabular-nums`}>{f.total == null ? '—' : formatMoneda(f.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ))}

        {resumen && <AvisoFuente s={resumen} fuente="Abastecimiento" />}
        {resumen?.estado === 'ok' && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">Todas las sucursales</p>
            {resumen.data.length === 0 ? (
              <Vacio texto="Ninguna sucursal tiene facturas atrasadas." />
            ) : (
              <ul className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
                {resumen.data.map((r) => (
                  <FilaSucursal
                    key={r.sucursal_id}
                    nombre={r.sucursal_nombre}
                    onClick={() => onElegir(String(r.sucursal_id))}
                    debajo={`la más vieja: ${formatDate(r.mas_vieja)}`}
                    derecha={
                      <span className="flex items-center gap-2">
                        <BadgeDias dias={diasDesde(r.mas_vieja)} />
                        <span className="w-8 text-right font-bold tabular-nums text-gray-900 dark:text-gray-100">
                          {r.cantidad}
                        </span>
                      </span>
                    }
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Facturas cargadas con diferencia ─────────────────────────────────────────

const TIPO_DIFERENCIA_CARGA: Record<TipoDiferenciaCarga, { etiqueta: string; cls: string }> = {
  no_recibido: { etiqueta: 'No recibido', cls: 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-200' },
  faltante: { etiqueta: 'Faltante', cls: 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-200' },
  sobrante: {
    etiqueta: 'Sobrante',
    cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200',
  },
  no_facturado: {
    etiqueta: 'No facturado',
    cls: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200',
  },
  por_pack: { etiqueta: '¿Por pack?', cls: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300' },
};

function LineasConDiferencia({
  f,
  nombres,
}: {
  f: FacturaCargadaConDiferencia;
  nombres: Record<string, string>;
}) {
  return (
    <ul className="mt-1 space-y-1 text-xs text-gray-600 dark:text-gray-400">
      {f.lineas.map((l, i) => {
        const t = TIPO_DIFERENCIA_CARGA[l.tipo];
        return (
          <li key={`${l.idproducto}-${i}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${t.cls}`}>{t.etiqueta}</span>
            <span className="text-gray-800 dark:text-gray-200">
              {nombres[String(Number(l.idproducto))] || `Producto ${l.idproducto}`}
            </span>
            <span className="tabular-nums">
              facturado {l.facturado.toLocaleString('es-AR')}
              {l.pack ? ` × pack ${l.pack} = ${(l.facturado * l.pack).toLocaleString('es-AR')}` : ''} · recibido{' '}
              {l.recibido.toLocaleString('es-AR')}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Pide el motivo para dar por buena una factura cargada con diferencia. */
function DialogoDescartar({
  f,
  onCancelar,
  onConfirmar,
  enviando,
}: {
  f: FacturaCargadaConDiferencia;
  onCancelar: () => void;
  onConfirmar: (motivo: string) => void;
  enviando: boolean;
}) {
  const [motivo, setMotivo] = useState('');
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Descartar factura cargada con diferencia"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 px-4"
      onClick={() => !enviando && onCancelar()}
    >
      <div
        className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="font-semibold text-gray-900 dark:text-gray-100">Descartar {f.comprobante}</h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          La factura está bien cargada aunque tenga diferencia: deja de contar acá. Se puede restaurar después.
        </p>
        <label className="mt-4 flex flex-col gap-1">
          <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Motivo (obligatorio)</span>
          <textarea
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            rows={3}
            autoFocus
            placeholder="Ej: la droguería mandó un reemplazo, se acordó con el proveedor"
            className={`${INPUT_CLASS} h-auto py-1.5`}
          />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancelar}
            disabled={enviando}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-800"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => onConfirmar(motivo.trim())}
            disabled={enviando || motivo.trim().length < 3}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {enviando ? 'Descartando…' : 'Descartar'}
          </button>
        </div>
      </div>
    </div>
  );
}

function FilaFacturaConDiferencia({
  f,
  abierto,
  onAlternar,
  nombres,
  acciones,
}: {
  f: FacturaCargadaConDiferencia;
  abierto: boolean;
  onAlternar: () => void;
  nombres: Record<string, string>;
  acciones?: React.ReactNode;
}) {
  return (
    <li className={f.descartada ? 'bg-gray-50 dark:bg-gray-900/40' : undefined}>
      <button
        type="button"
        onClick={onAlternar}
        aria-expanded={abierto}
        className="flex w-full items-start gap-2 px-3 py-2.5 text-left hover:bg-gray-50 dark:hover:bg-gray-800/50"
      >
        {abierto ? (
          <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
        ) : (
          <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-medium text-gray-900 dark:text-gray-100">{f.drogueria}</span>
            <span className="text-xs text-gray-500">Emitida el {formatDate(f.fecha_emision)}</span>
          </span>
          <span className="block font-mono text-xs text-gray-700 dark:text-gray-300">{f.comprobante}</span>
          <span className="block truncate text-[11px] text-gray-500">
            {f.proveedor} · {f.lineas.length} {plural(f.lineas.length, 'producto')} con diferencia
          </span>
          <span className="block truncate text-[11px] text-gray-700 dark:text-gray-300">
            Cargó: <span className="font-medium">{f.cargado_por ?? 'sin dato'}</span>
          </span>
          {f.descartada && (
            <span className="mt-0.5 block text-[11px] text-gray-600 dark:text-gray-400">
              Descartada{f.descartada.por ? ` por ${f.descartada.por}` : ''} el{' '}
              {formatDate(f.descartada.at.slice(0, 10))}: «{f.descartada.motivo}»
            </span>
          )}
        </span>
      </button>
      {abierto && (
        <div className="flex flex-col gap-2 px-9 pb-3">
          <LineasConDiferencia f={f} nombres={nombres} />
          {acciones}
        </div>
      )}
    </li>
  );
}

function TarjetaCargadasConDiferencia({
  d,
  onElegir,
  onDescarte,
}: {
  d: Respuesta;
  onElegir: (id: string) => void;
  onDescarte: (clave: string, descartada: FacturaCargadaConDiferencia['descartada']) => void;
}) {
  const [abierta, setAbierta] = useState<string | null>(null);
  const [verDescartadas, setVerDescartadas] = useState(false);
  const [descartando, setDescartando] = useState<FacturaCargadaConDiferencia | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [errorAccion, setErrorAccion] = useState('');
  const s = d.facturas_con_diferencia;
  const todas = s.estado === 'ok' ? s.data : [];
  const facturas = todas.filter((f) => !f.descartada);
  const descartadas = todas.filter((f) => f.descartada);
  const resumen = d.resumen_facturas_con_diferencia;

  async function descartar(f: FacturaCargadaConDiferencia, motivo: string) {
    setEnviando(true);
    setErrorAccion('');
    try {
      const res = await fetch('/api/estado/cargadas-con-diferencia/descartar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clave: f.clave, comprobante: f.comprobante, motivo }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErrorAccion(json.error ?? 'No se pudo descartar');
        return;
      }
      onDescarte(f.clave, { motivo, por: 'vos', at: new Date().toISOString() });
      setDescartando(null);
    } catch {
      setErrorAccion('Error de red al descartar');
    } finally {
      setEnviando(false);
    }
  }

  async function restaurar(f: FacturaCargadaConDiferencia) {
    setEnviando(true);
    setErrorAccion('');
    try {
      const res = await fetch(
        `/api/estado/cargadas-con-diferencia/descartar?clave=${encodeURIComponent(f.clave)}`,
        { method: 'DELETE' }
      );
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErrorAccion(json.error ?? 'No se pudo restaurar');
        return;
      }
      onDescarte(f.clave, null);
    } catch {
      setErrorAccion('Error de red al restaurar');
    } finally {
      setEnviando(false);
    }
  }

  const botonAccion = 'self-start rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50';

  return (
    <Card id="cargadas-con-diferencia" className="scroll-mt-20">
      <Encabezado
        icono={<ClipboardX className="h-5 w-5" />}
        titulo="Facturas cargadas con diferencia"
        subtitulo={`Emitidas en los últimos ${d.dias_facturas_con_diferencia} días, con algún producto recibido distinto de lo facturado`}
        extra={s.estado === 'ok' ? <Contador n={facturas.length} tono={facturas.length ? 'alerta' : 'ok'} /> : undefined}
      />
      <CardContent className="flex flex-col gap-3 px-4 sm:px-5">
        <AvisoFuente s={s} fuente="el ERP" />
        {errorAccion && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{errorAccion}</div>
        )}
        {s.estado === 'ok' &&
          (facturas.length === 0 ? (
            <Vacio texto={`No hay facturas cargadas con diferencia en los últimos ${d.dias_facturas_con_diferencia} días.`} />
          ) : (
            <ul className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
              {facturas.map((f) => (
                <FilaFacturaConDiferencia
                  key={f.clave}
                  f={f}
                  abierto={abierta === f.clave}
                  onAlternar={() => setAbierta(abierta === f.clave ? null : f.clave)}
                  nombres={d.nombres_productos}
                  acciones={
                    d.puede_descartar_cargadas ? (
                      <button
                        type="button"
                        onClick={() => setDescartando(f)}
                        disabled={enviando}
                        className={`${botonAccion} border-gray-300 text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800`}
                      >
                        Descartar
                      </button>
                    ) : undefined
                  }
                />
              ))}
            </ul>
          ))}

        {descartadas.length > 0 && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => setVerDescartadas((v) => !v)}
              className="flex items-center gap-1 self-start text-xs font-medium text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100"
            >
              {verDescartadas ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              {descartadas.length} {plural(descartadas.length, 'descartada')} (no cuentan)
            </button>
            {verDescartadas && (
              <ul className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
                {descartadas.map((f) => (
                  <FilaFacturaConDiferencia
                    key={f.clave}
                    f={f}
                    abierto={abierta === f.clave}
                    onAlternar={() => setAbierta(abierta === f.clave ? null : f.clave)}
                    nombres={d.nombres_productos}
                    acciones={
                      d.puede_descartar_cargadas ? (
                        <button
                          type="button"
                          onClick={() => void restaurar(f)}
                          disabled={enviando}
                          className={`${botonAccion} border-blue-300 text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-950/40`}
                        >
                          Restaurar: vuelve a contar
                        </button>
                      ) : undefined
                    }
                  />
                ))}
              </ul>
            )}
          </div>
        )}

        {resumen && <AvisoFuente s={resumen} fuente="el ERP" />}
        {resumen?.estado === 'ok' && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">
              Todas las sucursales: {resumen.data.facturas} {plural(resumen.data.facturas, 'factura')}
            </p>
            {resumen.data.por_drogueria.length > 0 && (
              <p className="text-xs text-gray-600 dark:text-gray-400">
                {resumen.data.por_drogueria.map((x) => `${x.drogueria} ${x.facturas}`).join(' · ')}
              </p>
            )}
            {resumen.data.por_sucursal.length === 0 ? (
              <Vacio texto="Ninguna sucursal tiene facturas cargadas con diferencia." />
            ) : (
              <ul className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
                {resumen.data.por_sucursal.map((r) => (
                  <FilaSucursal
                    key={r.sucursal_id}
                    nombre={d.nombres_sucursales[String(r.sucursal_id)] ?? `Sucursal ${r.sucursal_id}`}
                    onClick={() => onElegir(String(r.sucursal_id))}
                    derecha={
                      <span className="w-8 text-right font-bold tabular-nums text-gray-900 dark:text-gray-100">
                        {r.facturas}
                      </span>
                    }
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
      {descartando && (
        <DialogoDescartar
          f={descartando}
          enviando={enviando}
          onCancelar={() => setDescartando(null)}
          onConfirmar={(motivo) => void descartar(descartando, motivo)}
        />
      )}
    </Card>
  );
}

// ── Quiebres ─────────────────────────────────────────────────────────────────

const PESTANIAS: Array<{ tipo: TipoAlertaStock; etiqueta: string }> = [
  { tipo: 'quiebre', etiqueta: 'Quiebres' },
  { tipo: 'baja_rotacion', etiqueta: 'Baja rotación' },
  { tipo: 'stock_negativo', etiqueta: 'Stock negativo' },
];

/** Macro según `categoriastock` del padrón (la misma regla que inventarios). */
const MACROS: Array<{ valor: CategoriaMacro; etiqueta: string }> = [
  { valor: 'Farma', etiqueta: 'Farma' },
  { valor: 'Bienestar', etiqueta: 'Bienestar' },
  { valor: 'Psicotropicos', etiqueta: 'Psicotrópicos' },
  { valor: 'Sin padron', etiqueta: 'Sin clasificar' },
];

/** Badges «Excluido» (gris, decisión de Compras) y «Acción comercial» (violeta; rojo sin stock en Marrone). */
function BadgesLinea({ l }: { l: LineaQuiebre }) {
  const excluido = textoExcluido(l);
  const accion = textoAccion(l);
  if (!excluido && !accion) return null;

  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {excluido && (
        <span
          title={tooltipExcluido(l)}
          className="inline-flex cursor-help rounded-full bg-gray-200 px-2 py-0.5 text-[10px] font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200"
        >
          {excluido}
        </span>
      )}
      {accion && (
        <span
          title={tooltipAccion(l)}
          className={`inline-flex cursor-help rounded-full px-2 py-0.5 text-[10px] font-medium ${
            l.accion?.sin_stock_marrone
              ? 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-200'
              : 'bg-violet-100 text-violet-800 dark:bg-violet-950/50 dark:text-violet-200'
          }`}
        >
          {accion}
        </span>
      )}
    </div>
  );
}

function BadgeRepuesto() {
  return (
    <span className="inline-flex rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200">
      repuesto
    </span>
  );
}

function stockTexto(l: LineaQuiebre): string {
  return `${l.stock_actual ?? l.stock}${(l.stock_actual_unidades ?? 0) > 0 ? ` + ${l.stock_actual_unidades} un.` : ''}`;
}

/** Dato chico de la ficha móvil de un quiebre. */
function Dato({ etiqueta, children, destacar }: { etiqueta: string; children: React.ReactNode; destacar?: boolean }) {
  return (
    <div className="rounded-md bg-gray-50 px-2 py-1.5 dark:bg-gray-800/60">
      <p className="text-[10px] uppercase tracking-wide text-gray-500">{etiqueta}</p>
      <p
        className={`text-sm tabular-nums ${
          destacar ? 'font-semibold text-emerald-700 dark:text-emerald-300' : 'text-gray-900 dark:text-gray-100'
        }`}
      >
        {children}
      </p>
    </div>
  );
}

function TarjetaQuiebres({ d }: { d: Respuesta }) {
  const [pestania, setPestania] = useState<TipoAlertaStock>('quiebre');
  const [buscar, setBuscar] = useState('');
  const [abc, setAbc] = useState('');
  const [macro, setMacro] = useState<CategoriaMacro | ''>('');
  const s = d.quiebres;
  const q = s.estado === 'ok' ? s.data : null;

  const lineas = useMemo(() => {
    if (!q) return [] as LineaQuiebre[];
    const t = buscar.trim().toLowerCase();
    return q.lineas.filter(
      (l) =>
        l.tipo === pestania &&
        (!abc || (l.clase_abc ?? '').toUpperCase() === abc) &&
        (!macro || l.macro === macro) &&
        (!t ||
          l.producto_id.includes(t) ||
          l.nombre_producto.toLowerCase().includes(t) ||
          (l.codebar ?? '').includes(t) ||
          (l.proveedor_nombre ?? '').toLowerCase().includes(t))
    );
  }, [q, pestania, buscar, abc, macro]);

  function imprimir() {
    if (!q?.pedido) return;
    const etiquetaMacro = MACROS.find((m) => m.valor === macro)?.etiqueta;
    descargarPdfQuiebres({
      sucursal: d.sucursal_nombre,
      titulo: PESTANIAS.find((p) => p.tipo === pestania)?.etiqueta ?? 'Quiebres',
      fecha_pedido: q.pedido.fecha,
      filtros: [
        etiquetaMacro ? `Macro: ${etiquetaMacro}` : null,
        abc ? `Clase ${abc}` : null,
        buscar.trim() ? `Búsqueda: «${buscar.trim()}»` : null,
      ].filter((f): f is string => f != null),
      generado_at: new Date().toISOString(),
      lineas,
    });
  }

  const excluidos: Record<TipoAlertaStock, number> = {
    quiebre: q?.quiebres_excluidos ?? 0,
    baja_rotacion: q?.baja_rotacion_excluidos ?? 0,
    stock_negativo: 0,
  };
  const contador: Record<TipoAlertaStock, string> = {
    quiebre: `${q?.quiebres ?? 0}${excluidos.quiebre > 0 ? ` + ${excluidos.quiebre} excl.` : ''}`,
    baja_rotacion: `${q?.baja_rotacion ?? 0}${excluidos.baja_rotacion > 0 ? ` + ${excluidos.baja_rotacion} excl.` : ''}`,
    stock_negativo: String(q?.stock_negativo ?? 0),
  };
  // Los excluidos se listan pero no suman a los totales (igual que en Abastecimiento).
  const queCuentan = lineas.filter((l) => !l.excluido);
  const unidades = queCuentan.reduce((a, l) => a + l.cantidad_sugerida, 0);
  const costo = queCuentan.reduce((a, l) => a + l.costo_estimado, 0);

  return (
    <Card id="quiebres" className="scroll-mt-20">
      <Encabezado
        icono={<PackageX className="h-5 w-5" />}
        titulo="Quiebres de stock"
        subtitulo="Productos con mínimo que están en 0, según el pedido diario de Abastecimiento"
        extra={q?.pedido ? <Contador n={q.quiebres} tono="neutro" /> : undefined}
      />
      <CardContent className="flex flex-col gap-3 px-4 sm:px-5">
        <AvisoFuente s={s} fuente="Abastecimiento" />
        {q && !q.pedido && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            Todavía no se calculó el pedido de hoy.
            {q.ultimo_disponible ? ` El último disponible es del ${formatDate(q.ultimo_disponible)}.` : ''}
          </div>
        )}
        {q && q.pedido && (
          <>
            {q.pedido.truncado && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                El pedido de hoy parece incompleto (tiene menos de la mitad de las líneas de otro de esta semana): los
                números pueden estar por debajo de lo real.
              </div>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg bg-red-50 px-3 py-2 dark:bg-red-950/30">
                <p className="text-[11px] uppercase tracking-wide text-red-700 dark:text-red-300">Quiebres</p>
                <p className="text-xl font-bold text-red-800 dark:text-red-200">{q.quiebres}</p>
              </div>
              <div className="rounded-lg bg-gray-100 px-3 py-2 dark:bg-gray-800">
                <p className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-300">Tasa</p>
                <p className="text-xl font-bold text-gray-900 dark:text-gray-100">
                  {q.tasa == null ? '—' : `${formatPorcentaje(q.tasa * 100)} %`}
                </p>
                <p className="text-[10px] text-gray-500">de {q.lineas_con_minimo.toLocaleString('es-AR')} con mínimo</p>
              </div>
              <div className="rounded-lg bg-gray-100 px-3 py-2 dark:bg-gray-800">
                <p className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-300">Unid. sugeridas</p>
                <p className="text-xl font-bold text-gray-900 dark:text-gray-100">{unidades.toLocaleString('es-AR')}</p>
              </div>
              <div className="rounded-lg bg-gray-100 px-3 py-2 dark:bg-gray-800">
                <p className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-300">Costo estimado</p>
                <p className="text-lg font-bold text-gray-900 sm:text-xl dark:text-gray-100">{formatMoneda(costo)}</p>
              </div>
            </div>

            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
              {PESTANIAS.map((p) => (
                <button
                  key={p.tipo}
                  type="button"
                  onClick={() => setPestania(p.tipo)}
                  className={`shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium ${
                    pestania === p.tipo
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-slate-900 dark:text-gray-200'
                  }`}
                >
                  {p.etiqueta} · {contador[p.tipo]}
                </button>
              ))}
            </div>
            {excluidos[pestania] > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                + {excluidos[pestania]} {plural(excluidos[pestania], 'excluido')} del pedido en 0, al final de la lista
                (no cuentan).
              </p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <input
                  value={buscar}
                  onChange={(e) => setBuscar(e.target.value)}
                  placeholder="Buscar por id, nombre, código o proveedor"
                  className={`${INPUT_CLASS} w-full pl-8`}
                  inputMode="search"
                />
              </div>
              <select
                value={macro}
                onChange={(e) => setMacro(e.target.value as CategoriaMacro | '')}
                className={`${INPUT_CLASS} sm:w-44`}
                title="Según la categoría de stock del padrón (la misma que inventarios)"
              >
                <option value="">Toda macro</option>
                {MACROS.map((m) => (
                  <option key={m.valor} value={m.valor}>
                    {m.etiqueta}
                  </option>
                ))}
              </select>
              <select value={abc} onChange={(e) => setAbc(e.target.value)} className={`${INPUT_CLASS} sm:w-36`}>
                <option value="">Toda clase ABC</option>
                <option value="A">Clase A</option>
                <option value="B">Clase B</option>
                <option value="C">Clase C</option>
              </select>
              <button
                type="button"
                onClick={imprimir}
                disabled={lineas.length === 0}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-slate-900 dark:text-gray-200"
                title="PDF con los productos que se están mostrando"
              >
                <Printer className="h-4 w-4" />
                Imprimir
              </button>
            </div>
            {(macro || abc || buscar.trim()) && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Mostrando {lineas.length.toLocaleString('es-AR')} {plural(lineas.length, 'producto')} con estos filtros.
              </p>
            )}

            {lineas.length === 0 ? (
              <p className="py-2 text-sm text-gray-500 dark:text-gray-400">Nada para mostrar con estos filtros.</p>
            ) : (
              <>
                <ul className={`${SOLO_MOVIL} flex max-h-[70vh] flex-col gap-2 overflow-y-auto`}>
                  {lineas.map((l) => (
                    <li
                      key={l.producto_id}
                      className={`rounded-lg border p-3 ${
                        l.excluido
                          ? 'border-gray-200 bg-gray-50/70 dark:border-gray-800 dark:bg-gray-900/40'
                          : 'border-gray-200 dark:border-gray-800'
                      }`}
                    >
                      <p
                        className={`text-sm font-medium leading-snug ${
                          l.excluido ? 'text-gray-500 dark:text-gray-400' : 'text-gray-900 dark:text-gray-100'
                        }`}
                      >
                        {l.nombre_producto}
                      </p>
                      <BadgesLinea l={l} />
                      <p className="mt-0.5 text-[11px] text-gray-500">
                        {l.codebar ?? l.producto_id}
                        {l.proveedor_nombre ? ` · ${l.proveedor_nombre}` : ''}
                        {l.clase_abc ? ` · ${l.clase_abc}` : ''}
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-1.5">
                        <Dato etiqueta="Stock">
                          {stockTexto(l)} {esRepuesto(l) && <BadgeRepuesto />}
                        </Dato>
                        <Dato etiqueta="Marrone" destacar={(l.stock_marrone ?? 0) > 0}>
                          {l.stock_marrone ?? '—'}
                        </Dato>
                        <Dato etiqueta="Mín. / Obj.">
                          {l.minimo} / {l.objetivo}
                        </Dato>
                        <Dato etiqueta="Sugerido">{l.cantidad_sugerida}</Dato>
                        <Dato etiqueta="Costo unit.">{formatMoneda(l.costo_unitario)}</Dato>
                        <Dato etiqueta="Estimado">{formatMoneda(l.costo_estimado)}</Dato>
                      </div>
                    </li>
                  ))}
                </ul>
                <div
                  className={`${SOLO_ESCRITORIO} max-h-[60vh] overflow-auto rounded-lg border border-gray-200 dark:border-gray-800`}
                >
                  <table className="w-full min-w-[800px]">
                    <thead className="sticky top-0 bg-gray-50 dark:bg-gray-900">
                      <tr>
                        <th className={TH}>Producto</th>
                        <th
                          className={`${TH} text-right`}
                          title={
                            q.stock_sucursal_fuente === 'en_vivo'
                              ? 'Stock actual de la sucursal (Onze)'
                              : 'Stock del cálculo nocturno (Onze no respondió)'
                          }
                        >
                          Stock{q.stock_sucursal_fuente === 'pedido' ? ' *' : ''}
                        </th>
                        <th
                          className={`${TH} text-right`}
                          title={
                            q.stock_marrone_fuente === 'en_vivo'
                              ? 'Stock actual de la droguería (Quantio)'
                              : 'Stock de la droguería cuando se calculó el pedido (Quantio no respondió)'
                          }
                        >
                          Stock Marrone{q.stock_marrone_fuente === 'pedido' ? ' *' : ''}
                        </th>
                        <th className={`${TH} text-right`}>Mín. / Obj.</th>
                        <th className={`${TH} text-right`}>Sugerido</th>
                        <th className={`${TH} text-right`}>Costo unit.</th>
                        <th className={`${TH} text-right`}>Costo estimado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                      {lineas.map((l) => (
                        <tr key={l.producto_id} className={l.excluido ? 'bg-gray-50/70 dark:bg-gray-900/40' : ''}>
                          <td className={TD}>
                            <div className={`font-medium ${l.excluido ? 'text-gray-500 dark:text-gray-400' : ''}`}>
                              {l.nombre_producto}
                            </div>
                            <BadgesLinea l={l} />
                            <div className="text-[11px] text-gray-500">
                              {l.codebar ?? l.producto_id}
                              {l.proveedor_nombre ? ` · ${l.proveedor_nombre}` : ''}
                              {l.clase_abc ? ` · ${l.clase_abc}` : ''}
                            </div>
                          </td>
                          <td className={`${TD} text-right tabular-nums`}>
                            <div>{stockTexto(l)}</div>
                            {esRepuesto(l) && <BadgeRepuesto />}
                          </td>
                          <td
                            className={`${TD} text-right tabular-nums ${
                              (l.stock_marrone ?? 0) > 0
                                ? 'font-semibold text-emerald-700 dark:text-emerald-300'
                                : 'text-gray-400'
                            }`}
                          >
                            {l.stock_marrone ?? '—'}
                          </td>
                          <td className={`${TD} text-right tabular-nums`}>
                            {l.minimo} / {l.objetivo}
                          </td>
                          <td className={`${TD} text-right tabular-nums`}>{l.cantidad_sugerida}</td>
                          <td className={`${TD} text-right tabular-nums`}>{formatMoneda(l.costo_unitario)}</td>
                          <td className={`${TD} text-right tabular-nums`}>{formatMoneda(l.costo_estimado)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function TarjetaResumen({
  s,
  onElegir,
}: {
  s: Seccion<ResumenQuiebresSucursal[]>;
  onElegir: (id: string) => void;
}) {
  return (
    <Card>
      <Encabezado
        icono={<PackageX className="h-5 w-5" />}
        titulo="Quiebres por sucursal"
        subtitulo="Para comparar: el pedido más completo de cada sucursal en los últimos 7 días"
      />
      <CardContent className="flex flex-col gap-3 px-4 sm:px-5">
        <AvisoFuente s={s} fuente="Abastecimiento" />
        {s.estado === 'ok' && (
          <ul className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
            {[...s.data]
              .sort((a, b) => (b.tasa ?? 0) - (a.tasa ?? 0))
              .map((r) => (
                <FilaSucursal
                  key={r.sucursal_id}
                  nombre={r.sucursal_nombre}
                  onClick={() => onElegir(String(r.sucursal_id))}
                  debajo={`${r.quiebres.toLocaleString('es-AR')} de ${r.lineas_con_minimo.toLocaleString('es-AR')} con mínimo · pedido del ${formatDate(r.fecha)}`}
                  derecha={
                    <span className="font-bold tabular-nums text-gray-900 dark:text-gray-100">
                      {r.tasa == null ? '—' : `${formatPorcentaje(r.tasa * 100)} %`}
                    </span>
                  }
                />
              ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function EstadoContenido() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [sucursalId, setSucursalId] = useState(() => searchParams.get('sucursal_id') ?? '');
  const [sucursales, setSucursales] = useState<SucursalOpcion[]>([]);
  const [data, setData] = useState<Respuesta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams();
      if (sucursalId) q.set('sucursal_id', sucursalId);
      const res = await fetch(`/api/estado?${q.toString()}`, { cache: 'no-store' });
      const json = (await res.json()) as { data?: Respuesta; error?: string };
      if (!res.ok || !json.data) {
        setError(json.error ?? 'No se pudo cargar el estado de la sucursal');
        setData(null);
        return;
      }
      setData(json.data);
      const sucursalUrl = json.data.puede_elegir_sucursal ? sucursalId : '';
      if (sucursalUrl !== sucursalId) setSucursalId('');
      router.replace(sucursalUrl ? `/estado?sucursal_id=${sucursalUrl}` : '/estado', { scroll: false });
    } catch {
      setError('Error de red al cargar el estado de la sucursal');
    } finally {
      setLoading(false);
    }
  }, [sucursalId, router]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    if (!data?.puede_elegir_sucursal || sucursales.length > 0) return;
    fetch('/api/sucursales')
      .then((r) => r.json())
      .then((j: { data?: SucursalOpcion[] }) => setSucursales(j.data ?? []))
      .catch(() => undefined);
  }, [data?.puede_elegir_sucursal, sucursales.length]);

  /**
   * Descartar o restaurar sin recargar toda la vista: se marca la factura y se ajusta el resumen
   * de todas las sucursales (si está a la vista).
   */
  const aplicarDescarte = useCallback(
    (clave: string, descartada: FacturaCargadaConDiferencia['descartada']) => {
      setData((prev) => {
        if (!prev || prev.facturas_con_diferencia.estado !== 'ok') return prev;
        const f = prev.facturas_con_diferencia.data.find((x) => x.clave === clave);
        if (!f || Boolean(f.descartada) === Boolean(descartada)) return prev;
        const delta = descartada ? -1 : 1;
        let resumen = prev.resumen_facturas_con_diferencia;
        if (resumen?.estado === 'ok') {
          const r = resumen.data;
          const sid = prev.sucursal_id;
          const porSucursal = r.por_sucursal.some((x) => x.sucursal_id === sid)
            ? r.por_sucursal.map((x) => (x.sucursal_id === sid ? { ...x, facturas: x.facturas + delta } : x))
            : [...r.por_sucursal, { sucursal_id: sid, facturas: delta }];
          const porDrogueria = r.por_drogueria.some((x) => x.drogueria === f.drogueria)
            ? r.por_drogueria.map((x) => (x.drogueria === f.drogueria ? { ...x, facturas: x.facturas + delta } : x))
            : [...r.por_drogueria, { drogueria: f.drogueria, facturas: delta }];
          resumen = {
            estado: 'ok',
            data: {
              facturas: r.facturas + delta,
              lineas: r.lineas + delta * f.lineas.length,
              por_sucursal: porSucursal.filter((x) => x.facturas > 0).sort((a, b) => a.sucursal_id - b.sucursal_id),
              por_drogueria: porDrogueria.filter((x) => x.facturas > 0).sort((a, b) => b.facturas - a.facturas),
            },
          };
        }
        return {
          ...prev,
          facturas_con_diferencia: {
            estado: 'ok',
            data: prev.facturas_con_diferencia.data.map((x) => (x.clave === clave ? { ...x, descartada } : x)),
          },
          resumen_facturas_con_diferencia: resumen,
        };
      });
    },
    []
  );

  const elegirSucursal = (id: string) => {
    setSucursalId(id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const d = data;

  return (
    <div className="flex flex-col gap-4 sm:gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl dark:text-gray-100">Estado</h1>
          <p className="truncate text-sm text-gray-600 dark:text-gray-400">
            {d ? d.sucursal_nombre : 'Envíos, pendientes, facturas y quiebres de la sucursal'}
          </p>
        </div>
        {d?.puede_elegir_sucursal && (
          <div className="flex flex-col gap-1 sm:w-64">
            <label htmlFor="estado-sucursal" className="text-xs font-medium text-gray-700 dark:text-gray-300">
              Sucursal
            </label>
            <select
              id="estado-sucursal"
              value={sucursalId}
              onChange={(e) => setSucursalId(e.target.value)}
              className={`${INPUT_CLASS} w-full`}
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
      </div>

      {loading && <PageSpinner />}
      {!loading && error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {!loading && d && (
        <>
          <ResumenRapido d={d} />
          <div className="grid grid-cols-1 gap-4 sm:gap-6 xl:grid-cols-2">
            <TarjetaEnvios d={d} />
            <TarjetaVales d={d} />
          </div>
          <TarjetaFacturas d={d} onElegir={elegirSucursal} />
          <TarjetaCargadasConDiferencia d={d} onElegir={elegirSucursal} onDescarte={aplicarDescarte} />
          <TarjetaQuiebres key={d.sucursal_id} d={d} />
          {d.resumen_quiebres && <TarjetaResumen s={d.resumen_quiebres} onElegir={elegirSucursal} />}
        </>
      )}
    </div>
  );
}

export default function EstadoPage() {
  return (
    <Suspense fallback={<PageSpinner />}>
      <EstadoContenido />
    </Suspense>
  );
}
