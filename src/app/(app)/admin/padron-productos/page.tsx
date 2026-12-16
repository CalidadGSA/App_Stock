'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  Columns3,
  RefreshCw,
  Wand2,
  Table2,
  X,
  DatabaseZap,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PageSpinner } from '@/components/ui/spinner';
import PadronProductoEditor from '@/components/padron/PadronProductoEditor';
import PadronEdicionMasiva from '@/components/padron/PadronEdicionMasiva';
import PadronListMobile from '@/components/padron/PadronListMobile';
import PadronFiltroColumna from '@/components/padron/PadronFiltroColumna';
import PadronMenuExcel from '@/components/padron/PadronMenuExcel';
import {
  PadronImportarModificaciones,
  PadronPlantillaExportar,
} from '@/components/padron/PadronPlantillaModificacion';
import {
  COLUMNAS_PADRON_CON_CATALOGO,
  evaluarValor,
  type ValorCatalogo,
} from '@/lib/padron/valores-catalogo';
import { useAppNotify } from '@/components/notifications/AppNotificationProvider';
import type { DrogueriaCompra } from '@/lib/padron/compra-droguerias';
import {
  DATATABLE_CARD_BODY_CLASS,
  DATATABLE_CARD_CLASS,
  DATATABLE_SECTION_CLASS,
  DATATABLE_STICKY_THEAD,
  DATATABLE_PAGE_ROOT,
} from '@/components/list/datatable-classes';
import { DatatableFooter } from '@/components/list/DatatableFooter';
import { DatatableScrollArea } from '@/components/list/DatatableScrollArea';
import { DatatableToolbar } from '@/components/list/DatatableToolbar';
import {
  type TamPaginaDatatable,
  TAM_PAGINA_DATATABLE_DEFAULT,
} from '@/components/list/datatable-pagination';
import { useVentanaVirtual } from '@/components/list/use-ventana-virtual';
import { useMediaQuery } from '@/lib/ui/use-media-query';
import type { PadronFiltrosColumna, PadronMeta, PadronSortDir } from '@/lib/padron-final-crud';

type Row = Record<string, unknown>;

/** Con "Todos" el padrón se pide de a bloques, a medida que se scrollea. */
const TAM_BLOQUE_TODOS = 500;
/** Bloques que se guardan como máximo con "Todos"; se descartan los más lejanos. */
const MAX_BLOQUES_EN_MEMORIA = 60;
/** Alto de una fila de la tabla hasta medir la primera que se dibuja. */
const ALTURA_FILA_INICIAL = 51;

function formatCell(value: unknown, max = 48): string {
  if (value === null || value === undefined) return '—';
  const s = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…`;
}

type CorridaSync = {
  runId: number;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  triggerSource: string | null;
  requestedBy: string | null;
};

/** Último sync del padrón (de esta app, de Abastecimiento o del cron de las 3:00). */
function IndicadorUltimoSync({ corrida }: { corrida: CorridaSync }) {
  const cuando = new Date(corrida.finishedAt ?? corrida.startedAt);
  const hoy = new Date().toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
  const dia = cuando.toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
  const hora = cuando.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'America/Argentina/Buenos_Aires',
  });
  const quien = corrida.triggerSource === 'scheduled_01am' ? 'cron diario' : corrida.requestedBy || 'manual';
  const ok = corrida.status === 'ok';
  return (
    <p className={`mt-0.5 text-xs ${ok ? 'text-gray-500 dark:text-gray-400' : 'text-red-600 dark:text-red-400'}`}>
      Último sync: {dia === hoy ? 'hoy' : dia} {hora} · {quien} · {ok ? 'OK' : corrida.status === 'aborted' ? 'interrumpido' : 'con error'} (#{corrida.runId})
    </p>
  );
}

export default function PadronProductosPage() {
  const router = useRouter();
  const notify = useAppNotify();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [meta, setMeta] = useState<PadronMeta | null>(null);
  /** Último `meta` aplicado, para comparar sin depender del estado (evita recargas en bucle). */
  const metaRef = useRef<PadronMeta | null>(null);
  /** Filas de la página actual (con 20/50/100 por página). */
  const [rows, setRows] = useState<Row[]>([]);
  /**
   * Con "Todos": filas por número de bloque (el bloque `b` arranca en la fila
   * `b * TAM_BLOQUE_TODOS`). Solo están los bloques que se vieron, no todo el padrón.
   */
  const [bloques, setBloques] = useState<Map<number, Row[]>>(() => new Map());
  const bloquesRef = useRef(bloques);
  const bloquesEnCursoRef = useRef(new Set<number>());
  /** Sube con cada recarga: las respuestas de pedidos anteriores se descartan. */
  const generacionRef = useRef(0);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [tamPagina, setTamPagina] = useState<TamPaginaDatatable>(TAM_PAGINA_DATATABLE_DEFAULT);
  const modoTodos = tamPagina === 'all';
  const pageSize = modoTodos ? TAM_BLOQUE_TODOS : tamPagina;
  /** Parámetros del último listado que llegó; si cambian, se muestra el spinner. */
  const [claveMostrada, setClaveMostrada] = useState('');
  const [q, setQ] = useState('');
  /** Vacío = búsqueda amplia en varias columnas. */
  const [searchColumn, setSearchColumn] = useState('');
  const [visibleCols, setVisibleCols] = useState<string[]>([]);
  const [showColPicker, setShowColPicker] = useState(false);
  const [sortBy, setSortBy] = useState('producto');
  const [sortDir, setSortDir] = useState<PadronSortDir>('asc');
  /** Filtros tipo Excel por columna visible. */
  const [filtros, setFiltros] = useState<PadronFiltrosColumna>({});

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editPk, setEditPk] = useState<string | null>(null);
  const [formValues, setFormValues] = useState<Record<string, unknown>>({});
  const [formLoading, setFormLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exportando, setExportando] = useState(false);
  const [sincronizando, setSincronizando] = useState(false);
  const [ultimoSync, setUltimoSync] = useState<CorridaSync | null>(null);
  /** PKs tildados para la edición masiva (se mantienen al paginar). */
  const [seleccionados, setSeleccionados] = useState<string[]>([]);
  const [masivaOpen, setMasivaOpen] = useState(false);
  const [plantillaOpen, setPlantillaOpen] = useState(false);
  const [importarOpen, setImportarOpen] = useState(false);
  /** Valores ya cargados en categoria / sub_categoria, para autocompletar y validar. */
  const [catalogos, setCatalogos] = useState<Record<string, ValorCatalogo[]>>({});
  /** Códigos válidos de compra_exclusiva (droguerias_codigo_compra de Abastecimiento). */
  const [droguerias, setDroguerias] = useState<DrogueriaCompra[] | null>(null);

  const cantFilas = modoTodos ? total : rows.length;
  const filaEn = useCallback(
    (indice: number): Row | undefined =>
      modoTodos
        ? bloques.get(Math.floor(indice / TAM_BLOQUE_TODOS))?.[indice % TAM_BLOQUE_TODOS]
        : rows[indice],
    [modoTodos, bloques, rows]
  );

  const guardarBloques = useCallback((next: Map<number, Row[]>) => {
    bloquesRef.current = next;
    setBloques(next);
  }, []);

  /** Se deduce de las columnas tildadas: tildarlas una por una también cuenta como "todas". */
  const todasLasColumnas = useMemo(() => {
    if (!meta) return false;
    const visibles = new Set(visibleCols);
    return meta.columns.every((c) => c.name === meta.primaryKey || visibles.has(c.name));
  }, [meta, visibleCols]);

  const tableColumns = useMemo(() => {
    if (!meta) return visibleCols;
    const pk = meta.primaryKey;
    if (todasLasColumnas) {
      return meta.columns.map((c) => c.name);
    }
    const cols = visibleCols.length > 0 ? visibleCols : meta.listDefaults;
    return cols.includes(pk) ? cols : [pk, ...cols];
  }, [meta, visibleCols, todasLasColumnas]);

  /** Solo filtran las columnas que están a la vista: una oculta no puede recortar el listado. */
  const filtrosVigentes = useMemo(() => {
    const visibles = new Set(tableColumns);
    const out: PadronFiltrosColumna = {};
    for (const [col, valores] of Object.entries(filtros)) {
      if (visibles.has(col) && valores.length > 0) out[col] = valores;
    }
    return out;
  }, [filtros, tableColumns]);
  const hayFiltros = Object.keys(filtrosVigentes).length > 0;
  const filtrosJson = hayFiltros ? JSON.stringify(filtrosVigentes) : '';

  function aplicarFiltro(col: string, valores: string[] | null) {
    setFiltros((prev) => {
      const next = { ...prev };
      if (valores === null) delete next[col];
      else next[col] = valores;
      return next;
    });
    setPage(1);
  }

  function quitarFiltros() {
    setFiltros({});
    setPage(1);
  }

  /**
   * Las columnas como texto: un arreglo nuevo con las mismas columnas no tiene que volver a
   * pedir el listado (con "todas las columnas" el arreglo se rearma en cada render de `meta`).
   */
  const columnasParam = tableColumns.join(',');

  /** Mismos parámetros para la página, cada bloque de "Todos" y la recarga. */
  const paramsListado = useCallback(
    (pagina: number) => {
      const params = new URLSearchParams({
        page: String(pagina),
        pageSize: String(pageSize),
      });
      if (q.trim()) params.set('q', q.trim());
      if (searchColumn) params.set('searchColumn', searchColumn);
      if (filtrosJson) params.set('filters', filtrosJson);
      if (columnasParam) params.set('columns', columnasParam);
      // Sin `sortBy` el backend usa su columna por defecto (no hace falta leer `meta` acá).
      if (sortBy) params.set('sortBy', sortBy);
      params.set('sortDir', sortDir);
      return params;
    },
    [pageSize, q, searchColumn, filtrosJson, columnasParam, sortBy, sortDir]
  );
  /** Identifica el listado sin la página: si cambia, se vuelve arriba de todo. */
  const claveListado = useMemo(() => paramsListado(1).toString(), [paramsListado]);
  const claveActual = modoTodos ? claveListado : paramsListado(page).toString();

  /** Con "Todos": claves de todo el listado filtrado, pedidas al tildar el encabezado. */
  const [pksDelListado, setPksDelListado] = useState<{ clave: string; pks: string[] } | null>(
    null
  );
  const pksListado = pksDelListado?.clave === claveListado ? pksDelListado.pks : null;

  const pksPagina = useMemo(() => {
    if (modoTodos) return pksListado ?? [];
    return meta ? rows.map((r) => String(r[meta.primaryKey] ?? '')).filter(Boolean) : [];
  }, [modoTodos, pksListado, rows, meta]);
  const seleccionadosSet = useMemo(() => new Set(seleccionados), [seleccionados]);
  const todosLaPaginaTildados =
    pksPagina.length > 0 && pksPagina.every((pk) => seleccionadosSet.has(pk));

  function toggleSeleccion(pk: string) {
    setSeleccionados((prev) =>
      prev.includes(pk) ? prev.filter((x) => x !== pk) : [...prev, pk]
    );
  }

  async function pedirPksListado(): Promise<string[] | null> {
    const params = new URLSearchParams({ soloPks: '1' });
    if (q.trim()) params.set('q', q.trim());
    if (searchColumn) params.set('searchColumn', searchColumn);
    if (filtrosJson) params.set('filters', filtrosJson);
    try {
      const res = await fetch(`/api/admin/padron-productos?${params.toString()}`);
      const json = (await res.json()) as { pks?: string[]; truncado?: boolean; error?: string };
      if (!res.ok) {
        setError(json.error ?? 'Error al seleccionar los productos');
        return null;
      }
      if (json.truncado) {
        notify.error('Se seleccionaron solo los primeros 100.000 productos del listado.');
      }
      return json.pks ?? [];
    } catch {
      setError('Error al seleccionar los productos');
      return null;
    }
  }

  async function toggleSeleccionPagina(checked: boolean) {
    let pks = pksPagina;
    if (checked && modoTodos && !pksListado) {
      const pedidos = await pedirPksListado();
      if (!pedidos) return;
      setPksDelListado({ clave: claveListado, pks: pedidos });
      pks = pedidos;
    }
    setSeleccionados((prev) => {
      if (checked) return Array.from(new Set([...prev, ...pks]));
      const enPagina = new Set(pks);
      return prev.filter((pk) => !enPagina.has(pk));
    });
  }

  const esDesktop = useMediaQuery('(min-width: 768px)', true);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [alturaFila, setAlturaFila] = useState(ALTURA_FILA_INICIAL);
  const ventana = useVentanaVirtual(scrollEl, cantFilas, alturaFila);
  const indicesVisibles = useMemo(
    () => Array.from({ length: ventana.fin - ventana.inicio }, (_, i) => ventana.inicio + i),
    [ventana.inicio, ventana.fin]
  );

  // El alto real de la fila depende de la fuente y del botón "Editar": se mide la primera.
  useLayoutEffect(() => {
    const h = scrollEl?.querySelector('tbody tr[data-fila]')?.getBoundingClientRect().height;
    if (h && Math.abs(h - alturaFila) > 0.5) setAlturaFila(h);
  }, [scrollEl, alturaFila, filaEn, tableColumns]);

  // Otro filtro, orden o columnas: el listado vuelve arriba de todo.
  useEffect(() => {
    scrollEl?.scrollTo({ top: 0 });
  }, [claveListado, scrollEl]);

  const checkHeaderRef = useRef<HTMLInputElement>(null);
  /** Casilleros dibujados, por número de fila (con la tabla virtual no están todos). */
  const checkFilaRefs = useRef(new Map<number, HTMLInputElement>());
  /** Fila a enfocar cuando termine de dibujarse (estaba fuera de la parte visible). */
  const focoPendienteRef = useRef<number | null>(null);

  function enfocarCheck(indice: number) {
    if (indice < 0) {
      checkHeaderRef.current?.focus();
      scrollEl?.scrollTo({ top: 0 });
      return;
    }
    const destino = Math.min(indice, cantFilas - 1);
    const el = checkFilaRefs.current.get(destino);
    if (el) {
      el.focus({ preventScroll: true });
      el.closest('tr')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    focoPendienteRef.current = destino;
    if (scrollEl) {
      scrollEl.scrollTop = Math.max(0, destino * alturaFila - scrollEl.clientHeight / 2);
    }
  }

  useEffect(() => {
    const pendiente = focoPendienteRef.current;
    if (pendiente === null) return;
    const el = checkFilaRefs.current.get(pendiente);
    if (!el) return;
    focoPendienteRef.current = null;
    el.focus({ preventScroll: true });
  });

  /**
   * Flechas para moverse entre casilleros (Espacio tilda, nativo del checkbox).
   * Con Shift, la fila de destino también queda tildada para seleccionar de corrido.
   * `indice` -1 es el casillero del encabezado.
   */
  function onKeyDownCheck(e: KeyboardEvent<HTMLInputElement>, indice: number) {
    const ultimo = cantFilas - 1;
    let destino: number | null = null;
    if (e.key === 'ArrowDown') destino = Math.min(indice + 1, ultimo);
    else if (e.key === 'ArrowUp') destino = Math.max(indice - 1, -1);
    else if (e.key === 'Home') destino = 0;
    else if (e.key === 'End') destino = ultimo;
    if (destino === null || ultimo < 0) return;

    e.preventDefault();
    if (e.shiftKey && destino >= 0 && meta) {
      const pks = [indice, destino]
        .filter((i) => i >= 0)
        .map((i) => String(filaEn(i)?.[meta.primaryKey] ?? ''))
        .filter(Boolean);
      setSeleccionados((prev) => Array.from(new Set([...prev, ...pks])));
    }
    enfocarCheck(destino);
  }

  const columnasSeleccionables = useMemo(() => {
    if (!meta) return [];
    return [...meta.columns].sort((a, b) =>
      a.name.localeCompare(b.name, 'es', { sensitivity: 'base' })
    );
  }, [meta]);

  const searchColumnOptions = useMemo(() => {
    const opts = [{ value: '', label: 'Todas (amplia)' }];
    for (const c of columnasSeleccionables) {
      opts.push({ value: c.name, label: c.name });
    }
    return opts;
  }, [columnasSeleccionables]);

  /**
   * Las columnas salen de la tabla en la base: si se agrega o se quita una, se acomodan las
   * visibles. Quien veía todas pasa a ver también la nueva; al resto le aparece para tildar.
   */
  const aplicarMeta = useCallback(
    (m: PadronMeta) => {
      const anterior = metaRef.current;
      // Cada respuesta trae un objeto nuevo con lo mismo: reemplazarlo cambiaría las
      // columnas derivadas y volvería a disparar la carga, en bucle.
      if (anterior && JSON.stringify(anterior) === JSON.stringify(m)) return;
      metaRef.current = m;
      setMeta(m);

      const existentes = new Set(m.columns.map((c) => c.name));
      const nuevas = anterior
        ? m.columns.map((c) => c.name).filter((n) => !anterior.columns.some((c) => c.name === n))
        : [];
      setVisibleCols((prev) => {
        if (prev.length === 0) return m.listDefaults;
        const veiaTodas =
          anterior !== null &&
          anterior.columns.every((c) => c.name === anterior.primaryKey || prev.includes(c.name));
        const next = [...prev.filter((c) => existentes.has(c)), ...(veiaTodas ? nuevas : [])];
        return next.length === prev.length && next.every((c, i) => c === prev[i]) ? prev : next;
      });
      if (nuevas.length > 0) {
        notify.success(
          nuevas.length === 1
            ? `Nueva columna en el padrón: ${nuevas[0]}`
            : `Nuevas columnas en el padrón: ${nuevas.join(', ')}`
        );
      }
    },
    [notify]
  );

  /**
   * Página actual o, con "Todos", el primer bloque (trae el total y los metadatos; el resto
   * de los bloques los pide `cargarBloque` según lo que esté a la vista).
   */
  const cargar = useCallback(async (opts?: { refrescarEsquema?: boolean }) => {
    const generacion = ++generacionRef.current;
    bloquesEnCursoRef.current = new Set();
    const clave = paramsListado(modoTodos ? 1 : page).toString();
    setLoading(true);
    setError('');
    try {
      const extra = opts?.refrescarEsquema ? '&refrescarEsquema=1' : '';
      const res = await fetch(`/api/admin/padron-productos?${clave}${extra}`);
      if (res.status === 403) {
        router.replace('/dashboard');
        return;
      }
      const json = await res.json();
      if (generacion !== generacionRef.current) return;
      setClaveMostrada(clave);
      if (!res.ok) {
        setError(json.error ?? 'Error al cargar padrón');
        setRows([]);
        guardarBloques(new Map());
        setTotal(0);
        return;
      }

      const data: Row[] = json.data ?? [];
      if (modoTodos) guardarBloques(new Map([[0, data]]));
      else setRows(data);
      setTotal(json.total ?? 0);
      if (json.meta) {
        aplicarMeta(json.meta as PadronMeta);
      }
    } catch {
      if (generacion === generacionRef.current) setError('Error al cargar padrón');
    } finally {
      if (generacion === generacionRef.current) setLoading(false);
    }
  }, [paramsListado, modoTodos, page, router, guardarBloques, aplicarMeta]);

  /** Con "Todos": trae un bloque si no está y descarta los más lejanos si sobran. */
  const cargarBloque = useCallback(
    async (bloque: number) => {
      const enCurso = bloquesEnCursoRef.current;
      if (bloquesRef.current.has(bloque) || enCurso.has(bloque)) return;
      enCurso.add(bloque);
      const generacion = generacionRef.current;
      try {
        const res = await fetch(`/api/admin/padron-productos?${paramsListado(bloque + 1)}`);
        const json = await res.json();
        if (generacion !== generacionRef.current) return;
        if (!res.ok) {
          setError(json.error ?? 'Error al cargar padrón');
          return;
        }
        const next = new Map(bloquesRef.current);
        next.set(bloque, json.data ?? []);
        if (next.size > MAX_BLOQUES_EN_MEMORIA) {
          const lejanos = [...next.keys()].sort(
            (a, b) => Math.abs(b - bloque) - Math.abs(a - bloque)
          );
          for (const b of lejanos.slice(0, next.size - MAX_BLOQUES_EN_MEMORIA)) next.delete(b);
        }
        guardarBloques(next);
        setTotal(json.total ?? 0);
      } catch {
        if (generacion === generacionRef.current) setError('Error al cargar padrón');
      } finally {
        enCurso.delete(bloque);
      }
    },
    [paramsListado, guardarBloques]
  );

  // Pide los bloques de la parte visible. La espera evita pedir todo lo que se cruza
  // al arrastrar la barra de scroll.
  useEffect(() => {
    if (!modoTodos || loading || ventana.fin <= ventana.inicio) return;
    const timer = setTimeout(() => {
      const desde = Math.floor(ventana.inicio / TAM_BLOQUE_TODOS);
      const hasta = Math.floor((ventana.fin - 1) / TAM_BLOQUE_TODOS);
      for (let b = desde; b <= hasta; b++) void cargarBloque(b);
    }, 120);
    return () => clearTimeout(timer);
  }, [modoTodos, loading, ventana.inicio, ventana.fin, bloques, cargarBloque]);

  /** En el celular (cards, sin virtualizar): los bloques seguidos ya cargados y "Cargar más". */
  const listadoMovil = useMemo(() => {
    if (!modoTodos) return { filas: rows, siguienteBloque: null as number | null };
    const claves = [...bloques.keys()].sort((a, b) => a - b);
    const filas: Row[] = [];
    let siguiente = claves[0] ?? 0;
    for (const b of claves) {
      if (b !== siguiente) break;
      filas.push(...(bloques.get(b) ?? []));
      siguiente++;
    }
    return {
      filas,
      siguienteBloque: siguiente * TAM_BLOQUE_TODOS < total ? siguiente : null,
    };
  }, [modoTodos, rows, bloques, total]);

  const recargarCatalogos = useCallback(() => {
    fetch('/api/admin/padron-productos/valores', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { catalogos?: Record<string, ValorCatalogo[]>; droguerias?: DrogueriaCompra[] }) => {
        if (j.catalogos) setCatalogos(j.catalogos);
        if (j.droguerias) setDroguerias(j.droguerias);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    recargarCatalogos();
  }, [recargarCatalogos]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function abrirEditar(pk: string) {
    if (!meta) return;
    setEditPk(pk);
    setDrawerOpen(true);
    setFormLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/admin/padron-productos/${encodeURIComponent(pk)}`);
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? 'Error al cargar registro');
        setDrawerOpen(false);
        return;
      }
      setFormValues(json.data ?? {});
    } catch {
      setError('Error al cargar registro');
      setDrawerOpen(false);
    } finally {
      setFormLoading(false);
    }
  }

  function cerrarDrawer() {
    setDrawerOpen(false);
    setFormValues({});
    setEditPk(null);
  }

  /** Valores de clasificación que no existen todavía en el padrón. */
  function valoresNuevos(valores: Record<string, unknown>): Array<{ columna: string; valor: string }> {
    const nuevos: Array<{ columna: string; valor: string }> = [];
    for (const columna of COLUMNAS_PADRON_CON_CATALOGO) {
      const valor = String(valores[columna] ?? '').trim();
      if (!valor) continue;
      const res = evaluarValor(valor, catalogos[columna] ?? []);
      if (res?.tipo === 'nuevo') nuevos.push({ columna, valor });
    }
    return nuevos;
  }

  /** Pide confirmación si algún valor de clasificación no existe todavía. */
  async function confirmarValoresNuevos(valores: Record<string, unknown>): Promise<boolean> {
    const nuevos = valoresNuevos(valores);
    if (nuevos.length > 0) {
      const detalle = nuevos
        .map(({ columna, valor }) => {
          const similares = (
            evaluarValor(valor, catalogos[columna] ?? []) as
              | { tipo: 'nuevo'; similares: ValorCatalogo[] }
              | null
          )?.similares ?? [];
          const parecidos = similares.length
            ? `\n   Parecidos que ya existen: ${similares.map((x) => x.valor).join(', ')}`
            : '';
          return `• ${columna}: «${valor}»${parecidos}`;
        })
        .join('\n');

      const ok = await notify.confirm({
        title: nuevos.length === 1 ? 'Crear un valor nuevo' : 'Crear valores nuevos',
        message:
          `Estos valores no existen todavía en el padrón:\n\n${detalle}\n\n` +
          '¿Los creás igual? Si fue un error de tipeo, cancelá y elegí uno de los existentes.',
        confirmLabel: 'Crear igual',
        cancelLabel: 'Volver a revisar',
        variant: 'warning',
      });
      if (!ok) return false;
    }
    return true;
  }

  async function guardar() {
    if (!meta) return;
    if (!(await confirmarValoresNuevos(formValues))) return;

    setSaving(true);
    setError('');
    try {
      if (editPk) {
        const res = await fetch(
          `/api/admin/padron-productos/${encodeURIComponent(editPk)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(formValues),
          }
        );
        const json = await res.json();
        if (!res.ok) {
          setError(json.error ?? 'Error al guardar');
          return;
        }
      }
      cerrarDrawer();
      await cargar();
      // Un valor recién creado tiene que aparecer como existente la próxima vez.
      recargarCatalogos();
    } catch {
      setError('Error al guardar');
    } finally {
      setSaving(false);
    }
  }

  function toggleVisibleCol(name: string) {
    setVisibleCols((prev) => {
      if (prev.includes(name)) return prev.filter((c) => c !== name);
      return [...prev, name];
    });
    setPage(1);
  }

  function toggleTodasLasColumnas(checked: boolean) {
    if (!meta) return;
    setVisibleCols(
      checked ? meta.columns.map((c) => c.name) : meta.listDefaults
    );
    setPage(1);
  }

  function isSortedColumn(col: string) {
    return sortBy.toLowerCase() === col.toLowerCase();
  }

  function onSortColumn(col: string) {
    if (isSortedColumn(col)) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('asc');
    }
    setPage(1);
  }

  function sortIcon(col: string) {
    if (!isSortedColumn(col)) {
      return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-40" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="ml-1 inline h-3 w-3 text-blue-600" />
    ) : (
      <ArrowDown className="ml-1 inline h-3 w-3 text-blue-600" />
    );
  }

  useEffect(() => {
    if (!sincronizando) return;
    const avisar = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', avisar);
    return () => window.removeEventListener('beforeunload', avisar);
  }, [sincronizando]);

  const refrescarEstadoSync = useCallback(async (): Promise<CorridaSync | null> => {
    try {
      const res = await fetch('/api/admin/padron-productos/sync', { cache: 'no-store' });
      const json = (await res.json()) as { enCurso?: CorridaSync | null; ultima?: CorridaSync | null };
      setUltimoSync(json.ultima ?? null);
      return json.enCurso ?? null;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    void refrescarEstadoSync();
  }, [refrescarEstadoSync]);

  async function sincronizarPadron() {
    setError('');
    const enCurso = await refrescarEstadoSync();
    const ok = await notify.confirm(
      enCurso
        ? {
            title: 'Ya hay un sync en curso',
            message: `Ya hay un sync en curso (#${enCurso.runId}${
              enCurso.requestedBy ? `, de ${enCurso.requestedBy}` : ''
            }). Conviene esperar a que termine. Si empezás otra, la anterior queda marcada como reemplazada pero puede seguir trabajando.`,
            confirmLabel: 'Empezar otra igual',
            cancelLabel: 'Volver',
            variant: 'warning',
          }
        : {
            title: 'Sincronizar padrón ahora',
            message:
              'Actualiza padron_final desde plexdr (productos) y proveedores Onze. Puede tardar varios minutos. No cierres esta pestaña. Un fallo no afecta pedidos.',
            confirmLabel: 'Sincronizar',
            cancelLabel: 'Volver',
            variant: 'warning',
          }
    );
    if (!ok) return;
    await ejecutarSync(Boolean(enCurso));
  }

  async function ejecutarSync(force: boolean) {
    setSincronizando(true);
    try {
      const res = await fetch('/api/admin/padron-productos/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: string;
        error?: string;
        message?: string;
        runId?: number;
        plexdr?: { productosLeidos?: number; actualizados?: number; insertados?: number } | null;
        proveedoresOnze?: { medicamentosLeidos?: number; actualizados?: number } | null;
        failures?: Array<{ phase?: string; error?: string }>;
        partial?: boolean;
      };

      if (res.status === 409 || json.code === 'ALREADY_RUNNING') {
        const forzar = await notify.confirm({
          title: 'Sync ya en curso',
          message: json.message ?? 'Ya hay un sync de padrón corriendo.',
          confirmLabel: 'Empezar otra igual',
          cancelLabel: 'Volver',
          variant: 'warning',
        });
        if (forzar) await ejecutarSync(true);
        return;
      }

      if (!res.ok || json.ok === false) {
        const nombreFase = (f?: string) => (f === 'plexdr' ? 'Productos (plexdr)' : f === 'proveedores' ? 'Proveedores (Onze)' : f);
        const detalle =
          json.failures?.map((f) => `${nombreFase(f.phase)}: ${f.error}`).filter(Boolean).join(' · ') ||
          json.error ||
          json.message ||
          'No se pudo sincronizar el padrón';
        const msg = json.partial ? `${detalle}. La otra fase sí terminó.` : detalle;
        notify.error(msg, 'Falló el sync del padrón');
        setError(msg);
        return;
      }

      const n = (x?: number) => (x ?? 0).toLocaleString('es-AR');
      const partes = [
        json.plexdr
          ? `Productos leídos ${n(json.plexdr.productosLeidos)} · actualizados ${n(json.plexdr.actualizados)}` +
            `${json.plexdr.insertados ? ` · nuevos ${n(json.plexdr.insertados)}` : ''} · fuente MySQL plexdr`
          : null,
        json.proveedoresOnze
          ? `Proveedores: leídos ${n(json.proveedoresOnze.medicamentosLeidos)} · actualizados ${n(json.proveedoresOnze.actualizados)}`
          : null,
      ].filter(Boolean);
      notify.success(partes.join('. '), `Padrón sincronizado — Corrida #${json.runId ?? ''}`);
      await cargar({ refrescarEsquema: true });
    } catch {
      notify.error('Error de red al sincronizar el padrón');
      setError('Error de red al sincronizar el padrón');
    } finally {
      setSincronizando(false);
      void refrescarEstadoSync();
    }
  }

  /** Búsqueda, filtros, columnas y orden de la tabla para exportar. */
  function paramsExportacion(): URLSearchParams {
    const params = new URLSearchParams({ sortBy, sortDir });
    if (q.trim()) params.set('q', q.trim());
    if (searchColumn) params.set('searchColumn', searchColumn);
    if (filtrosJson) params.set('filters', filtrosJson);
    if (tableColumns.length > 0) {
      params.set('columns', tableColumns.join(','));
    }
    return params;
  }

  async function exportarExcel() {
    setExportando(true);
    setError('');
    try {
      const params = paramsExportacion();
      const res = await fetch(`/api/admin/padron-productos/export?${params.toString()}`);
      if (res.status === 403) {
        router.replace('/dashboard');
        return;
      }
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error ?? 'Error al exportar Excel');
        return;
      }
      const truncated = res.headers.get('X-Padron-Export-Truncated') === '1';
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const match = disposition.match(/filename="(.+)"/);
      const filename = match?.[1] ?? 'padron-productos.xlsx';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (truncated) {
        setError(
          'Se exportaron 1.048.575 filas, el máximo que admite una hoja de Excel. Acotá la búsqueda si necesitás el resto.'
        );
      }
    } catch {
      setError('Error al exportar Excel');
    } finally {
      setExportando(false);
    }
  }

  return (
    <div className={DATATABLE_PAGE_ROOT}>
      {sincronizando && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Sincronizando padrón"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 px-4"
        >
          <div className="w-full max-w-sm rounded-xl bg-white p-6 text-center shadow-xl dark:bg-gray-900">
            <DatabaseZap className="mx-auto h-8 w-8 animate-pulse text-blue-600" />
            <p className="mt-3 font-semibold text-gray-900 dark:text-gray-100">Sincronizando padrón…</p>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              No cierres esta pestaña: si se cierra, el sync se cancela y el padrón queda como estaba. Puede tardar
              varios minutos.
            </p>
          </div>
        </div>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <Link
            href="/dashboard"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
            aria-label="Volver"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
              <Table2 className="h-5 w-5 text-blue-600" />
              Padrón productos
            </h1>
            {ultimoSync && <IndicadorUltimoSync corrida={ultimoSync} />}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void sincronizarPadron()}
            disabled={loading || sincronizando || exportando}
            loading={sincronizando}
            title="Sincronizar padrón: actualiza padron_final desde plexdr y proveedores Onze"
            aria-label="Sincronizar padrón"
          >
            <DatabaseZap className="h-4 w-4" />
          </Button>
          <PadronMenuExcel
            disabled={!meta || loading || exportando || sincronizando}
            exportando={exportando}
            onExportar={() => void exportarExcel()}
            onPlantilla={() => setPlantillaOpen(true)}
            onImportar={() => setImportarOpen(true)}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => setMasivaOpen(true)}
            disabled={!meta || loading || sincronizando}
            title="Modificar una o varias columnas en muchos productos"
          >
            <Wand2 className="h-4 w-4 mr-1" />
            Edición masiva
            {seleccionados.length > 0 ? ` (${seleccionados.length})` : ''}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void cargar({ refrescarEsquema: true })}
            title="Actualizar: recarga los datos y las columnas de la tabla (por si se agregó alguna)"
            aria-label="Actualizar"
            disabled={loading || sincronizando}
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <Card className={DATATABLE_CARD_CLASS}>
        <CardHeader className="shrink-0">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowColPicker((v) => !v)}
              >
                <Columns3 className="h-4 w-4 mr-1" />
                Columnas ({tableColumns.length || meta?.listDefaults.length || 0})
              </Button>
              {hayFiltros && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-gray-500">Filtros:</span>
                  {Object.entries(filtrosVigentes).map(([col, valores]) => (
                    <span
                      key={col}
                      className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 py-0.5 pl-2 pr-1 text-blue-900"
                      title={valores.map((v) => (v === '' ? '(Vacías)' : v)).join(', ')}
                    >
                      <span className="font-medium">{col}</span>
                      <span className="max-w-[220px] truncate text-blue-800">
                        {valores.length === 1
                          ? valores[0] === ''
                            ? '(Vacías)'
                            : valores[0]
                          : `${valores.length} valores`}
                      </span>
                      <button
                        type="button"
                        onClick={() => aplicarFiltro(col, null)}
                        className="rounded-full p-0.5 hover:bg-blue-100"
                        aria-label={`Quitar filtro de ${col}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={quitarFiltros}
                    className="ml-1 text-gray-600 underline-offset-2 hover:underline"
                  >
                    Quitar todos
                  </button>
                </div>
              )}
            </div>

            {showColPicker && meta && (
              <div className="max-h-48 overflow-y-auto rounded-lg border border-gray-200 bg-gray-50 p-3">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-gray-600">
                    Elegí qué columnas mostrar. El Excel exporta las mismas columnas
                    visibles en la tabla.
                  </p>
                  <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-900">
                    <input
                      type="checkbox"
                      checked={todasLasColumnas}
                      onChange={(e) => toggleTodasLasColumnas(e.target.checked)}
                    />
                    Mostrar todas las columnas
                  </label>
                </div>
                <div className="flex flex-wrap gap-2">
                  {columnasSeleccionables.map((c) => (
                    <label
                      key={c.name}
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-gray-200 bg-white px-2 py-0.5 text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={
                          c.name === meta.primaryKey ||
                          visibleCols.includes(c.name) ||
                          (visibleCols.length === 0 &&
                            meta.listDefaults.includes(c.name))
                        }
                        disabled={c.name === meta.primaryKey}
                        onChange={() => toggleVisibleCol(c.name)}
                      />
                      {c.name}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className={DATATABLE_CARD_BODY_CLASS}>
          <div className={DATATABLE_SECTION_CLASS}>
          <DatatableToolbar
            busquedaTexto={q}
            onBusquedaChange={(v) => {
              setQ(v.trim());
              setPage(1);
            }}
            searchColumn={searchColumn}
            onSearchColumnChange={(v) => {
              setSearchColumn(v);
              setPage(1);
            }}
            searchColumnOptions={searchColumnOptions}
            tamPagina={tamPagina}
            onTamPaginaChange={(next) => {
              setTamPagina(next);
              setPage(1);
            }}
            paginaActual={page}
            onPaginaChange={setPage}
            totalFilas={total}
            searchPlaceholder={
              searchColumn
                ? `Buscar en ${searchColumn}… (Enter)`
                : 'Código, producto, categoría…'
            }
          />
          {/* Al recargar el mismo listado (Actualizar, después de editar) la tabla queda a la vista. */}
          {loading && claveMostrada !== claveActual ? (
            <div className="flex flex-1 items-center justify-center py-8">
              <PageSpinner />
            </div>
          ) : cantFilas === 0 ? (
            <p className="px-5 py-6 text-sm text-gray-500">Sin registros.</p>
          ) : (
            <>
            {/* Solo una de las dos vistas: la oculta con `hidden` igual crearía todos sus nodos. */}
            {!esDesktop ? (
            <div className="datatable-rows-scroll row-start-2 min-h-0 overflow-auto overscroll-contain print:hidden">
              <PadronListMobile
                rows={listadoMovil.filas}
                columns={tableColumns}
                primaryKey={meta?.primaryKey ?? ''}
                seleccionados={seleccionadosSet}
                onToggleSeleccion={toggleSeleccion}
                onEditar={(pk) => void abrirEditar(pk)}
                formatCell={formatCell}
              />
              {listadoMovil.siguienteBloque !== null && (
                <div className="flex justify-center p-3">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void cargarBloque(listadoMovil.siguienteBloque ?? 0)}
                  >
                    Cargar más ({listadoMovil.filas.length} de {total})
                  </Button>
                </div>
              )}
            </div>
            ) : (
            <DatatableScrollArea ref={setScrollEl} fill className="row-start-2 min-h-0">
              <table className="w-full min-w-max text-sm">
                <thead className={DATATABLE_STICKY_THEAD}>
                  <tr>
                    <th className="w-8 px-3 py-2">
                      <input
                        ref={checkHeaderRef}
                        type="checkbox"
                        aria-label={
                          modoTodos
                            ? `Seleccionar los ${total} productos del listado`
                            : 'Seleccionar todos los de esta página'
                        }
                        title={`${
                          modoTodos
                            ? `Seleccionar los ${total} productos del listado`
                            : 'Seleccionar todos los de esta página'
                        } (flechas para moverse, Espacio para tildar)`}
                        checked={todosLaPaginaTildados}
                        onChange={(e) => toggleSeleccionPagina(e.target.checked)}
                        onKeyDown={(e) => onKeyDownCheck(e, -1)}
                      />
                    </th>
                    {tableColumns.map((col) => (
                      <th
                        key={col}
                        className="whitespace-nowrap px-3 py-2 text-left text-xs font-medium text-gray-600"
                      >
                        <span className="inline-flex items-center">
                          <button
                            type="button"
                            onClick={() => onSortColumn(col)}
                            className={`inline-flex items-center hover:text-blue-700 ${
                              isSortedColumn(col) ? 'text-blue-700' : ''
                            }`}
                            title="Ordenar por esta columna"
                          >
                            {col}
                            {sortIcon(col)}
                          </button>
                          <PadronFiltroColumna
                            columna={col}
                            filtroActual={filtrosVigentes[col]}
                            contexto={{ q, searchColumn, filtros: filtrosVigentes }}
                            onAplicar={(valores) => aplicarFiltro(col, valores)}
                          />
                        </span>
                      </th>
                    ))}
                    <th className="sticky right-0 bg-gray-50 px-3 py-2 text-right text-xs font-medium text-gray-600">
                      Acciones
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {/* Tabla virtual: solo se dibujan las filas cerca de la parte visible. */}
                  {ventana.rellenoArriba > 0 && (
                    <tr aria-hidden style={{ height: ventana.rellenoArriba }} />
                  )}
                  {indicesVisibles.map((indice) => {
                    const row = filaEn(indice);
                    if (!row) {
                      return (
                        <tr key={indice} style={{ height: alturaFila }}>
                          <td
                            colSpan={tableColumns.length + 2}
                            className="px-3 text-xs text-gray-400"
                          >
                            Cargando…
                          </td>
                        </tr>
                      );
                    }
                    const pk = meta ? String(row[meta.primaryKey] ?? '') : '';
                    const tildado = seleccionadosSet.has(pk);
                    return (
                      <tr
                        key={indice}
                        data-fila
                        className={`scroll-mt-10 focus-within:shadow-[inset_3px_0_0_0_#2563eb] ${
                          tildado ? 'bg-blue-50/60' : 'hover:bg-gray-50'
                        }`}
                      >
                        <td className="px-3 py-2">
                          <input
                            ref={(el) => {
                              if (!el) return;
                              const refs = checkFilaRefs.current;
                              refs.set(indice, el);
                              return () => {
                                if (refs.get(indice) === el) refs.delete(indice);
                              };
                            }}
                            type="checkbox"
                            aria-label={`Seleccionar ${pk}`}
                            checked={tildado}
                            onChange={() => toggleSeleccion(pk)}
                            onKeyDown={(e) => onKeyDownCheck(e, indice)}
                          />
                        </td>
                        {tableColumns.map((col) => (
                          <td
                            key={col}
                            className="max-w-[200px] truncate px-3 py-2 text-gray-800"
                            title={formatCell(row[col], 200)}
                          >
                            {formatCell(row[col])}
                          </td>
                        ))}
                        <td className="sticky right-0 bg-white px-3 py-2 text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void abrirEditar(pk)}
                          >
                            Editar
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                  {ventana.rellenoAbajo > 0 && (
                    <tr aria-hidden style={{ height: ventana.rellenoAbajo }} />
                  )}
                </tbody>
              </table>
            </DatatableScrollArea>
            )}
            <DatatableFooter
              paginaActual={page}
              onPaginaChange={setPage}
              totalFilas={total}
              tamPagina={tamPagina}
              detalle={`${total} registro${total === 1 ? '' : 's'}`}
            />
            </>
          )}
          </div>
        </CardContent>
      </Card>

      {masivaOpen && meta && (
        <PadronEdicionMasiva
          meta={meta}
          seleccionados={seleccionados}
          filtro={{ q, searchColumn, filtros: filtrosVigentes }}
          totalBusqueda={total}
          catalogos={catalogos}
          droguerias={droguerias}
          confirmarValoresNuevos={confirmarValoresNuevos}
          onCerrar={() => setMasivaOpen(false)}
          confirmar={(mensaje) =>
            notify.confirm({
              title: 'Confirmar edición masiva',
              message: mensaje,
              confirmLabel: 'Aplicar',
              cancelLabel: 'Cancelar',
              variant: 'warning',
            })
          }
          onAplicado={(r) => {
            setMasivaOpen(false);
            setSeleccionados([]);
            notify.success(
              `${r.actualizados} producto${r.actualizados === 1 ? '' : 's'} actualizado${
                r.actualizados === 1 ? '' : 's'
              } (${r.columnas.join(', ')})`
            );
            void cargar();
            recargarCatalogos();
          }}
        />
      )}

      {plantillaOpen && meta && (
        <PadronPlantillaExportar
          meta={meta}
          columnasTabla={tableColumns}
          totalTabla={total}
          paramsTabla={paramsExportacion()}
          onCerrar={() => setPlantillaOpen(false)}
        />
      )}

      {importarOpen && meta && (
        <PadronImportarModificaciones
          catalogos={catalogos}
          droguerias={droguerias}
          confirmar={({ title, message, confirmLabel }) =>
            notify.confirm({
              title,
              message,
              confirmLabel,
              cancelLabel: 'Cancelar',
              variant: 'warning',
            })
          }
          onCerrar={() => setImportarOpen(false)}
          onAplicado={(r) => {
            setImportarOpen(false);
            notify.success(
              `${r.actualizados} producto${r.actualizados === 1 ? '' : 's'} actualizado${
                r.actualizados === 1 ? '' : 's'
              } (${Object.keys(r.cambiosPorColumna).join(', ')})`,
              'Modificaciones importadas'
            );
            void cargar();
            recargarCatalogos();
          }}
        />
      )}

      {drawerOpen && meta && (
        <div className="fixed inset-0 z-50 flex">
          <button
            type="button"
            className="flex-1 bg-black/40"
            aria-label="Cerrar"
            onClick={cerrarDrawer}
          />
          <div className="flex h-full w-full max-w-3xl flex-col border-l border-gray-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
              <h2 className="text-lg font-semibold text-gray-900">Editar producto</h2>
              <button
                type="button"
                onClick={cerrarDrawer}
                className="rounded-md p-1 text-gray-500 hover:bg-gray-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {formLoading ? (
                <PageSpinner />
              ) : (
                <PadronProductoEditor
                  columns={meta.columns}
                  primaryKey={meta.primaryKey}
                  values={formValues}
                  onChange={setFormValues}
                  readOnlyPk
                  catalogos={catalogos}
                  droguerias={droguerias}
                />
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 px-4 py-3">
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={cerrarDrawer}>
                  Cancelar
                </Button>
                <Button size="sm" loading={saving} onClick={() => void guardar()}>
                  Guardar
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
