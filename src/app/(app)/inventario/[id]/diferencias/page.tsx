'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import {
  CeldaDifCU,
  CeldaStockCU,
  TD_INV,
  TH_INV,
} from '@/components/inventario/CeldasCajasUnidades';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { PageSpinner } from '@/components/ui/spinner';
import {
  detalleEstaInventariado,
  esTipoAuditoria,
  esTipoCierreParcial,
  inferirTipoControlInventario,
  nombreTipoControlInventario,
} from '@/lib/inventario/tipo-control';
import { esAjusteSucursalInversoAuditoria } from '@/lib/inventario/diferencia-sucursal-auditoria';
import { formatDate, formatDateTime } from '@/lib/utils';
import { formatearUbicacionDrogueria } from '@/lib/inventario/ubicacion-drogueria';
import { useAppNotify } from '@/components/notifications/AppNotificationProvider';
import RevisarLineaInventarioModal from '@/components/inventario/RevisarLineaInventarioModal';
import type {
  ControlInventario,
  ControlInventarioDetalle,
} from '@/types';

interface ControlConDetalles extends ControlInventario {
  controles_inventario_detalle: ControlInventarioDetalle[];
  es_drogueria?: boolean;
}

export default function InventarioDiferenciasPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const notify = useAppNotify();

  const [control, setControl] = useState<ControlConDetalles | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detalleSeleccionadoId, setDetalleSeleccionadoId] = useState<string | null>(null);

  useEffect(() => {
    async function cargar() {
      try {
        const res = await fetch(`/api/inventario/${id}?ultimo_ajuste=1`);
        const json = (await res.json()) as { data?: ControlConDetalles; error?: string };
        if (!res.ok) {
          setError(json.error ?? 'Error al cargar control');
          return;
        }
        setControl(json.data!);
      } catch {
        setError('Error al cargar control');
      } finally {
        setLoading(false);
      }
    }
    cargar();
  }, [id]);

  const detallesConDiferencias = useMemo(() => {
    const todos = control?.controles_inventario_detalle ?? [];
    return todos
      .filter((d) => {
        // Prioridad 1: flags persistidas en BD (más confiables para auditoría/históricos).
        const row = d as unknown as {
          con_diferencias?: number | boolean | string | null;
          estado?: string | null;
        };
        const conDif = Number(row.con_diferencias ?? 0) === 1 || row.con_diferencias === true;
        if (conDif) return true;
        const estadoNorm = String(row.estado ?? '')
          .toLowerCase()
          .replace(/[_\s]+/g, ' ')
          .trim();
        if (estadoNorm === 'con diferencia') return true;
        if (estadoNorm === 'sin diferencia' || estadoNorm === 'sin diferencias') return false;

        const sistC = d.stock_sist_cajas;
        const sistU = d.stock_sist_unidades;
        const realC = d.stock_real_cajas;
        const realU = d.stock_real_unidades;

        // Caso ideal: tenemos ambos lados de cada dimensión y comparamos por cajas/unidades.
        if (
          sistC != null &&
          sistU != null &&
          realC != null &&
          realU != null
        ) {
          return realC - sistC !== 0 || realU - sistU !== 0;
        }

        // Fallback final: diferencia total.
        return (d.diferencia ?? 0) !== 0;
      })
      .sort((a, b) => {
        const aVerificado = a.verificado === 1 ? 1 : 0;
        const bVerificado = b.verificado === 1 ? 1 : 0;
        if (aVerificado !== bVerificado) {
          // verificados al final
          return aVerificado - bVerificado;
        }
        return new Date(a.fecha_registro).getTime() - new Date(b.fecha_registro).getTime();
      });
  }, [control]);

  const detalleSeleccionado =
    detallesConDiferencias.find((d) => d.id === detalleSeleccionadoId) ?? null;

  async function recargarControl() {
    const recarga = await fetch(`/api/inventario/${id}?ultimo_ajuste=1`);
    const recargaJson = (await recarga.json()) as {
      data?: ControlConDetalles;
      error?: string;
    };
    if (!recarga.ok) {
      setError(recargaJson.error ?? 'Error al recargar control');
      return;
    }
    setControl(recargaJson.data!);
    setDetalleSeleccionadoId(null);
  }

  async function handleCerrarDefinitivo() {
    const todos = control?.controles_inventario_detalle ?? [];
    const noControlados = todos.filter((d) => !detalleEstaInventariado(d));
    const esAuditoriaStock = esTipoAuditoria(inferirTipoControlInventario(control ?? {}));
    const tipoControl = inferirTipoControlInventario(control ?? {});
    const esCierreParcial = esTipoCierreParcial(tipoControl);

    let marcarNoControlados = false;

    if (esCierreParcial && noControlados.length > 0) {
      // Se puede cerrar sin terminar: lo no contado se quita al cerrar.
      const ok = await notify.confirm({
        title: `Cerrar ${nombreTipoControlInventario(tipoControl)}`,
        message:
          `Quedan ${noControlados.length} producto${noControlados.length !== 1 ? 's' : ''} sin contar. ` +
          'Al cerrar se quitan del inventario: no cuentan como inventariados ni generan diferencias.\n\n' +
          (detallesConDiferencias.length > 0
            ? `Lo contado tiene ${detallesConDiferencias.length} diferencia${detallesConDiferencias.length !== 1 ? 's' : ''}. `
            : '') +
          '¿Cerrar el inventario?',
        confirmLabel: 'Cerrar inventario',
        cancelLabel: 'Seguir contando',
        variant: 'warning',
      });
      if (!ok) return;
    } else if (esAuditoriaStock && noControlados.length > 0) {
      const choice = await notify.confirmChoice({
        title: 'Productos sin controlar',
        message:
          `Hay ${noControlados.length} producto${noControlados.length !== 1 ? 's' : ''} sin controlar.\n\n` +
          '• Cancelar: seguís trabajando en esta auditoría.\n' +
          '• Cerrar: cierra sin marcarlos (no vuelven a la cola de auditoría).\n' +
          '• Cerrar y marcar no controlados: los marca como controlados sin diferencia y quedan disponibles para la próxima auditoría.',
        cancelLabel: 'Cancelar',
        confirmLabel: 'Cerrar',
        altConfirmLabel: 'Cerrar y marcar no controlados',
        variant: 'warning',
      });
      if (choice === 'cancel') return;
      marcarNoControlados = choice === 'alt';
    } else if (
      detallesConDiferencias.length > 0 &&
      !(await notify.confirm({
        title: 'Cerrar control',
        message: '¿Cerrar control con estas diferencias?',
        confirmLabel: 'Cerrar control',
        cancelLabel: 'Cancelar',
        variant: 'warning',
      }))
    ) {
      return;
    }

    try {
      const res = await fetch(`/api/inventario/${id}/cerrar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ marcar_no_controlados: marcarNoControlados }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        notify.error(json.error ?? 'Error al cerrar el control');
        return;
      }
      router.push('/dashboard');
    } catch {
      notify.error('Error al cerrar el control');
    }
  }

  if (loading) return <PageSpinner />;
  if (error || !control)
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-red-700">
          {error || 'Control no encontrado'}
        </p>
        <Link href="/dashboard">
          <Button variant="outline" className="mt-4">
            Volver al dashboard
          </Button>
        </Link>
      </div>
    );

  const enProgreso = control.estado === 'en_progreso';
  const esAuditoria = esTipoAuditoria(inferirTipoControlInventario(control));

  return (
    <div className="flex flex-col gap-6">
      {/* Encabezado */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            className="gap-1"
            onClick={() => router.push(`/inventario/${id}`)}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">
                Revisar diferencias
              </h1>
              <Badge variant={enProgreso ? 'warning' : 'success'}>
                {enProgreso ? 'En progreso' : 'Cerrado'}
              </Badge>
            </div>
            <p className="text-sm text-gray-500">
              Inicio: {formatDateTime(control.fecha_inicio)}
              {control.fecha_fin &&
                ` · Cierre: ${formatDateTime(control.fecha_fin)}`}
            </p>
          </div>
        </div>

        {enProgreso && (
          <Button
            variant="danger"
            size="sm"
            onClick={handleCerrarDefinitivo}
            className="shrink-0 gap-1"
          >
            <CheckCircle2 className="h-4 w-4" />
            Cerrar control
          </Button>
        )}
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-gray-900">
              Líneas con diferencias
            </h2>
            <Badge variant="info">
              {detallesConDiferencias.length} ítem
              {detallesConDiferencias.length !== 1 ? 's' : ''} con diferencia
              {detallesConDiferencias.length !== 1 ? 's' : ''}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {detallesConDiferencias.length === 0 ? (
            <p className="px-5 py-6 text-center text-sm text-gray-400">
              No hay diferencias. Podés cerrar el control.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-gray-100 bg-gray-50">
                  <tr>
                    <th className={`${TH_INV} text-left`}>Producto</th>
                    <th className={`${TH_INV} text-right`}>Sist.</th>
                    <th className={`${TH_INV} text-right`}>Real</th>
                    <th className={`${TH_INV} text-right`}>
                      {esAuditoria ? (
                        <>
                          <span className="sm:hidden">Dif. aud.</span>
                          <span className="hidden sm:inline">Dif. auditoría</span>
                        </>
                      ) : (
                        'Dif.'
                      )}
                    </th>
                    {esAuditoria ? (
                      <th className={`${TH_INV} text-right`}>
                        <span className="sm:hidden">Aj. suc.</span>
                        <span className="hidden sm:inline">Ajuste sucursal</span>
                      </th>
                    ) : (
                      <th className={`${TH_INV} text-right`}>
                        <span className="sm:hidden">Últ. aj.</span>
                        <span className="hidden sm:inline">Último ajuste</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {detallesConDiferencias.map((det) => {
                    const sistCajas = det.stock_sist_cajas ?? 0;
                    const sistUnidades =
                      det.stock_sist_unidades ?? 0;
                    const row = det as unknown as {
                      ajustado?: number | null;
                      estado?: string | null;
                    };
                    const yaAjustado =
                      row.ajustado === 1 ||
                      row.estado === 'ajustado_sucursal' ||
                      row.estado === 'ajustado_auditoria';
                    const realCajas = det.stock_real_cajas ?? 0;
                    const realUnidades =
                      det.stock_real_unidades ?? 0;
                    const diffCajas = realCajas - sistCajas;
                    const diffUnidades =
                      realUnidades - sistUnidades;
                    const difSucCajas = det.diferencia_sucursal_cajas;
                    const difSucUnidades = det.diferencia_sucursal_unidades;
                    const ajusteInverso =
                      esAuditoria &&
                      esAjusteSucursalInversoAuditoria(
                        diffCajas,
                        diffUnidades,
                        difSucCajas,
                        difSucUnidades
                      );
                    const isSelected = detalleSeleccionadoId === det.id;

                    return (
                      <tr
                        key={det.id}
                        className={`cursor-pointer ${
                          ajusteInverso
                            ? 'bg-violet-50 hover:bg-violet-100/80 dark:bg-violet-950/35 dark:hover:bg-violet-950/50'
                            : yaAjustado
                              ? 'bg-gray-50 hover:bg-gray-50 dark:bg-gray-900/25 opacity-80'
                              : det.verificado === 1
                                ? 'bg-blue-50 hover:bg-gray-50 dark:bg-blue-950/35'
                                : 'bg-red-50 hover:bg-gray-50 dark:bg-red-950/35'
                        } ${isSelected ? 'ring-2 ring-blue-300' : ''}`}
                        onClick={() => {
                          if (yaAjustado) return;
                          setDetalleSeleccionadoId(det.id);
                        }}
                      >
                        <td className={`${TD_INV} [overflow-wrap:anywhere]`}>
                          <p className="font-medium text-gray-900">
                            {det.descripcion}
                          </p>
                          <p className="text-sm text-gray-900 sm:text-base">
                            {det.presentacion}
                            {det.laboratorio ? ` · ${det.laboratorio}` : ''}
                          </p>
                          <p className="mt-0.5 font-mono text-xs text-gray-700 sm:text-sm">
                            {det.codigo_barras ?? 'Sin código de barras'}
                          </p>
                          {det.editado_at ? (
                            <p className="mt-0.5 text-xs text-gray-500">
                              Editado por {det.editado_por_nombre ?? '—'} · {formatDateTime(det.editado_at)}
                            </p>
                          ) : null}
                          {control?.es_drogueria ? (
                            <p className="mt-0.5 text-sm font-medium text-blue-800">
                              {formatearUbicacionDrogueria({
                                sector: det.sector ?? null,
                                modulo: det.modulo ?? null,
                                fila: det.fila ?? null,
                                posicion: det.posicion ?? null,
                              })}
                            </p>
                          ) : null}
                        </td>
                        <td className={`${TD_INV} text-right text-gray-700`}>
                          <CeldaStockCU
                            cajas={det.stock_sist_cajas == null ? null : sistCajas}
                            unidades={det.stock_sist_unidades == null ? null : sistUnidades}
                            mostrarUnidades={!control?.es_drogueria}
                          />
                        </td>
                        <td className={`${TD_INV} text-right text-gray-700`}>
                          <CeldaStockCU
                            cajas={det.stock_real_cajas == null ? null : realCajas}
                            unidades={det.stock_real_unidades == null ? null : realUnidades}
                            mostrarUnidades={!control?.es_drogueria}
                          />
                        </td>
                        <td className={`${TD_INV} text-right`}>
                          <CeldaDifCU
                            cajas={diffCajas}
                            unidades={diffUnidades}
                            mostrarUnidades={!control?.es_drogueria}
                          />
                        </td>
                        {esAuditoria ? (
                          <td className={`${TD_INV} text-right text-gray-700`}>
                            <CeldaDifCU cajas={difSucCajas} unidades={difSucUnidades} />
                            {det.diferencia_sucursal_operador ? (
                              <span className="mt-0.5 block text-[10px] leading-tight text-gray-500">
                                {det.diferencia_sucursal_operador}
                              </span>
                            ) : null}
                          </td>
                        ) : (
                          <td
                            className={`${TD_INV} text-right text-gray-700`}
                            title={
                              det.ultimo_ajuste
                                ? `Ajuste${det.ultimo_ajuste.origen === 'Auditoria' ? ' de auditoría' : ''}${
                                    det.ultimo_ajuste.fecha ? ` del ${formatDateTime(det.ultimo_ajuste.fecha)}` : ''
                                  }`
                                : 'Sin ajustes previos'
                            }
                          >
                            <CeldaDifCU
                              cajas={det.ultimo_ajuste?.cajas}
                              unidades={det.ultimo_ajuste?.unidades}
                              mostrarUnidades={!control?.es_drogueria}
                            />
                            {det.ultimo_ajuste?.fecha ? (
                              <span className="mt-0.5 block text-[10px] text-gray-400">
                                {formatDate(det.ultimo_ajuste.fecha)}
                              </span>
                            ) : null}
                            {det.ultimo_ajuste?.operador ? (
                              <span className="block text-[10px] leading-tight text-gray-500">
                                {det.ultimo_ajuste.operador}
                              </span>
                            ) : null}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      {detalleSeleccionado && (
        <RevisarLineaInventarioModal
          key={detalleSeleccionado.id}
          controlId={id}
          detalle={detalleSeleccionado}
          esDrogueria={Boolean(control.es_drogueria)}
          esAuditoria={esAuditoria}
          onClose={() => setDetalleSeleccionadoId(null)}
          onGuardado={recargarControl}
        />
      )}
    </div>
  );
}

