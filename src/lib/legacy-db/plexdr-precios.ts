/**
 * PVP de referencia por producto: `plexdr.productoscostos.PrecioAlfabeta` de la fila más
 * reciente (mayor `Fecha`) de cada `IDProducto`.
 *
 * `productoscostos` guarda el historial de listas (una fila por producto y mes, `TipoLista = 'P'`),
 * así que "el precio vigente" es el de la última fecha cargada. Solo servidor.
 */

import { getQuantioPool, isQuantioDatabaseConfigured } from '@/lib/legacy-db/quantio-mysql';
import { conTimeout } from '@/lib/legacy-db/ventas-legacy-types';

/** Los precios cambian por lista mensual: un cache corto evita repetir la consulta al paginar. */
const CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 15_000;
/** Ids por consulta (la lista va en el IN). */
const CHUNK_IDS = 500;

type CacheEntry = { precio: number | null; expiresAt: number };

declare const globalThis: { __plexdrPreciosCache?: Map<string, CacheEntry> };

function cache(): Map<string, CacheEntry> {
  if (!globalThis.__plexdrPreciosCache) globalThis.__plexdrPreciosCache = new Map();
  return globalThis.__plexdrPreciosCache;
}

function timeoutMs(): number {
  const n = parseInt(process.env.PLEXDR_PRECIOS_QUERY_TIMEOUT_MS ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

/** Última fila por producto; `MAX(PrecioAlfabeta)` desempata si hubiera varias listas esa fecha. */
const SQL_PRECIOS = `
  SELECT pc.IDProducto AS id, MAX(pc.PrecioAlfabeta) AS precio
  FROM productoscostos pc
  INNER JOIN (
    SELECT IDProducto, MAX(Fecha) AS ultima
    FROM productoscostos
    WHERE IDProducto IN (?)
    GROUP BY IDProducto
  ) u ON u.IDProducto = pc.IDProducto AND u.ultima = pc.Fecha
  WHERE pc.IDProducto IN (?)
  GROUP BY pc.IDProducto
`;

export type PreciosAlfabetaResult = {
  /** producto_id (string) → PVP vigente. Solo entradas con precio > 0. */
  precios: Map<string, number>;
  /** false si plexdr no está configurado o no respondió (el llamador puede usar su fallback). */
  ok: boolean;
  error?: string;
};

/**
 * PVP vigente (PrecioAlfabeta) de los productos pedidos.
 * Nunca lanza: ante un fallo devuelve `ok: false` y lo ya cacheado.
 */
export async function getPreciosAlfabetaPlexdr(
  ids: Array<number | string | null | undefined>
): Promise<PreciosAlfabetaResult> {
  const precios = new Map<string, number>();

  const unicos = Array.from(
    new Set(
      ids
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n) && n > 0)
        .map((n) => Math.trunc(n))
    )
  );
  if (unicos.length === 0) return { precios, ok: true };

  const ahora = Date.now();
  const pendientes: number[] = [];
  for (const id of unicos) {
    const hit = cache().get(String(id));
    if (hit && hit.expiresAt > ahora) {
      if (hit.precio != null) precios.set(String(id), hit.precio);
      continue;
    }
    pendientes.push(id);
  }
  if (pendientes.length === 0) return { precios, ok: true };

  if (!isQuantioDatabaseConfigured()) {
    return { precios, ok: false, error: 'plexdr (QUANTIO_DB_*) no configurado' };
  }

  try {
    const pool = getQuantioPool();
    for (let i = 0; i < pendientes.length; i += CHUNK_IDS) {
      const lote = pendientes.slice(i, i + CHUNK_IDS);
      const consulta = pool.query(SQL_PRECIOS, [lote, lote]) as Promise<
        [Array<{ id: number; precio: number | string | null }>, unknown]
      >;
      const [rows] = await conTimeout(consulta, timeoutMs(), 'plexdr precios');

      const conDato = new Set<string>();
      for (const r of rows) {
        const id = String(Number(r.id));
        const precio = Number(r.precio ?? 0);
        conDato.add(id);
        if (Number.isFinite(precio) && precio > 0) {
          precios.set(id, precio);
          cache().set(id, { precio, expiresAt: Date.now() + CACHE_TTL_MS });
        } else {
          cache().set(id, { precio: null, expiresAt: Date.now() + CACHE_TTL_MS });
        }
      }
      // Productos sin fila en productoscostos: se recuerdan para no volver a pedirlos.
      for (const id of lote) {
        if (!conDato.has(String(id))) {
          cache().set(String(id), { precio: null, expiresAt: Date.now() + CACHE_TTL_MS });
        }
      }
    }
    return { precios, ok: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.warn('[plexdr precios] PrecioAlfabeta no disponible:', error);
    return { precios, ok: false, error };
  }
}

const SQL_ULTIMA_LISTA = `
  SELECT pc.IDProducto AS id, DATE_FORMAT(pc.Fecha, '%Y-%m-%d') AS fecha, MAX(pc.PrecioAlfabeta) AS precio
  FROM productoscostos pc
  INNER JOIN (
    SELECT IDProducto, MAX(Fecha) AS ultima
    FROM productoscostos
    WHERE IDProducto IN (?)
    GROUP BY IDProducto
  ) u ON u.IDProducto = pc.IDProducto AND u.ultima = pc.Fecha
  WHERE pc.IDProducto IN (?)
  GROUP BY pc.IDProducto, pc.Fecha
`;

export type UltimaListaPlexdr = { precio: number | null; fecha: string };

/**
 * Última lista de cada producto: precio y fecha (YYYY-MM-DD). Sirve para saber si un precio
 * está vigente: un mismo código de barras puede tener códigos viejos cuya última lista es de
 * hace años (p. ej. 2013, a $46). Productos sin lista no aparecen. Nunca lanza.
 */
export async function getUltimaListaPlexdr(
  ids: Array<number | string | null | undefined>
): Promise<{ listas: Map<string, UltimaListaPlexdr>; ok: boolean }> {
  const listas = new Map<string, UltimaListaPlexdr>();
  const unicos = Array.from(
    new Set(
      ids
        .map((x) => Math.trunc(Number(x)))
        .filter((n) => Number.isFinite(n) && n > 0)
    )
  );
  if (unicos.length === 0) return { listas, ok: true };
  if (!isQuantioDatabaseConfigured()) return { listas, ok: false };
  try {
    const pool = getQuantioPool();
    for (let i = 0; i < unicos.length; i += CHUNK_IDS) {
      const lote = unicos.slice(i, i + CHUNK_IDS);
      const consulta = pool.query(SQL_ULTIMA_LISTA, [lote, lote]) as Promise<
        [Array<{ id: number; fecha: string; precio: number | string | null }>, unknown]
      >;
      const [rows] = await conTimeout(consulta, timeoutMs(), 'plexdr última lista');
      for (const r of rows) {
        const precio = Number(r.precio ?? 0);
        listas.set(String(Number(r.id)), {
          precio: Number.isFinite(precio) && precio > 0 ? precio : null,
          fecha: String(r.fecha),
        });
      }
    }
    return { listas, ok: true };
  } catch (e) {
    console.warn('[plexdr precios] última lista no disponible:', e instanceof Error ? e.message : e);
    return { listas, ok: false };
  }
}

/**
 * Entre varios códigos de producto (p. ej. todos los que comparten un código de barras), el
 * vigente: el de lista de precios más reciente; a igual fecha, el código más alto (el más nuevo).
 * Los que no tienen lista quedan últimos. Devuelve null si no se pudo consultar plexdr o la
 * lista está vacía: el llamador conserva su criterio.
 */
export async function elegirProductoVigentePlexdr(
  ids: Array<number | string>
): Promise<string | null> {
  const unicos = Array.from(new Set(ids.map((x) => String(x).trim()).filter(Boolean)));
  if (unicos.length === 0) return null;
  if (unicos.length === 1) return unicos[0];
  const { listas, ok } = await getUltimaListaPlexdr(unicos);
  if (!ok) return null;
  const orden = [...unicos].sort((a, b) => {
    const fa = listas.get(String(Number(a)))?.fecha ?? '';
    const fb = listas.get(String(Number(b)))?.fecha ?? '';
    if (fa !== fb) return fa < fb ? 1 : -1;
    return Number(b) - Number(a);
  });
  return orden[0];
}

/** Precios de la ventana [desde, hasta] más el último anterior a `desde` (vigente al empezar). */
const SQL_HISTORIAL_VENTANA = `
  SELECT IDProducto AS id, DATE_FORMAT(Fecha, '%Y-%m-%d') AS fecha, MAX(PrecioAlfabeta) AS precio
  FROM productoscostos
  WHERE IDProducto IN (?) AND Fecha BETWEEN ? AND ?
  GROUP BY IDProducto, Fecha
`;

const SQL_VIGENTE_ANTES_DE = `
  SELECT pc.IDProducto AS id, DATE_FORMAT(pc.Fecha, '%Y-%m-%d') AS fecha, MAX(pc.PrecioAlfabeta) AS precio
  FROM productoscostos pc
  INNER JOIN (
    SELECT IDProducto, MAX(Fecha) AS ultima
    FROM productoscostos
    WHERE IDProducto IN (?) AND Fecha < ?
    GROUP BY IDProducto
  ) u ON u.IDProducto = pc.IDProducto AND u.ultima = pc.Fecha
  WHERE pc.IDProducto IN (?)
  GROUP BY pc.IDProducto, pc.Fecha
`;

export type PreciosAlfabetaPorFechaResult = {
  /**
   * PVP vigente de un producto en una fecha (YYYY-MM-DD): el de la última lista con fecha igual
   * o anterior. Si el producto no tenía lista todavía, el de la primera que tuvo después.
   */
  precioEn: (id: number | string, fechaYmd: string) => number | null;
  ok: boolean;
  error?: string;
};

/**
 * PVP histórico (PrecioAlfabeta) en fechas pasadas: `productoscostos` guarda una lista por producto
 * y fecha, así que el precio de un día es el de la última lista cargada hasta ese día.
 * Sirve para valorizar una diferencia con el precio del día del control y no con el de hoy (así
 * el monto no sube solo con cada aumento). Nunca lanza.
 */
export async function getPreciosAlfabetaPlexdrPorFecha(
  pedidos: Array<{ id: number | string | null | undefined; fecha: string }>
): Promise<PreciosAlfabetaPorFechaResult> {
  /** id → lista de [fecha, precio] ordenada por fecha. */
  const historial = new Map<string, Array<[string, number]>>();
  const precioEn = (id: number | string, fechaYmd: string): number | null => {
    const filas = historial.get(String(Math.trunc(Number(id))));
    if (!filas || filas.length === 0) return null;
    let elegido: number | null = null;
    for (const [f, p] of filas) {
      if (f <= fechaYmd) elegido = p;
      else break;
    }
    return elegido ?? filas[0]![1];
  };

  const validos = pedidos
    .map((p) => ({ id: Math.trunc(Number(p.id)), fecha: String(p.fecha ?? '').slice(0, 10) }))
    .filter((p) => Number.isFinite(p.id) && p.id > 0 && /^\d{4}-\d{2}-\d{2}$/.test(p.fecha));
  if (validos.length === 0) return { precioEn, ok: true };
  if (!isQuantioDatabaseConfigured()) {
    return { precioEn, ok: false, error: 'plexdr (QUANTIO_DB_*) no configurado' };
  }

  const ids = [...new Set(validos.map((p) => p.id))];
  const fechas = validos.map((p) => p.fecha).sort();
  const desde = fechas[0]!;
  // Hasta hoy: un producto sin lista hasta la fecha del control usa la primera que tuvo después.
  const hasta = new Date().toISOString().slice(0, 10);

  try {
    const pool = getQuantioPool();
    for (let i = 0; i < ids.length; i += CHUNK_IDS) {
      const lote = ids.slice(i, i + CHUNK_IDS);
      type Fila = { id: number; fecha: string; precio: number | string | null };
      const [[ventana], [base]] = (await conTimeout(
        Promise.all([
          pool.query(SQL_HISTORIAL_VENTANA, [lote, desde, hasta]) as Promise<[Fila[], unknown]>,
          pool.query(SQL_VIGENTE_ANTES_DE, [lote, desde, lote]) as Promise<[Fila[], unknown]>,
        ]),
        timeoutMs(),
        'plexdr precios por fecha'
      )) as [[Fila[], unknown], [Fila[], unknown]];
      for (const r of [...base, ...ventana]) {
        const precio = Number(r.precio ?? 0);
        if (!Number.isFinite(precio) || precio <= 0) continue;
        const id = String(Number(r.id));
        const lista = historial.get(id) ?? [];
        lista.push([String(r.fecha), precio]);
        historial.set(id, lista);
      }
    }
    for (const lista of historial.values()) lista.sort((a, b) => a[0].localeCompare(b[0]));
    return { precioEn, ok: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.warn('[plexdr precios] PrecioAlfabeta histórico no disponible:', error);
    return { precioEn, ok: false, error };
  }
}
