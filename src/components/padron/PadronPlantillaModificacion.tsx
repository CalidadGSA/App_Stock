'use client';

import { useMemo, useRef, useState } from 'react';
import { FileDown, FileUp, Lock, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { PadronMeta } from '@/lib/padron-final-crud';
import { evaluarValor, type ValorCatalogo } from '@/lib/padron/valores-catalogo';
import type {
  CorreccionImportacion,
  ErrorImportacion,
  ResultadoImportacion,
} from '@/lib/padron-plantilla-modificacion';
import { COLUMNA_CENTRALIZADO, esColumnaCompra, type DrogueriaCompra } from '@/lib/padron/compra-droguerias';
import PadronCampoCompra from '@/components/padron/PadronCampoCompra';

/** Mismo límite que el servidor (`MAX_FILAS_IMPORTACION`). */
const MAX_FILAS_IMPORTACION = 200_000;

const fmt = (n: number) => n.toLocaleString('es-AR');

/** Descarga la respuesta como archivo. Devuelve el error del servidor, si hubo. */
async function descargarRespuesta(res: Response, nombrePorDefecto: string): Promise<string | null> {
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    return json.error ?? 'No se pudo descargar el archivo';
  }
  const blob = await res.blob();
  const match = (res.headers.get('Content-Disposition') ?? '').match(/filename="(.+)"/);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = match?.[1] ?? nombrePorDefecto;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return null;
}

function esEditable(meta: PadronMeta, name: string): boolean {
  const c = meta.columns.find((x) => x.name === name);
  return !!c && c.name !== meta.primaryKey && !c.syncedFrom;
}

function Panel({
  titulo,
  icono,
  onCerrar,
  children,
  pie,
}: {
  titulo: string;
  icono: React.ReactNode;
  onCerrar: () => void;
  children: React.ReactNode;
  pie: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex">
      <button type="button" className="flex-1 bg-black/40" aria-label="Cerrar" onClick={onCerrar} />
      <div className="flex h-full w-full max-w-4xl flex-col border-l border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-900">
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3 dark:border-gray-800">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-gray-100">
            {icono}
            {titulo}
          </h2>
          <button
            type="button"
            onClick={onCerrar}
            className="rounded-md p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 px-4 py-3 dark:border-gray-800">
          {pie}
        </div>
      </div>
    </div>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{titulo}</h3>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Exportar plantilla
// ---------------------------------------------------------------------------

type ModoPlantilla = 'vacia' | 'datos';

export function PadronPlantillaExportar({
  meta,
  columnasTabla,
  totalTabla,
  paramsTabla,
  onCerrar,
}: {
  meta: PadronMeta;
  /** Columnas visibles en la tabla (para la variante con datos). */
  columnasTabla: string[];
  /** Productos que muestra la tabla con la búsqueda y los filtros actuales. */
  totalTabla: number;
  /** Búsqueda, filtros, columnas y orden de la tabla, como en «Exportar Excel». */
  paramsTabla: URLSearchParams;
  onCerrar: () => void;
}) {
  const editables = useMemo(
    () =>
      meta.columns
        .filter((c) => esEditable(meta, c.name))
        .map((c) => c.name)
        .sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' })),
    [meta]
  );
  const [modo, setModo] = useState<ModoPlantilla>('vacia');
  const [elegidas, setElegidas] = useState<string[]>([]);
  const [filtroCol, setFiltroCol] = useState('');
  const [descargando, setDescargando] = useState(false);
  const [error, setError] = useState('');

  const visibles = useMemo(() => {
    const t = filtroCol.trim().toLowerCase();
    return t ? editables.filter((c) => c.toLowerCase().includes(t)) : editables;
  }, [editables, filtroCol]);

  const colsDatos = useMemo(
    () => [meta.primaryKey, ...columnasTabla.filter((c) => c !== meta.primaryKey)],
    [meta.primaryKey, columnasTabla]
  );
  const editablesDatos = colsDatos.filter((c) => esEditable(meta, c));
  const noEditablesDatos = colsDatos.filter((c) => c !== meta.primaryKey && !esEditable(meta, c));

  function toggle(col: string) {
    setElegidas((prev) => (prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]));
  }

  const puedeDescargar =
    modo === 'vacia' ? elegidas.length > 0 : totalTabla > 0 && editablesDatos.length > 0;

  async function descargar() {
    setDescargando(true);
    setError('');
    try {
      let res: Response;
      if (modo === 'vacia') {
        // Respeta el orden del padrón, no el orden en que se tildaron.
        const orden = meta.columns.map((c) => c.name).filter((c) => elegidas.includes(c));
        res = await fetch(
          `/api/admin/padron-productos/plantilla?columns=${encodeURIComponent(orden.join(','))}`
        );
      } else {
        const params = new URLSearchParams(paramsTabla);
        params.set('modo', 'plantilla');
        params.set('columns', colsDatos.join(','));
        res = await fetch(`/api/admin/padron-productos/export?${params.toString()}`);
      }
      const err = await descargarRespuesta(res, 'padron-plantilla.xlsx');
      if (err) setError(err);
      else onCerrar();
    } catch {
      setError('Error de red al descargar la plantilla');
    } finally {
      setDescargando(false);
    }
  }

  const opcion = (valor: ModoPlantilla, titulo: string, detalle: string) => (
    <label
      className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
        modo === valor
          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40'
          : 'border-gray-200 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800'
      }`}
    >
      <input type="radio" className="mt-1" checked={modo === valor} onChange={() => setModo(valor)} />
      <span>
        <span className="font-medium text-gray-900 dark:text-gray-100">{titulo}</span>
        <span className="block text-xs text-gray-500">{detalle}</span>
      </span>
    </label>
  );

  return (
    <Panel
      titulo="Plantilla de modificación"
      icono={<FileDown className="h-5 w-5 text-blue-600" />}
      onCerrar={onCerrar}
      pie={
        <>
          <p className="text-xs text-gray-600 dark:text-gray-400">
            Completala y subila con «Importar modificaciones».
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={onCerrar} disabled={descargando}>
              Cancelar
            </Button>
            <Button size="sm" loading={descargando} disabled={!puedeDescargar} onClick={() => void descargar()}>
              Descargar plantilla
            </Button>
          </div>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Seccion titulo="1 · Tipo de plantilla">
          <div className="flex flex-col gap-2">
            {opcion(
              'vacia',
              'Vacía (solo cabeceras)',
              `Columna ${meta.primaryKey} y las columnas editables que elijas. Pegás los ids y los valores nuevos.`
            )}
            {opcion(
              'datos',
              `Con los datos de la tabla (${fmt(totalTabla)} productos)`,
              'Lo que estás viendo, con la búsqueda, los filtros y las columnas actuales. Las columnas no editables salen en salmón y se ignoran al importar.'
            )}
          </div>
        </Seccion>

        {modo === 'vacia' ? (
          <Seccion titulo="2 · Columnas a modificar">
            <Input
              placeholder="Filtrar columnas…"
              value={filtroCol}
              onChange={(e) => setFiltroCol(e.target.value)}
            />
            <div className="mt-2 flex items-center gap-3 text-xs">
              <button
                type="button"
                className="text-blue-700 underline-offset-2 hover:underline"
                onClick={() => setElegidas((prev) => Array.from(new Set([...prev, ...visibles])))}
              >
                Tildar {filtroCol.trim() ? 'las filtradas' : 'todas'}
              </button>
              <button
                type="button"
                className="text-gray-600 underline-offset-2 hover:underline"
                onClick={() => setElegidas([])}
              >
                Ninguna
              </button>
              <span className="text-gray-500">{elegidas.length} elegidas</span>
            </div>
            <div className="mt-2 flex max-h-60 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-gray-200 bg-gray-50 p-2 dark:border-gray-700 dark:bg-gray-800/50">
              <span className="rounded border border-gray-400 bg-gray-500 px-2 py-0.5 text-xs text-white" title="Siempre incluida">
                {meta.primaryKey}
              </span>
              {visibles.map((c) => {
                const on = elegidas.includes(c);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => toggle(c)}
                    className={`rounded border px-2 py-0.5 text-xs ${
                      on
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200'
                    }`}
                  >
                    {c}
                  </button>
                );
              })}
              {visibles.length === 0 && <p className="text-xs text-gray-500">Ninguna columna coincide.</p>}
            </div>
            <p className="mt-1 flex items-center gap-1 text-[11px] text-gray-500">
              <Lock className="h-3 w-3" />
              Las columnas que vienen de Plex u Onze no se listan: las escribe el sync.
            </p>
          </Seccion>
        ) : (
          <Seccion titulo="2 · Qué va en el archivo">
            <div className="flex flex-col gap-2 text-sm text-gray-700 dark:text-gray-300">
              <p>
                <span className="font-semibold">{fmt(totalTabla)}</span> productos ·{' '}
                <span className="font-semibold">{colsDatos.length}</span> columnas (las visibles en la tabla).
              </p>
              <div className="flex flex-wrap gap-1.5">
                <span className="rounded border border-gray-400 bg-gray-500 px-2 py-0.5 text-xs text-white">
                  {meta.primaryKey}
                </span>
                {editablesDatos.map((c) => (
                  <span key={c} className="rounded border border-blue-600 bg-blue-600 px-2 py-0.5 text-xs text-white">
                    {c}
                  </span>
                ))}
                {noEditablesDatos.map((c) => (
                  <span
                    key={c}
                    className="rounded border border-orange-300 bg-[#fad4c0] px-2 py-0.5 text-xs text-gray-800"
                    title="Se sincroniza desde Plex / Onze: se ignora al importar"
                  >
                    {c}
                  </span>
                ))}
              </div>
              <p className="text-xs text-gray-500">
                Azul = editable · salmón = no editable (se ignora al importar). Para agregar o sacar columnas usá
                «Columnas» en la tabla.
              </p>
              {editablesDatos.length === 0 && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Ninguna columna visible es editable: mostrá al menos una en la tabla.
                </p>
              )}
              {totalTabla > MAX_FILAS_IMPORTACION && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Se pueden importar hasta {fmt(MAX_FILAS_IMPORTACION)} filas por archivo. Acotá la búsqueda o los
                  filtros, o partí el archivo antes de subirlo.
                </p>
              )}
            </div>
          </Seccion>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>
        )}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Importar modificaciones
// ---------------------------------------------------------------------------

const claveCorreccion = (pk: string, columna: string) => `${pk}\u0000${columna}`;

/** Campo para corregir en la vista previa un valor inválido del archivo. */
function EditorCorreccion({
  error,
  valor,
  droguerias,
  disabled,
  onChange,
}: {
  error: ErrorImportacion;
  /** Corrección actual, o `undefined` si todavía no se tocó. */
  valor: string | undefined;
  droguerias: DrogueriaCompra[] | null;
  disabled: boolean;
  onChange: (nuevo: string | undefined) => void;
}) {
  if (error.columna.toLowerCase() === COLUMNA_CENTRALIZADO) {
    return (
      <select
        value={valor ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || undefined)}
        className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs"
      >
        <option value="">— Elegir —</option>
        <option value="S">S · Se compra por la app</option>
        <option value="N">N · No se compra por la app</option>
      </select>
    );
  }
  if (esColumnaCompra(error.columna)) {
    return (
      <PadronCampoCompra
        columna={error.columna}
        valor={valor ?? error.valor}
        droguerias={droguerias}
        disabled={disabled}
        ocultarAvisoInvalido
        onChange={(v) => onChange(v)}
      />
    );
  }
  return (
    <Input
      value={valor ?? error.valor}
      disabled={disabled}
      className="h-7 text-xs"
      onChange={(e) => onChange(e.target.value.trim() === '' ? undefined : e.target.value)}
    />
  );
}

export function PadronImportarModificaciones({
  catalogos,
  droguerias,
  confirmar,
  onCerrar,
  onAplicado,
}: {
  catalogos: Record<string, ValorCatalogo[]>;
  /** Códigos válidos de compra_exclusiva, para corregir en la vista previa. */
  droguerias: DrogueriaCompra[] | null;
  confirmar: (opts: { title: string; message: string; confirmLabel: string }) => Promise<boolean>;
  onCerrar: () => void;
  onAplicado: (r: ResultadoImportacion) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [vaciar, setVaciar] = useState(false);
  const [previa, setPrevia] = useState<ResultadoImportacion | null>(null);
  const [cargando, setCargando] = useState<'revisar' | 'aplicar' | null>(null);
  const [error, setError] = useState('');
  // Valores inválidos corregidos a mano en la vista previa (clave: id + columna).
  const [correcciones, setCorrecciones] = useState<Record<string, CorreccionImportacion>>({});
  // Correcciones con las que se armó la vista previa actual: se aplica exactamente eso.
  const [correccionesRevisadas, setCorreccionesRevisadas] = useState('[]');
  const jsonCorrecciones = useMemo(() => JSON.stringify(Object.values(correcciones)), [correcciones]);
  const cantidadCorrecciones = Object.keys(correcciones).length;
  const correccionesPendientes = jsonCorrecciones !== correccionesRevisadas;

  function reiniciarCorrecciones() {
    setCorrecciones({});
    setCorreccionesRevisadas('[]');
  }

  function corregir(e: ErrorImportacion, valor: string | undefined) {
    const clave = claveCorreccion(e.pk, e.columna);
    setCorrecciones((prev) => {
      const next = { ...prev };
      if (valor === undefined) delete next[clave];
      else next[clave] = { pk: e.pk, columna: e.columna, valor };
      return next;
    });
  }

  async function enviar(aplicar: boolean, correccionesJson: string): Promise<ResultadoImportacion | null> {
    if (!archivo) return null;
    const form = new FormData();
    form.set('archivo', archivo);
    form.set('aplicar', aplicar ? '1' : '0');
    form.set('vaciar', vaciar ? '1' : '0');
    form.set('correcciones', correccionesJson);
    const res = await fetch('/api/admin/padron-productos/importar', { method: 'POST', body: form });
    const json = (await res.json().catch(() => ({}))) as ResultadoImportacion & { error?: string };
    if (!res.ok) {
      setError(json.error ?? 'Error al leer el archivo');
      return null;
    }
    return json;
  }

  async function revisar() {
    setCargando('revisar');
    setError('');
    setPrevia(null);
    reiniciarCorrecciones();
    try {
      setPrevia(await enviar(false, '[]'));
    } catch {
      setError('Error de red al subir el archivo');
    } finally {
      setCargando(null);
    }
  }

  /** Vuelve a armar la vista previa con las correcciones (el servidor las valida igual que el archivo). */
  async function revisarCorrecciones() {
    const enviadas = jsonCorrecciones;
    setCargando('revisar');
    setError('');
    try {
      const r = await enviar(false, enviadas);
      if (r) {
        setPrevia(r);
        setCorreccionesRevisadas(enviadas);
      }
    } catch {
      setError('Error de red al revisar las correcciones');
    } finally {
      setCargando(null);
    }
  }

  async function aplicar() {
    if (!previa) return;
    let mensaje = `Se van a guardar ${fmt(previa.totalCambios)} cambios en ${fmt(
      previa.productosConCambios
    )} productos (${Object.keys(previa.cambiosPorColumna).join(', ')}).`;
    if (vaciar) mensaje += '\n\nLas celdas vacías van a BORRAR el valor actual.';
    if (cantidadCorrecciones > 0) {
      mensaje += `\n\nIncluye ${fmt(cantidadCorrecciones)} valores corregidos en la vista previa.`;
    }
    if (previa.totalErrores > 0) {
      mensaje += `\n\nHay ${fmt(previa.totalErrores)} valores inválidos que NO se van a guardar.`;
    }
    if (previa.valoresNuevos.length > 0) {
      const detalle = previa.valoresNuevos
        .slice(0, 15)
        .map((v) => {
          const ev = evaluarValor(v.valor, catalogos[v.columna.toLowerCase()] ?? []);
          const similares = ev?.tipo === 'nuevo' ? ev.similares.map((s) => s.valor) : [];
          return `• ${v.columna}: «${v.valor}» (${v.productos} prod.)${
            similares.length ? `\n   Parecidos que ya existen: ${similares.join(', ')}` : ''
          }`;
        })
        .join('\n');
      mensaje += `\n\nEstos valores no existen todavía en el padrón:\n${detalle}${
        previa.valoresNuevos.length > 15 ? `\n… y ${previa.valoresNuevos.length - 15} más` : ''
      }\n\nSi alguno es un error de tipeo, cancelá y corregí el archivo.`;
    }
    const ok = await confirmar({ title: 'Aplicar modificaciones', message: mensaje, confirmLabel: 'Aplicar' });
    if (!ok) return;

    setCargando('aplicar');
    setError('');
    try {
      const r = await enviar(true, correccionesRevisadas);
      if (r) onAplicado(r);
    } catch {
      setError('Error de red al aplicar los cambios');
    } finally {
      setCargando(null);
    }
  }

  const stat = (label: string, valor: number, tono: 'normal' | 'ok' | 'warn' = 'normal') => (
    <div
      className={`rounded-lg border px-3 py-2 ${
        tono === 'ok'
          ? 'border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/40'
          : tono === 'warn' && valor > 0
            ? 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40'
            : 'border-gray-200 dark:border-gray-700'
      }`}
    >
      <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">{fmt(valor)}</p>
      <p className="text-[11px] text-gray-600 dark:text-gray-400">{label}</p>
    </div>
  );

  return (
    <Panel
      titulo="Importar modificaciones"
      icono={<FileUp className="h-5 w-5 text-blue-600" />}
      onCerrar={onCerrar}
      pie={
        <>
          <p className="text-xs text-gray-600 dark:text-gray-400">
            {previa
              ? previa.totalCambios > 0
                ? `${fmt(previa.totalCambios)} cambios en ${fmt(previa.productosConCambios)} productos`
                : 'No hay cambios para guardar'
              : 'Subí la plantilla completada'}
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={onCerrar} disabled={cargando !== null}>
              Cancelar
            </Button>
            {!previa ? (
              <Button
                size="sm"
                loading={cargando === 'revisar'}
                disabled={!archivo}
                onClick={() => void revisar()}
              >
                Revisar archivo
              </Button>
            ) : (
              <Button
                size="sm"
                loading={cargando === 'aplicar'}
                disabled={previa.totalCambios === 0 || correccionesPendientes || cargando !== null}
                title={correccionesPendientes ? 'Primero revisá las correcciones' : undefined}
                onClick={() => void aplicar()}
              >
                Aplicar {fmt(previa.totalCambios)} cambios
              </Button>
            )}
          </div>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Seccion titulo="1 · Archivo">
          <div className="flex flex-col gap-2">
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="block w-full text-sm text-gray-700 file:mr-3 file:rounded-md file:border-0 file:bg-blue-600 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-white hover:file:bg-blue-700 dark:text-gray-300"
              onChange={(e) => {
                setArchivo(e.target.files?.[0] ?? null);
                setPrevia(null);
                reiniciarCorrecciones();
                setError('');
              }}
            />
            <label className="flex cursor-pointer items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                className="mt-1"
                checked={vaciar}
                onChange={(e) => {
                  setVaciar(e.target.checked);
                  setPrevia(null);
                  reiniciarCorrecciones();
                }}
              />
              <span>
                Las celdas vacías borran el valor
                <span className="block text-xs text-gray-500">
                  Sin tildar, una celda vacía deja el valor como está.
                </span>
              </span>
            </label>
            <p className="text-xs text-gray-500">
              Se cruza por la clave del producto y solo se guardan las columnas editables que cambiaron. Las
              columnas de Plex / Onze se ignoran.
            </p>
          </div>
        </Seccion>

        {previa && (
          <>
            <Seccion titulo="2 · Resumen">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {stat('Productos en el archivo', previa.productosEnArchivo)}
                {stat('Con cambios', previa.productosConCambios, 'ok')}
                {stat('Cambios (celdas)', previa.totalCambios, 'ok')}
                {stat('Ids no encontrados', previa.noEncontrados, 'warn')}
                {stat('Valores inválidos', previa.totalErrores, 'warn')}
                {stat('Ids repetidos', previa.idsDuplicados, 'warn')}
                {stat('Filas sin id', previa.filasSinId, 'warn')}
                {stat('Valores nuevos de categoría', previa.valoresNuevos.length, 'warn')}
              </div>
              <div className="mt-3 flex flex-col gap-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-gray-500">Se actualizan:</span>
                  {previa.columnasAplicables.map((c) => (
                    <span key={c} className="rounded border border-blue-600 bg-blue-600 px-2 py-0.5 text-white">
                      {c}
                      {previa.cambiosPorColumna[c] ? ` · ${fmt(previa.cambiosPorColumna[c])}` : ' · 0'}
                    </span>
                  ))}
                </div>
                {previa.columnasIgnoradasSync.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-gray-500">Ignoradas (Plex / Onze):</span>
                    {previa.columnasIgnoradasSync.map((c) => (
                      <span key={c} className="rounded border border-orange-300 bg-[#fad4c0] px-2 py-0.5 text-gray-800">
                        {c}
                      </span>
                    ))}
                  </div>
                )}
                {previa.columnasDesconocidas.length > 0 && (
                  <p className="text-amber-700">
                    Columnas que no existen en el padrón (se ignoran): {previa.columnasDesconocidas.join(', ')}
                  </p>
                )}
                {previa.idsDuplicados > 0 && (
                  <p className="text-amber-700">Hay ids repetidos: para cada uno vale la última fila del archivo.</p>
                )}
                {previa.noEncontrados > 0 && (
                  <p className="text-amber-700">
                    Ids que no están en el padrón (se ignoran): {previa.muestraNoEncontrados.join(', ')}
                    {previa.noEncontrados > previa.muestraNoEncontrados.length ? '…' : ''}
                  </p>
                )}
              </div>
            </Seccion>

            {(previa.errores.length > 0 || cantidadCorrecciones > 0) && (
              <Seccion titulo={`Valores inválidos (${fmt(previa.totalErrores)}) — no se guardan salvo que los corrijas`}>
                {previa.errores.length > 0 && (
                  <p className="mb-2 text-xs text-gray-600 dark:text-gray-400">
                    Podés corregirlos acá sin volver a importar el archivo. Después tocá «Revisar correcciones»:
                    los que queden bien pasan a la lista de cambios.
                    {previa.totalErrores > previa.errores.length &&
                      ` Se muestran los primeros ${fmt(previa.errores.length)}; el resto hay que corregirlo en el archivo.`}
                  </p>
                )}
                {previa.errores.length > 0 && (
                  <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-amber-200">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 z-10 bg-amber-50 text-left dark:bg-amber-950">
                        <tr>
                          <th className="px-2 py-1">Fila</th>
                          <th className="px-2 py-1">Columna</th>
                          <th className="px-2 py-1">Valor</th>
                          <th className="px-2 py-1">Motivo</th>
                          <th className="min-w-[16rem] px-2 py-1">Corrección</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previa.errores.map((e) => {
                          const corr = correcciones[claveCorreccion(e.pk, e.columna)];
                          return (
                            <tr
                              key={claveCorreccion(e.pk, e.columna)}
                              className={`border-t border-amber-100 align-top ${corr ? 'bg-green-50 dark:bg-green-950/30' : ''}`}
                            >
                              <td className="px-2 py-1">{e.fila}</td>
                              <td className="px-2 py-1">{e.columna}</td>
                              <td className="px-2 py-1">{e.valor}</td>
                              <td className="px-2 py-1">{e.motivo}</td>
                              <td className="px-2 py-1">
                                <EditorCorreccion
                                  error={e}
                                  valor={corr?.valor ?? undefined}
                                  droguerias={droguerias}
                                  disabled={cargando !== null}
                                  onChange={(v) => corregir(e, v)}
                                />
                                {corr && (
                                  <button
                                    type="button"
                                    className="mt-1 text-[11px] text-gray-500 underline hover:text-gray-700"
                                    onClick={() => corregir(e, undefined)}
                                  >
                                    Deshacer corrección
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    loading={cargando === 'revisar'}
                    disabled={!correccionesPendientes || cargando !== null}
                    onClick={() => void revisarCorrecciones()}
                  >
                    Revisar correcciones
                  </Button>
                  <span className="text-xs text-gray-600 dark:text-gray-400">
                    {correccionesPendientes
                      ? 'Hay correcciones sin revisar: revisalas antes de aplicar.'
                      : cantidadCorrecciones > 0
                        ? `${fmt(cantidadCorrecciones)} valores corregidos, ya incluidos en los cambios.`
                        : 'Todavía no corregiste ningún valor.'}
                  </span>
                </div>
              </Seccion>
            )}

            {previa.muestraCambios.length > 0 && (
              <Seccion
                titulo={`Cambios${
                  previa.totalCambios > previa.muestraCambios.length
                    ? ` (primeros ${fmt(previa.muestraCambios.length)} de ${fmt(previa.totalCambios)})`
                    : ''
                }`}
              >
                <div className="max-h-80 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-gray-50 text-left dark:bg-gray-800">
                      <tr>
                        <th className="px-2 py-1">Id</th>
                        <th className="px-2 py-1">Producto</th>
                        <th className="px-2 py-1">Presentación</th>
                        <th className="px-2 py-1">Columna</th>
                        <th className="px-2 py-1">Antes</th>
                        <th className="px-2 py-1">Después</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previa.muestraCambios.map((c, i) => (
                        <tr key={i} className="border-t border-gray-100 dark:border-gray-800">
                          <td className="px-2 py-1 font-mono">{c.pk}</td>
                          <td className="px-2 py-1">{c.producto ?? '—'}</td>
                          <td className="px-2 py-1 text-gray-600 dark:text-gray-400">{c.presentacion ?? '—'}</td>
                          <td className="px-2 py-1">{c.columna}</td>
                          <td className="px-2 py-1 text-gray-500 line-through decoration-gray-400">
                            {c.antes ?? <em className="no-underline">vacío</em>}
                          </td>
                          <td className="px-2 py-1 font-medium text-gray-900 dark:text-gray-100">
                            {c.despues || <em className="text-red-600">vacío</em>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Seccion>
            )}
          </>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>
        )}
      </div>
    </Panel>
  );
}
