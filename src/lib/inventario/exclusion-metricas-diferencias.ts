/**
 * Productos que no cuentan en las métricas e informes de diferencias de inventario: los que
 * valen menos de `PRECIO_MINIMO_METRICAS_DIFERENCIAS` según `padron_final.precio` **actual**
 * (también al mirar meses pasados).
 *
 * Solo afecta a informes y métricas (KPIs, tablero, informe mensual y trimestral, dashboard).
 * Las pantallas operativas (detalle del inventario, ajustes, auditoría) siguen mostrando
 * todas las diferencias: ahí hay que verlas para corregirlas.
 *
 * Si el padrón no responde, no se excluye nada (los informes siguen andando, con un aviso
 * en el log) en vez de cortar la pantalla.
 */

import { getPadronPool, isPadronDatabaseConfigured } from '@/lib/padron-final-db';

export const PRECIO_MINIMO_METRICAS_DIFERENCIAS = 100;

/** Se relee cada 10 minutos: los precios del padrón no cambian a cada rato. */
const TTL_MS = 10 * 60 * 1000;

type Cache = { ids: ReadonlySet<string>; expira: number };

function estado(): { cache: Cache | null; pendiente: Promise<ReadonlySet<string>> | null } {
  const g = globalThis as typeof globalThis & {
    __exclusionMetricasDiferencias?: { cache: Cache | null; pendiente: Promise<ReadonlySet<string>> | null };
  };
  g.__exclusionMetricasDiferencias ??= { cache: null, pendiente: null };
  return g.__exclusionMetricasDiferencias;
}

const VACIO: ReadonlySet<string> = new Set();

async function leerDelPadron(): Promise<ReadonlySet<string>> {
  if (!isPadronDatabaseConfigured()) return VACIO;
  // `precio` es text en padron_final: lo que no tiene forma de número no se excluye.
  const { rows } = await getPadronPool().query<{ id: string }>(
    `SELECT BTRIM(idproducto) AS id
     FROM padron_final
     WHERE BTRIM(COALESCE(idproducto, '')) ~ '^[0-9]+$'
       AND BTRIM(COALESCE(precio, '')) ~ '^-?[0-9]+([.,][0-9]+)?$'
       AND REPLACE(BTRIM(precio), ',', '.')::numeric < $1`,
    [PRECIO_MINIMO_METRICAS_DIFERENCIAS]
  );
  return new Set(rows.map((r) => String(r.id)));
}

/** Códigos (`producto_id_sistema`) que se dejan afuera de las métricas de diferencias. */
export async function productosExcluidosDeMetricasDiferencias(): Promise<ReadonlySet<string>> {
  const e = estado();
  if (e.cache && e.cache.expira > Date.now()) return e.cache.ids;
  // Varios informes piden la lista a la vez: una sola consulta para todos.
  e.pendiente ??= leerDelPadron()
    .then((ids) => {
      e.cache = { ids, expira: Date.now() + TTL_MS };
      return ids;
    })
    .catch((err: unknown) => {
      console.warn(
        'productosExcluidosDeMetricasDiferencias: sin padrón, no se excluye nada:',
        err instanceof Error ? err.message : err
      );
      // Si ya había una lista, se sigue usando aunque esté vencida.
      return e.cache?.ids ?? VACIO;
    })
    .finally(() => {
      e.pendiente = null;
    });
  return e.pendiente;
}

export function excluidoDeMetricasDiferencias(
  excluidos: ReadonlySet<string>,
  productoIdSistema: string | number | null | undefined
): boolean {
  const id = String(productoIdSistema ?? '').trim();
  return id !== '' && excluidos.has(id);
}
