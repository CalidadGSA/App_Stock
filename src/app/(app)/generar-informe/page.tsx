'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, ClipboardCheck, FileDown, Gauge, ListChecks, NotebookPen, Send } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { PageSpinner } from '@/components/ui/spinner';
import { Encabezado, INPUT_CLASS } from '@/components/estado/estado-ui';
import { formatDate, formatPorcentaje } from '@/lib/utils';
import {
  PROCEDIMIENTOS,
  PUNTAJE_INICIAL,
  RANGOS_PENDIENTES,
  calcularInforme,
  type ClaveRangoPendiente,
  type DatosInforme,
} from '@/lib/informe-auditoria/puntaje';
import type { AtrasoInventarioHoy } from '@/lib/kpis/avance-inventario';
import type { ArchivoInforme } from '@/lib/informe-auditoria/pdf';

type Respuesta = {
  fecha: string;
  sucursal: { id: number; nombre: string; domicilio: string; telefono: string };
  auditor: string;
  responsables: Array<{ id: number; nombre: string }>;
  avance: AtrasoInventarioHoy | null;
  onze: { pendientes: Record<ClaveRangoPendiente, number>; vales: number; interfarmacias: number } | null;
};

type ResultadoPublicacion = {
  sharepoint: { ok: true; url: string; ruta: string } | { ok: false; error: string } | null;
  correo: { ok: true; para: string[]; cc: string[]; adjunto: boolean } | { ok: false; error: string } | null;
};

type Reintento = { archivo: ArchivoInforme; fecha: string; periodo: string; resumen: string[] };

type EstadoPublicacion =
  | { estado: 'inactivo' }
  | { estado: 'enviando' }
  | { estado: 'listo'; resultado: ResultadoPublicacion; reintentar?: Reintento }
  | { estado: 'error'; error: string; reintentar: Reintento };

/** Lo que carga el auditor (el resto sale del servidor). */
type Formulario = Omit<DatosInforme, 'sucursal' | 'atraso_inventario_pp' | 'avance'>;

function formularioVacio(fecha: string, auditor: string): Formulario {
  return {
    fecha,
    auditor,
    responsable: '',
    bien_contados: 0,
    mal_recontados: 0,
    mal_facturados: 0,
    origen_no_detectado: 0,
    pendientes: { hasta_10: 0, de_11_a_20: 0, de_21_a_30: 0, mas_de_30: 0 },
    interfarmacias: 0,
    checklist: {
      pendientes: { cumple: null, comentario: '' },
      interfarmacia: { cumple: null, comentario: '' },
      ubicacion: { cumple: null, comentario: '' },
      diferencias: { cumple: null, comentario: '' },
      seguimiento: { cumple: null, comentario: '' },
    },
    observaciones: '',
    compromisos: '',
    responsable_acciones: '',
    fecha_seguimiento: '',
  };
}

const CLAVE_BORRADOR = (sucursalId: number) => `informe-auditoria:${sucursalId}`;

function Numero({
  label,
  value,
  onChange,
  ayuda,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  ayuda?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-gray-700 dark:text-gray-300">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        step={1}
        value={value === 0 ? '' : value}
        placeholder="0"
        onChange={(e) => onChange(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
        className={`${INPUT_CLASS} w-full tabular-nums`}
      />
      {ayuda && <span className="text-[11px] text-gray-500 dark:text-gray-400">{ayuda}</span>}
    </label>
  );
}

function Texto({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-gray-700 dark:text-gray-300">{label}</span>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={3}
        className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm shadow-sm outline-none ring-blue-500 focus:ring-2 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
      />
    </label>
  );
}

type ConfigPublicacion = {
  faltan: string[];
  email_sucursal: string | null;
  /** 'app': cargado en Correos de sucursales; 'erp': el de la sincronización. */
  email_origen: 'app' | 'erp' | null;
  puede_editar_correos: boolean;
  /** Mes al que sugerimos mandarlo (`YYYY-MM`): el anterior si es principio de mes y falta ese informe. */
  periodo_sugerido: string;
  periodos: Array<{ periodo: string; carpeta: string }>;
};

export default function GenerarInformePage() {
  const [data, setData] = useState<Respuesta | null>(null);
  const [error, setError] = useState('');
  const [f, setF] = useState<Formulario | null>(null);
  const [generando, setGenerando] = useState(false);
  const [configPublicacion, setConfigPublicacion] = useState<ConfigPublicacion | null>(
    null
  );
  const [publicarAlGenerar, setPublicarAlGenerar] = useState(true);
  const [publicacion, setPublicacion] = useState<EstadoPublicacion>({ estado: 'inactivo' });
  /** Mes auditado: la carpeta de SharePoint (`YYYY-MM`). */
  const [periodo, setPeriodo] = useState('');
  const publicable = configPublicacion !== null && configPublicacion.faltan.length === 0;
  const fechaInforme = f?.fecha ?? '';

  useEffect(() => {
    if (!fechaInforme) return;
    let cancelado = false;
    fetch(`/api/informe-auditoria/publicar?fecha=${encodeURIComponent(fechaInforme)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: ConfigPublicacion } | null) => {
        if (cancelado || !json?.data) return;
        setConfigPublicacion(json.data);
        setPeriodo(json.data.periodo_sugerido);
      })
      .catch(() => {
        /* sin publicación: el PDF se descarga igual */
      });
    return () => {
      cancelado = true;
    };
  }, [fechaInforme]);

  useEffect(() => {
    let cancelado = false;
    (async () => {
      try {
        const res = await fetch('/api/informe-auditoria', { cache: 'no-store' });
        const json = (await res.json()) as { data?: Respuesta; error?: string };
        if (cancelado) return;
        if (!res.ok || !json.data) {
          setError(json.error ?? 'No se pudieron cargar los datos del informe');
          return;
        }
        const d = json.data;
        let inicial = formularioVacio(d.fecha, d.auditor);
        try {
          const guardado = localStorage.getItem(CLAVE_BORRADOR(d.sucursal.id));
          if (guardado) {
            const b = JSON.parse(guardado) as Formulario;
            // El borrador vale para el mismo día; si es de otro, se empieza de cero.
            if (b?.fecha === d.fecha) inicial = { ...inicial, ...b };
          }
        } catch {
          /* sin borrador */
        }
        setData(d);
        setF(inicial);
      } catch {
        if (!cancelado) setError('Error de red al cargar los datos del informe');
      }
    })();
    return () => {
      cancelado = true;
    };
  }, []);

  useEffect(() => {
    if (!data || !f) return;
    try {
      localStorage.setItem(CLAVE_BORRADOR(data.sucursal.id), JSON.stringify(f));
    } catch {
      /* el borrador es una comodidad */
    }
  }, [data, f]);

  const datos: DatosInforme | null = useMemo(() => {
    if (!data || !f) return null;
    const a = data.avance?.estado === 'ok' ? data.avance : null;
    return {
      ...f,
      sucursal: data.sucursal.nombre,
      atraso_inventario_pp: a?.atraso_pp ?? 0,
      avance: a ? { real_pct: a.real_pct, esperado_pct: a.esperado_pct, trimestre: a.trimestre } : null,
    };
  }, [data, f]);

  const r = useMemo(() => (datos ? calcularInforme(datos) : null), [datos]);

  if (error) {
    return <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>;
  }
  if (!data || !f || !datos || !r) return <PageSpinner />;

  const set = <K extends keyof Formulario>(k: K, v: Formulario[K]) => setF((prev) => (prev ? { ...prev, [k]: v } : prev));
  const sinChecklist = PROCEDIMIENTOS.filter((p) => f.checklist[p.clave].cumple === null).length;
  const faltaResponsable = !f.responsable.trim();
  const a = data.avance;

  async function publicar({ archivo, fecha, periodo, resumen }: Reintento) {
    const reintentar = { archivo, fecha, periodo, resumen };
    setPublicacion({ estado: 'enviando' });
    try {
      const form = new FormData();
      form.set('archivo', new File([archivo.blob], archivo.nombre, { type: archivo.blob.type }));
      form.set('fecha', fecha);
      form.set('periodo', periodo);
      form.set('resumen', JSON.stringify(resumen));
      const res = await fetch('/api/informe-auditoria/publicar', { method: 'POST', body: form });
      const json = (await res.json().catch(() => ({}))) as { data?: ResultadoPublicacion; error?: string };
      if (!res.ok || !json.data) {
        setPublicacion({ estado: 'error', error: json.error ?? 'No se pudo publicar el informe.', reintentar });
        return;
      }
      const fallo = json.data.sharepoint?.ok === false || json.data.correo?.ok === false;
      setPublicacion({ estado: 'listo', resultado: json.data, reintentar: fallo ? reintentar : undefined });
    } catch {
      setPublicacion({ estado: 'error', error: 'No se pudo publicar el informe.', reintentar });
    }
  }

  async function generar() {
    if (!datos || !data || !r) return;
    setGenerando(true);
    try {
      const { descargarArchivo, generarPdfInformeAuditoria } = await import('@/lib/informe-auditoria/pdf');
      const archivo = await generarPdfInformeAuditoria(datos, {
        domicilio: data.sucursal.domicilio,
        telefono: data.sucursal.telefono,
        generado_por: data.auditor,
      });
      descargarArchivo(archivo);
      if (publicable && publicarAlGenerar) {
        await publicar({
          archivo,
          fecha: datos.fecha,
          periodo: periodo || datos.fecha.slice(0, 7),
          resumen: [
            `Puntaje final: ${r.puntaje_final}`,
            `Productos auditados: ${r.auditados.toLocaleString('es-AR')} (${r.pct_diferencia} % con diferencia)`,
            `Auditor/a: ${datos.auditor}`,
            datos.responsable ? `Responsable presente: ${datos.responsable}` : '',
          ].filter(Boolean),
        });
      }
    } finally {
      setGenerando(false);
    }
  }

  function limpiar() {
    if (!data) return;
    if (!window.confirm('¿Borrar todo lo cargado y empezar un informe nuevo?')) return;
    setF(formularioVacio(data.fecha, data.auditor));
  }

  const colorPuntaje =
    r.puntaje_final >= 85
      ? 'text-emerald-700 dark:text-emerald-300'
      : r.puntaje_final >= 70
        ? 'text-amber-700 dark:text-amber-300'
        : 'text-red-700 dark:text-red-300';

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">Generar informe</h1>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          Auditoría de stock y cumplimiento de procedimientos · {data.sucursal.nombre}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="flex flex-col gap-6 xl:col-span-2">
          <Card>
            <Encabezado
              icono={<ClipboardCheck className="h-5 w-5" />}
              titulo="1. Datos generales"
              subtitulo="La sucursal es la de la sesión"
            />
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Fecha</span>
                <input
                  type="date"
                  value={f.fecha}
                  onChange={(e) => set('fecha', e.target.value || data.fecha)}
                  className={`${INPUT_CLASS} w-full`}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Sucursal</span>
                <input value={data.sucursal.nombre} readOnly className={`${INPUT_CLASS} w-full bg-gray-50 dark:bg-gray-800`} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Auditor/a</span>
                <input value={f.auditor} onChange={(e) => set('auditor', e.target.value)} className={`${INPUT_CLASS} w-full`} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Responsable presente</span>
                <select
                  value={f.responsable}
                  onChange={(e) => set('responsable', e.target.value)}
                  className={`${INPUT_CLASS} w-full`}
                >
                  <option value="">Elegir responsable…</option>
                  {data.responsables.map((p) => (
                    <option key={p.id} value={p.nombre}>
                      {p.nombre}
                    </option>
                  ))}
                </select>
              </label>
            </CardContent>
          </Card>

          <Card>
            <Encabezado
              icono={<ListChecks className="h-5 w-5" />}
              titulo="2. Resultado del conteo y pendientes"
              subtitulo="Productos auditados = bien contados + mal recontados + mal facturados + origen no detectado"
            />
            <CardContent className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Numero label="Bien contados" value={f.bien_contados} onChange={(n) => set('bien_contados', n)} />
                <Numero label="Mal recontados" value={f.mal_recontados} onChange={(n) => set('mal_recontados', n)} />
                <Numero label="Mal facturados" value={f.mal_facturados} onChange={(n) => set('mal_facturados', n)} />
                <Numero
                  label="Origen no detectado"
                  value={f.origen_no_detectado}
                  onChange={(n) => set('origen_no_detectado', n)}
                  ayuda="Con diferencia, sin saber si fue conteo o facturación"
                />
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {r.auditados} productos auditados · {r.con_diferencia} con diferencia · {r.pct_diferencia} % de diferencia
              </p>

              <div>
                <p className="mb-2 text-sm font-medium text-gray-800 dark:text-gray-200">
                  Pendientes de entrega sin confirmar, por antigüedad
                </p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {RANGOS_PENDIENTES.map((rg) => (
                    <Numero
                      key={rg.clave}
                      label={rg.etiqueta}
                      value={f.pendientes[rg.clave]}
                      onChange={(n) => set('pendientes', { ...f.pendientes, [rg.clave]: n })}
                      ayuda={`−${rg.puntos} por unidad`}
                    />
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Numero
                  label="Envíos interfarmacia sin recepcionar"
                  value={f.interfarmacias}
                  onChange={(n) => set('interfarmacias', n)}
                  ayuda="−3 por caso"
                />
              </div>

              {data.onze && (
                <div className="flex flex-col gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200 sm:flex-row sm:items-center sm:justify-between">
                  <span>
                    Hoy en Onze: {RANGOS_PENDIENTES.map((rg) => `${data.onze!.pendientes[rg.clave]} (${rg.etiqueta.toLowerCase()})`).join(' · ')}{' '}
                    productos pendientes de entrega en {data.onze.vales} vales, y {data.onze.interfarmacias} envíos
                    interfarmacia sin recepcionar.
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setF((prev) =>
                        prev && data.onze
                          ? { ...prev, pendientes: { ...data.onze.pendientes }, interfarmacias: data.onze.interfarmacias }
                          : prev
                      )
                    }
                    className="shrink-0 rounded-md border border-blue-300 bg-white px-2 py-1 font-medium text-blue-800 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-200"
                  >
                    Usar estos datos
                  </button>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <Encabezado
              icono={<Gauge className="h-5 w-5" />}
              titulo="3. Atraso del inventario diario"
              subtitulo="Avance real contra el esperado hasta ayer (hoy todavía pueden avanzar)"
            />
            <CardContent>
              {a?.estado === 'ok' ? (
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg bg-gray-100 px-3 py-2 dark:bg-gray-800">
                    <p className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-300">Avance real</p>
                    <p className="text-xl font-bold text-gray-900 dark:text-gray-100">{formatPorcentaje(a.real_pct)} %</p>
                    <p className="text-[10px] text-gray-500">
                      {a.inventariados.toLocaleString('es-AR')} de {a.total.toLocaleString('es-AR')}
                    </p>
                  </div>
                  <div className="rounded-lg bg-gray-100 px-3 py-2 dark:bg-gray-800">
                    <p className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-300">Esperado</p>
                    <p className="text-xl font-bold text-gray-900 dark:text-gray-100">{formatPorcentaje(a.esperado_pct)} %</p>
                    <p className="text-[10px] text-gray-500">
                      {a.dias_habiles_transcurridos} de {a.dias_habiles_totales} días hábiles, hasta el {formatDate(a.fecha_corte)}
                    </p>
                  </div>
                  <div className={`rounded-lg px-3 py-2 ${a.atraso_pp > 0 ? 'bg-red-50 dark:bg-red-950/30' : 'bg-emerald-50 dark:bg-emerald-950/30'}`}>
                    <p className="text-[11px] uppercase tracking-wide text-gray-600 dark:text-gray-300">Atraso</p>
                    <p className={`text-xl font-bold ${a.atraso_pp > 0 ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                      {a.atraso_pp > 0 ? `${formatPorcentaje(a.atraso_pp)} %` : 'Al día'}
                    </p>
                    <p className="text-[10px] text-gray-500">{a.trimestre}</p>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-amber-700 dark:text-amber-300">
                  {a?.error ?? 'No se pudo calcular el avance del inventario.'} El informe se genera sin descuento por
                  retraso.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <Encabezado
              icono={<ListChecks className="h-5 w-5" />}
              titulo="4. Checklist de procedimientos"
              subtitulo="Cada «No cumple» resta 5 puntos"
            />
            <CardContent className="flex flex-col divide-y divide-gray-100 dark:divide-gray-800">
              {PROCEDIMIENTOS.map((p) => {
                const item = f.checklist[p.clave];
                const setItem = (cambio: Partial<typeof item>) =>
                  set('checklist', { ...f.checklist, [p.clave]: { ...item, ...cambio } });
                return (
                  <div key={p.clave} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <span className="text-sm text-gray-800 dark:text-gray-200">{p.etiqueta}</span>
                      <div className="flex shrink-0 gap-2">
                        {([
                          [true, 'Cumple', 'border-emerald-600 bg-emerald-600 text-white'],
                          [false, 'No cumple', 'border-red-600 bg-red-600 text-white'],
                        ] as const).map(([valor, etiqueta, activo]) => (
                          <button
                            key={etiqueta}
                            type="button"
                            onClick={() => setItem({ cumple: item.cumple === valor ? null : valor })}
                            className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${
                              item.cumple === valor
                                ? activo
                                : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-slate-900 dark:text-gray-200'
                            }`}
                          >
                            {etiqueta}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      value={item.comentario}
                      onChange={(e) => setItem({ comentario: e.target.value })}
                      placeholder="Evidencia / comentario (opcional)"
                      className={`${INPUT_CLASS} w-full`}
                    />
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <Card>
            <Encabezado
              icono={<NotebookPen className="h-5 w-5" />}
              titulo="6. Anotaciones finales"
              subtitulo="Observaciones y medidas correctivas acordadas con la sucursal"
            />
            <CardContent className="flex flex-col gap-3">
              <Texto label="Observaciones generales" value={f.observaciones} onChange={(s) => set('observaciones', s)} />
              <Texto
                label="Compromisos / acciones correctivas acordadas"
                value={f.compromisos}
                onChange={(s) => set('compromisos', s)}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Responsable de las acciones</span>
                  <input
                    value={f.responsable_acciones}
                    onChange={(e) => set('responsable_acciones', e.target.value)}
                    placeholder="Quién se encarga (opcional)"
                    className={`${INPUT_CLASS} w-full`}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Fecha de seguimiento</span>
                  <input
                    type="date"
                    value={f.fecha_seguimiento}
                    onChange={(e) => set('fecha_seguimiento', e.target.value)}
                    className={`${INPUT_CLASS} w-full`}
                  />
                </label>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="xl:sticky xl:top-4 xl:self-start">
          <Card>
            <Encabezado
              icono={<Gauge className="h-5 w-5" />}
              titulo="5. Puntaje final"
              subtitulo="Se actualiza mientras completás"
            />
            <CardContent className="flex flex-col gap-3">
              <p className={`text-center text-5xl font-bold tabular-nums ${colorPuntaje}`}>{r.puntaje_final}</p>
              <table className="w-full text-sm">
                <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                  <tr>
                    <td className="py-1.5 text-gray-700 dark:text-gray-300">Puntaje inicial</td>
                    <td className="py-1.5 text-right tabular-nums">{PUNTAJE_INICIAL}</td>
                  </tr>
                  {r.descuentos.map((x) => (
                    <tr key={x.concepto} className={x.puntos > 0 ? '' : 'text-gray-400'}>
                      <td className="py-1.5 pr-2" title={x.criterio}>
                        {x.concepto}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{x.puntos > 0 ? `−${x.puntos}` : '0'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {(faltaResponsable || sinChecklist > 0) && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  {[
                    faltaResponsable ? 'Falta elegir el responsable presente.' : '',
                    sinChecklist > 0
                      ? `${sinChecklist} procedimiento${sinChecklist === 1 ? '' : 's'} sin marcar (no descuentan).`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </p>
              )}
              <button
                type="button"
                onClick={() => void generar()}
                disabled={generando}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                <FileDown className="h-4 w-4" />
                {generando ? 'Generando…' : 'Generar PDF'}
              </button>
              {configPublicacion && (
                <PanelPublicacion
                  config={configPublicacion}
                  activa={publicarAlGenerar}
                  onActiva={setPublicarAlGenerar}
                  periodo={periodo}
                  onPeriodo={setPeriodo}
                  publicacion={publicacion}
                  onReintentar={(x) => void publicar(x)}
                />
              )}
              <button
                type="button"
                onClick={limpiar}
                className="text-xs text-gray-500 underline-offset-2 hover:underline dark:text-gray-400"
              >
                Empezar un informe nuevo
              </button>
              <p className="text-[11px] text-gray-500 dark:text-gray-400">
                Lo cargado queda guardado en este navegador hasta generar otro informe o cambiar el día.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function PanelPublicacion({
  config,
  activa,
  onActiva,
  periodo,
  onPeriodo,
  publicacion,
  onReintentar,
}: {
  config: ConfigPublicacion;
  activa: boolean;
  onActiva: (v: boolean) => void;
  periodo: string;
  onPeriodo: (v: string) => void;
  publicacion: EstadoPublicacion;
  onReintentar: (x: Reintento) => void;
}) {
  if (config.faltan.length > 0) {
    return (
      <p className="text-[11px] text-gray-500 dark:text-gray-400">
        La subida a SharePoint y el envío por correo todavía no están configurados: el PDF solo se descarga.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-gray-200 px-3 py-2.5 text-xs dark:border-gray-700">
      <label className="flex items-start gap-2 text-gray-700 dark:text-gray-300">
        <input
          type="checkbox"
          checked={activa}
          onChange={(e) => onActiva(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-gray-300"
        />
        <span>
          Subir a SharePoint y enviar por correo a{' '}
          {config.email_sucursal ? (
            <b className="break-all">{config.email_sucursal}</b>
          ) : (
            <span className="text-amber-700 dark:text-amber-300">la sucursal (no tiene correo cargado)</span>
          )}
          {config.email_origen === 'erp' && <span className="text-gray-500 dark:text-gray-400"> (del ERP)</span>}
          {config.puede_editar_correos && (
            <>
              {' · '}
              <Link href="/admin/correos-sucursales" className="underline">
                {config.email_sucursal ? 'Cambiar' : 'Cargar correo'}
              </Link>
            </>
          )}
        </span>
      </label>

      {activa && config.periodos.length > 0 && (
        <label className="flex flex-wrap items-center gap-2 pl-6 text-gray-700 dark:text-gray-300">
          <span>Carpeta del mes auditado:</span>
          <select
            value={periodo}
            onChange={(e) => onPeriodo(e.target.value)}
            className="rounded-md border border-gray-300 bg-white px-2 py-1 dark:border-gray-600 dark:bg-slate-900"
          >
            {config.periodos.map((p) => (
              <option key={p.periodo} value={p.periodo}>
                {p.carpeta}
              </option>
            ))}
          </select>
          {periodo !== config.periodos[0]?.periodo && (
            <span className="text-amber-700 dark:text-amber-300">mes anterior</span>
          )}
        </label>
      )}

      {publicacion.estado === 'enviando' && (
        <p className="flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
          <Send className="h-3.5 w-3.5" /> Subiendo y enviando…
        </p>
      )}

      {publicacion.estado === 'error' && (
        <p className="flex items-start gap-1.5 text-red-700 dark:text-red-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {publicacion.error}
        </p>
      )}

      {publicacion.estado === 'listo' && (
        <ul className="flex flex-col gap-1">
          {publicacion.resultado.sharepoint && (
            <li
              className={`flex items-start gap-1.5 ${publicacion.resultado.sharepoint.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}
            >
              {publicacion.resultado.sharepoint.ok ? (
                <>
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <a href={publicacion.resultado.sharepoint.url} target="_blank" rel="noreferrer" className="break-all underline">
                    Guardado en {publicacion.resultado.sharepoint.ruta}
                  </a>
                </>
              ) : (
                <>
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>No se pudo subir a SharePoint: {publicacion.resultado.sharepoint.error}</span>
                </>
              )}
            </li>
          )}
          {publicacion.resultado.correo && (
            <li
              className={`flex items-start gap-1.5 ${publicacion.resultado.correo.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}
            >
              {publicacion.resultado.correo.ok ? (
                <>
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-all">
                    Enviado a {publicacion.resultado.correo.para.join(', ')}
                    {publicacion.resultado.correo.adjunto ? '' : ' (con el enlace, el archivo era grande para adjuntar)'}
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>No se pudo enviar el correo: {publicacion.resultado.correo.error}</span>
                </>
              )}
            </li>
          )}
        </ul>
      )}

      {(publicacion.estado === 'error' || publicacion.estado === 'listo') && publicacion.reintentar && (
        <button
          type="button"
          onClick={() => onReintentar(publicacion.reintentar!)}
          className="self-start rounded-md border border-gray-300 px-2.5 py-1 font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
        >
          Reintentar
        </button>
      )}
    </div>
  );
}
