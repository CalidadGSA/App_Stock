'use client';

import { useEffect, useRef, useState } from 'react';
import { Pencil, Snowflake } from 'lucide-react';
import BotonImagenProducto from '@/components/inventario/BotonImagenProducto';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageSpinner } from '@/components/ui/spinner';
import { bloquearCampoUnidadesInventario } from '@/lib/inventario/fraccionable';
import { esCantidadStockValida, mensajeCantidadStockInvalida } from '@/lib/inventario/stock-cantidad';
import {
  MAX_STOCK_REAL_CAJAS,
  MAX_STOCK_REAL_UNIDADES,
  mensajeMaxStockRealCajas,
  mensajeMaxStockRealUnidades,
} from '@/lib/inventario/stock-limits';
import { esTipoAuditoria, inferirTipoControlInventario } from '@/lib/inventario/tipo-control';
import { formatearUbicacionDrogueria } from '@/lib/inventario/ubicacion-drogueria';
import { formatDateTime } from '@/lib/utils';
import { useAppNotify } from '@/components/notifications/AppNotificationProvider';
import type { ControlInventario, ControlInventarioDetalle, ProductoLegacy } from '@/types';

/** Con código de barras: bloquear unidades mientras carga o si no admite unidades sueltas. */
function debeBloquearUnidadesStockReal(
  codigoBarras: string | null | undefined,
  prod: ProductoLegacy | null | undefined,
  /** Preferir unidades del detalle/histórico; la ficha básica no trae stock live. */
  stockUnidadesReferencia?: number | null
): boolean {
  if (!codigoBarras || String(codigoBarras).trim() === '') return false;
  if (prod === undefined) return true;
  if (prod === null) return true;
  return bloquearCampoUnidadesInventario(prod.fraccionable, stockUnidadesReferencia ?? prod.stock_unidades);
}

type LineaEdit = {
  sistCajas: string;
  sistUnidades: string;
  realCajas: string;
  realUnidades: string;
};

type LineaBaseline = {
  sistCajas: number;
  sistUnidades: number;
  realCajas: number;
  realUnidades: number;
};

type StockLive = { cajas: number; unidades: number; unidades_por_caja?: number };

function parseCantidad(value: string): number {
  const t = value.trim();
  return t === '' ? 0 : parseFloat(t);
}

function inferirUnidadesPorCaja(
  detalle: ControlInventarioDetalle,
  sistCajas: number,
  sistUnidades: number,
  prod?: ProductoLegacy | null
): number {
  if (prod?.unidades_por_caja && !Number.isNaN(prod.unidades_por_caja) && prod.unidades_por_caja > 0) {
    return prod.unidades_por_caja;
  }
  if (sistCajas > 0 && sistUnidades >= 0 && detalle.stock_sistema != null) {
    const num = Number(detalle.stock_sistema) - sistUnidades;
    const den = sistCajas;
    if (den > 0) {
      const estimado = num / den;
      if (Number.isFinite(estimado) && estimado > 0) return estimado;
    }
  }
  return 1;
}

async function fetchFichaBasica(bc: string): Promise<ProductoLegacy | null> {
  try {
    const res = await fetch(`/api/productos/basico/${encodeURIComponent(bc)}`);
    const json = (await res.json()) as { data?: ProductoLegacy; error?: string };
    return res.ok ? json.data ?? null : null;
  } catch {
    return null;
  }
}

async function fetchStockLive(
  det: Pick<ControlInventarioDetalle, 'producto_id_sistema' | 'codigo_barras'>
): Promise<(StockLive & { producto: ProductoLegacy }) | null> {
  try {
    const id = String(det.producto_id_sistema ?? '').trim();
    // Preferir ID Plex del detalle (mismo que MySQL stock.IDProducto).
    // Fallback a barcode si no hay id.
    const url = id
      ? `/api/productos/id/${encodeURIComponent(id)}`
      : det.codigo_barras?.trim()
        ? `/api/productos/${encodeURIComponent(det.codigo_barras.trim())}`
        : null;
    if (!url) return null;
    const res = await fetch(url);
    const json = (await res.json()) as { data?: ProductoLegacy; error?: string };
    if (!res.ok || !json.data) return null;
    const p = json.data;
    return {
      cajas: p.stock_cajas ?? 0,
      unidades: p.stock_unidades ?? 0,
      unidades_por_caja: p.unidades_por_caja,
      producto: p,
    };
  } catch {
    return null;
  }
}

export type RevisarLineaInventarioModalProps = {
  controlId: string;
  detalle: ControlInventarioDetalle;
  esDrogueria: boolean;
  esAuditoria: boolean;
  onClose: () => void;
  /** Se llama después de guardar (para recargar los datos de la pantalla). */
  onGuardado: () => void | Promise<void>;
};

/**
 * Cartel para corregir una línea de inventario: trae el stock actual de Plex/Quantio para el stock de
 * sistema y deja corregir el stock real contado. Lo usan «Revisar diferencias» y el resumen de diferencias.
 */
export default function RevisarLineaInventarioModal({
  controlId,
  detalle: det,
  esDrogueria,
  esAuditoria,
  onClose,
  onGuardado,
}: RevisarLineaInventarioModalProps) {
  const notify = useAppNotify();
  const bc = String(det.codigo_barras ?? '').trim();
  const tieneClaveLive = Boolean(String(det.producto_id_sistema ?? '').trim() || bc);

  /** undefined = cargando; null = sin ficha. Droguería no necesita fraccionable. */
  const [prod, setProd] = useState<ProductoLegacy | null | undefined>(bc && !esDrogueria ? undefined : null);
  /** undefined = consultando; null = falló la consulta. */
  const [stockLive, setStockLive] = useState<StockLive | null | undefined>(tieneClaveLive ? undefined : null);
  const [guardando, setGuardando] = useState(false);
  /** Stock sistema se muestra como en la ficha de conteo; se edita solo al tocar "Corregir". */
  const [editandoSist, setEditandoSist] = useState(false);

  const inicial: LineaBaseline = {
    sistCajas: det.stock_sist_cajas ?? 0,
    sistUnidades: det.stock_sist_unidades ?? 0,
    realCajas: det.stock_real_cajas ?? 0,
    realUnidades: det.stock_real_unidades ?? 0,
  };
  const [baseline, setBaseline] = useState<LineaBaseline>(inicial);
  const [edit, setEdit] = useState<LineaEdit>({
    sistCajas: String(inicial.sistCajas),
    sistUnidades: String(inicial.sistUnidades),
    realCajas: det.stock_real_cajas != null ? String(det.stock_real_cajas) : '',
    realUnidades: det.stock_real_unidades != null ? String(det.stock_real_unidades) : '',
  });
  /** El usuario ya tocó stock sistema: no sobrescribir con live. */
  const sistEditadoManualRef = useRef(false);

  useEffect(() => {
    let cancelado = false;
    if (bc && !esDrogueria) {
      void fetchFichaBasica(bc).then((data) => {
        if (!cancelado) setProd((prev) => (prev !== undefined ? prev : data));
      });
    }
    if (tieneClaveLive) {
      void fetchStockLive(det).then((live) => {
        if (cancelado) return;
        if (!live) {
          setStockLive(null);
          return;
        }
        setStockLive({ cajas: live.cajas, unidades: live.unidades, unidades_por_caja: live.unidades_por_caja });
        if (bc) {
          setProd((actual) =>
            actual === undefined
              ? actual
              : { ...(actual ?? live.producto), ...live.producto, fraccionable: actual?.fraccionable ?? live.producto.fraccionable }
          );
        }
        // Cuando llega el stock live, rellenar stock sistema si el usuario no lo tocó.
        if (sistEditadoManualRef.current) return;
        setBaseline((b) => ({ ...b, sistCajas: live.cajas, sistUnidades: live.unidades }));
        setEdit((e) => ({ ...e, sistCajas: String(live.cajas), sistUnidades: String(live.unidades) }));
      });
    }
    return () => {
      cancelado = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- se consulta una vez por línea abierta
  }, [det.id]);

  async function handleGuardar() {
    const sistCajasNum = parseCantidad(edit.sistCajas);
    const sistUnidadesNum = esDrogueria ? 0 : parseCantidad(edit.sistUnidades);
    const realCajasNum = parseCantidad(edit.realCajas);
    const realUnidadesNum = esDrogueria ? 0 : parseCantidad(edit.realUnidades);

    if (
      [sistCajasNum, realCajasNum, ...(esDrogueria ? [] : [sistUnidadesNum, realUnidadesNum])].some(
        (n) => !esCantidadStockValida(n)
      )
    ) {
      notify.warning(mensajeCantidadStockInvalida());
      return;
    }
    if (realCajasNum > MAX_STOCK_REAL_CAJAS) {
      notify.warning(mensajeMaxStockRealCajas());
      return;
    }
    if (!esDrogueria && realUnidadesNum > MAX_STOCK_REAL_UNIDADES) {
      notify.warning(mensajeMaxStockRealUnidades());
      return;
    }
    if (bc && prod === undefined) {
      notify.warning('Esperá a que cargue la información del producto antes de guardar.');
      return;
    }
    if (stockLive === undefined) {
      notify.warning('Esperá a que termine la consulta del stock antes de guardar.');
      return;
    }

    const bloquearUnidades =
      esDrogueria || debeBloquearUnidadesStockReal(det.codigo_barras, prod, baseline.sistUnidades);
    const sistUnidadesFinal = esDrogueria ? 0 : bloquearUnidades ? baseline.sistUnidades : sistUnidadesNum;
    const realUnidadesFinal = esDrogueria ? 0 : bloquearUnidades ? baseline.realUnidades : realUnidadesNum;

    // Se compara contra lo guardado en el inventario, no contra la línea base: la base ya trae
    // el stock de sistema en vivo, y una línea donde solo cambió el sistema (sin tocar el stock
    // real) tiene que poder guardarse para que la diferencia se recalcule.
    const cambioSistGuardado =
      sistCajasNum !== Number(det.stock_sist_cajas ?? 0) ||
      sistUnidadesFinal !== Number(det.stock_sist_unidades ?? 0);
    const cambioRealGuardado =
      realCajasNum !== Number(det.stock_real_cajas ?? 0) ||
      realUnidadesFinal !== Number(det.stock_real_unidades ?? 0);

    if (!cambioSistGuardado && !cambioRealGuardado) {
      notify.info('No hay cambios para guardar.');
      return;
    }

    // El aviso es solo para cuando el usuario tocó el stock de sistema a mano; si se actualizó
    // solo desde el sistema (stock en vivo), no hace falta preguntar.
    const cambioSistManual =
      sistCajasNum !== baseline.sistCajas || sistUnidadesFinal !== baseline.sistUnidades;

    if (cambioSistManual) {
      const ok = await notify.confirm({
        title: 'Stock de sistema modificado',
        message:
          'Modificaste el stock de sistema (referencia del inventario en Plex), no el stock real contado.\n\n' +
          'El stock real es lo que se contó en góndola; el de sistema es lo que figura en el sistema.\n\n' +
          '¿Querés guardar igualmente?',
        confirmLabel: 'Guardar igual',
        cancelLabel: 'Cancelar',
        variant: 'warning',
      });
      if (!ok) return;
    }

    const unidadesPorCaja = inferirUnidadesPorCaja(det, sistCajasNum, sistUnidadesFinal, prod);
    const stockReal = realCajasNum * unidadesPorCaja + realUnidadesFinal;

    setGuardando(true);
    try {
      const res = await fetch(`/api/inventario/${controlId}/detalles`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          detalle_id: det.id,
          stock_sist_cajas: sistCajasNum,
          stock_sist_unidades: sistUnidadesFinal,
          stock_real_cajas: realCajasNum,
          stock_real_unidades: realUnidadesFinal,
          stock_real: stockReal,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        notify.error(json.error ?? 'Error al guardar la corrección');
        return;
      }
      await onGuardado();
      notify.success('Corrección guardada');
    } catch {
      notify.error('Error al guardar la corrección');
    } finally {
      setGuardando(false);
    }
  }

  const sistCajas = parseCantidad(edit.sistCajas);
  const sistUnidades = parseCantidad(edit.sistUnidades);
  const realCajas = parseCantidad(edit.realCajas);
  const realUnidades = parseCantidad(edit.realUnidades);
  const noPermitirUnidades =
    esDrogueria || debeBloquearUnidadesStockReal(det.codigo_barras, prod, baseline.sistUnidades);
  const efectivoSistUnidades = esDrogueria ? 0 : noPermitirUnidades ? baseline.sistUnidades : sistUnidades;
  const efectivoRealUnidades = esDrogueria ? 0 : noPermitirUnidades ? baseline.realUnidades : realUnidades;
  const diffCajas = realCajas - sistCajas;
  const diffUnidades = efectivoRealUnidades - efectivoSistUnidades;
  const difSucCajas = det.diferencia_sucursal_cajas;
  const difSucUnidades = det.diferencia_sucursal_unidades;
  const cambioSist = sistCajas !== baseline.sistCajas || efectivoSistUnidades !== baseline.sistUnidades;
  const cargandoProd = !!bc && prod === undefined;
  const consultandoPlex = stockLive === undefined;
  const stockLiveFallido = tieneClaveLive && stockLive === null;
  const bloqueandoGuardar = cargandoProd || consultandoPlex;

  const hayDiferencia = diffCajas !== 0 || diffUnidades !== 0;
  const fmt = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(0)}`;
  const troquel = (() => {
    const tr = prod?.troquel;
    if (tr == null || `${tr}`.trim() === '') return null;
    const n = Number(tr);
    if (Number.isFinite(n) && n === 0) return null;
    return Number.isFinite(n) ? n : tr;
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:items-center"
      onClick={onClose}
    >
      {/* Mismo formato que la ficha del producto al inventariar. */}
      <div
        className="w-full max-w-lg rounded-xl border-2 border-blue-200 bg-blue-50 p-4 shadow-2xl dark:border-blue-900 dark:bg-blue-950/40"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4">
          <div className="flex items-center gap-2">
            <p className="text-lg font-semibold text-gray-900">{det.descripcion}</p>
            <BotonImagenProducto
              codigoBarras={det.codigo_barras}
              descripcion={det.descripcion}
              presentacion={det.presentacion}
            />
            {det.refrigerado || prod?.refrigerado ? (
              <div
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-cyan-200 bg-cyan-100 text-cyan-700"
                title="Producto refrigerado"
              >
                <Snowflake className="h-3.5 w-3.5" />
              </div>
            ) : null}
          </div>
          <p className="text-base text-gray-900">
            {[det.presentacion, det.laboratorio]
              .map((v) => String(v ?? '').trim())
              .filter(Boolean)
              .join(' · ')}
          </p>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-base text-gray-800">
            <span>{det.codigo_barras ?? 'Sin código de barras'}</span>
            {troquel != null ? <span className="text-gray-600">· Troquel {troquel}</span> : null}
          </p>
          {esDrogueria ? (
            <p className="mt-1.5 text-sm font-medium text-blue-800">
              {formatearUbicacionDrogueria({
                sector: det.sector ?? null,
                modulo: det.modulo ?? null,
                fila: det.fila ?? null,
                posicion: det.posicion ?? null,
              })}
            </p>
          ) : null}
          {det.editado_at ? (
            <p className="mt-1 text-xs text-gray-500">
              Última edición: {det.editado_por_nombre ?? '—'} · {formatDateTime(det.editado_at)}
            </p>
          ) : null}
        </div>

        {consultandoPlex && (
          <div className="mb-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
            Consultando stock de Plex…
          </div>
        )}
        {stockLiveFallido && (
          <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            No se pudo consultar el stock. Se muestran los valores del inventario; podés editar y guardar.
          </div>
        )}
        {cambioSist && (
          <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Estás modificando el <strong>stock de sistema</strong> (referencia en Plex), no el stock real
            contado.
          </div>
        )}

        <div className="mb-4 grid grid-cols-2 gap-3">
          {/* Stock sistema: se lee como en la ficha; "Corregir" lo habilita para editar. */}
          <div className="rounded-lg border border-gray-200 bg-white px-3 py-2">
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-gray-500">
                Stock sistema
                {stockLive ? <span className="ml-1 font-normal text-sky-700">(Plex)</span> : null}
              </p>
              {!editandoSist ? (
                <button
                  type="button"
                  onClick={() => setEditandoSist(true)}
                  className="inline-flex items-center gap-1 rounded px-1 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-700"
                  title="Corregir el stock de sistema"
                >
                  <Pencil className="h-3 w-3" />
                  Corregir
                </button>
              ) : null}
            </div>
            {editandoSist ? (
              <div className="space-y-2">
                <Input
                  label="Cajas"
                  type="text"
                  inputMode="numeric"
                  value={edit.sistCajas}
                  onChange={(e) => {
                    sistEditadoManualRef.current = true;
                    setEdit({ ...edit, sistCajas: e.target.value });
                  }}
                  className="text-xl font-bold"
                />
                {!esDrogueria ? (
                  <Input
                    label="Unidades"
                    type="text"
                    inputMode="numeric"
                    value={noPermitirUnidades ? String(baseline.sistUnidades) : edit.sistUnidades}
                    onChange={(e) => {
                      if (noPermitirUnidades) return;
                      sistEditadoManualRef.current = true;
                      setEdit({ ...edit, sistUnidades: e.target.value });
                    }}
                    className="text-xl font-bold"
                    disabled={noPermitirUnidades}
                    title={noPermitirUnidades ? 'Producto no fraccionable: unidades de sistema no editables.' : undefined}
                  />
                ) : null}
              </div>
            ) : (
              <div className="space-y-1">
                <div>
                  <p className="text-xs uppercase tracking-wide text-gray-400">Cajas</p>
                  <p className="text-2xl font-extrabold leading-tight text-gray-900">{edit.sistCajas || 0}</p>
                </div>
                {!esDrogueria ? (
                  <div>
                    <p className="text-xs uppercase tracking-wide text-gray-400">Unidades</p>
                    <p className="text-xl font-bold leading-tight text-gray-900">
                      {noPermitirUnidades ? baseline.sistUnidades : edit.sistUnidades || 0}
                    </p>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-lg border border-gray-200 bg-white px-3 py-2">
            <Input
              label="Stock real (cajas)"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoFocus
              value={edit.realCajas}
              onChange={(e) => setEdit({ ...edit, realCajas: e.target.value })}
              placeholder="0"
              className="text-xl font-bold"
            />
            {!esDrogueria ? (
              <Input
                label="Stock real (unidades)"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={noPermitirUnidades ? String(baseline.realUnidades) : edit.realUnidades}
                onChange={(e) => {
                  if (!noPermitirUnidades) setEdit({ ...edit, realUnidades: e.target.value });
                }}
                placeholder="0"
                className="text-xl font-bold"
                disabled={noPermitirUnidades}
                title={
                  cargandoProd
                    ? 'Cargando datos del producto…'
                    : noPermitirUnidades
                      ? 'Producto no fraccionable o sin dato: solo podés corregir cajas.'
                      : undefined
                }
              />
            ) : null}
          </div>
        </div>

        <div
          className={`mb-3 rounded-lg px-3 py-2 text-center ${
            !hayDiferencia
              ? 'bg-green-50 text-green-700'
              : diffCajas > 0 || diffUnidades > 0
                ? 'bg-blue-50 text-blue-700'
                : 'bg-red-50 text-red-700'
          }`}
        >
          <p className="text-sm font-medium">
            {esAuditoria ? 'Dif. auditoría — ' : ''}
            Dif. cajas: {fmt(diffCajas)}
            {!esDrogueria ? ` · Dif. unidades: ${fmt(diffUnidades)}` : ''}
          </p>
        </div>

        {esAuditoria ? (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
            <span className="font-medium">Ajuste sucursal:</span>{' '}
            {difSucCajas == null && difSucUnidades == null
              ? '—'
              : `cajas ${fmt(Number(difSucCajas ?? 0))}${
                  !esDrogueria ? ` · unidades ${fmt(Number(difSucUnidades ?? 0))}` : ''
                }`}
            {det.diferencia_sucursal_operador ? (
              <span className="block text-xs text-amber-800 dark:text-amber-200">
                Operador: {det.diferencia_sucursal_operador}
              </span>
            ) : null}
          </div>
        ) : det.ultimo_ajuste !== undefined ? (
          <div className="mb-4 rounded-lg border border-gray-200 bg-white px-3 py-2 text-center text-sm text-gray-700">
            <span className="font-medium">Últ. ajuste:</span>{' '}
            {det.ultimo_ajuste
              ? `cajas ${fmt(det.ultimo_ajuste.cajas)}${
                  !esDrogueria ? ` · unidades ${fmt(det.ultimo_ajuste.unidades)}` : ''
                }${det.ultimo_ajuste.fecha ? ` (${formatDateTime(det.ultimo_ajuste.fecha)})` : ''}`
              : 'sin ajustes previos'}
            {det.ultimo_ajuste?.operador ? (
              <span className="block text-xs text-gray-500">Operador: {det.ultimo_ajuste.operador}</span>
            ) : null}
          </div>
        ) : null}

        <div className="flex gap-2">
          <Button variant="outline" size="md" onClick={onClose} className="flex-1">
            Cancelar
          </Button>
          <Button
            size="md"
            onClick={() => void handleGuardar()}
            loading={guardando || consultandoPlex}
            disabled={bloqueandoGuardar}
            className="flex-1"
            title={consultandoPlex ? 'Esperá a que termine la consulta de stock' : undefined}
          >
            {consultandoPlex ? 'Consultando stock…' : 'Guardar'}
          </Button>
        </div>
      </div>
    </div>
  );
}

type ControlConDetalles = ControlInventario & {
  controles_inventario_detalle: ControlInventarioDetalle[];
  es_drogueria?: boolean;
};

/** Abre el cartel a partir de los ids (carga el control para tener la línea completa). */
export function RevisarLineaInventarioPorId({
  controlId,
  detalleId,
  onClose,
  onGuardado,
}: {
  controlId: string;
  detalleId: string;
  onClose: () => void;
  onGuardado: () => void | Promise<void>;
}) {
  const notify = useAppNotify();
  const [control, setControl] = useState<ControlConDetalles | null>(null);

  useEffect(() => {
    let cancelado = false;
    void (async () => {
      try {
        const res = await fetch(`/api/inventario/${controlId}?ultimo_ajuste=1`);
        const json = (await res.json()) as { data?: ControlConDetalles; error?: string };
        if (cancelado) return;
        if (!res.ok || !json.data) {
          notify.error(json.error ?? 'Error al cargar el control');
          onClose();
          return;
        }
        if (!json.data.controles_inventario_detalle?.some((d) => d.id === detalleId)) {
          notify.error('La línea ya no está en el control.');
          onClose();
          return;
        }
        setControl(json.data);
      } catch {
        if (!cancelado) {
          notify.error('Error al cargar el control');
          onClose();
        }
      }
    })();
    return () => {
      cancelado = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- se carga una vez por línea abierta
  }, [controlId, detalleId]);

  const detalle = control?.controles_inventario_detalle.find((d) => d.id === detalleId);

  if (!control || !detalle) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
        <div className="rounded-xl bg-white p-6 shadow-xl">
          <PageSpinner />
        </div>
      </div>
    );
  }

  return (
    <RevisarLineaInventarioModal
      controlId={controlId}
      detalle={detalle}
      esDrogueria={Boolean(control.es_drogueria)}
      esAuditoria={esTipoAuditoria(inferirTipoControlInventario(control))}
      onClose={onClose}
      onGuardado={onGuardado}
    />
  );
}
