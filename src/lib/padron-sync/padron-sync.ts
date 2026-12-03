/**
 * Sincronización de `padron_final` (PostgreSQL de Abastecimiento), igual que el botón y el cron
 * de la 1:00 AM de Abastecimiento GSA (ver docs de «Sincronizar padrón»). Dos fases independientes:
 *
 *  1. plexdr (MySQL: `productos`, `productoscodebars`, `laboratorios`) → datos del producto.
 *     Actualiza los existentes e inserta los nuevos, en una sola transacción.
 *  2. onze_center (`medicamentos` + `proveedores`) → solo `proveedormarrone`. No inserta.
 *
 * Si una falla, la otra igual corre. No toca las columnas que se mantienen a mano en
 * Abastecimiento (categoría, categoriastock, cat_macro, exhibido, etc.).
 *
 * Las corridas se registran en `cron_refresh_runs` con el mismo `job_name` que Abastecimiento,
 * así las dos apps ven la corrida de la otra y nunca sincronizan a la vez.
 */

import type { PoolClient } from 'pg';
import { getPadronPool } from '@/lib/padron-final-db';
import { getQuantioPool } from '@/lib/legacy-db/quantio-mysql';
import { getOnzePool } from '@/lib/legacy-db/mysql-stock';

export const PADRON_SYNC_JOB_NAME = 'sync_padron_final_plexdr_01am';
/** Una corrida `running` de más de esto se considera colgada. */
const MINUTOS_CORRIDA_COLGADA = 20;
const REINTENTOS_POR_FASE = 3;

function envInt(nombre: string, porDefecto: number, max?: number): number {
  const n = parseInt(process.env[nombre] ?? '', 10);
  const v = Number.isFinite(n) && n > 0 ? n : porDefecto;
  return max ? Math.min(v, max) : v;
}

export type FasePadronSync = 'all' | 'plexdr' | 'proveedores';

export type ResultadoPlexdr = {
  productosLeidos: number;
  actualizados: number;
  insertados: number;
  barcodesEnPadronBarcodes: number;
  duracionMs: number;
  source: 'mysql';
};

export type ResultadoProveedores = {
  medicamentosLeidos: number;
  actualizados: number;
  sinMatchEnPadron: number;
  duracionMs: number;
};

export class SyncCanceladoError extends Error {
  constructor() {
    super('Sync cancelado: se cerró la pestaña');
    this.name = 'SyncCanceladoError';
  }
}

function chequearCancelacion(signal?: AbortSignal) {
  if (signal?.aborted) throw new SyncCanceladoError();
}

// ── Normalización (sección 2.3) ──────────────────────────────────────────────

const REGEX_CIENTIFICA = /^[+-]?\d+[.,]?\d*[eE][+-]?\d+$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** NULL → '', trim, fechas a texto y notación científica (códigos de barra, GTIN) a entero. */
export function normalizarValorPadron(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) {
    const ymd = `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`;
    const conHora = v.getHours() || v.getMinutes() || v.getSeconds();
    return conHora ? `${ymd} ${pad2(v.getHours())}:${pad2(v.getMinutes())}:${pad2(v.getSeconds())}` : ymd;
  }
  const s = String(v).trim();
  if (REGEX_CIENTIFICA.test(s)) {
    const n = Number(s.replace(',', '.'));
    if (Number.isFinite(n)) return BigInt(Math.round(n)).toString();
  }
  return s;
}

// ── Fase 1: plexdr ───────────────────────────────────────────────────────────

/** Columnas que escribe el sync (orden = orden de los arrays del `unnest`). */
const COLUMNAS_PLEXDR = [
  'idproducto',
  'troquel',
  'costoppp',
  'precio',
  'concentracion',
  'codebar',
  'codebar2',
  'codebar3',
  'codebar4',
  'producto',
  'presentacion',
  'unidades',
  'importado',
  'activo',
  'refrigeracion',
  'costo',
  'margen',
  'codalfabeta',
  'ultimocosto',
  'gtin',
  'trazable',
  'fechaprecio',
  'vencimiento',
  'cantidadbulto',
  'tipoactualcosto',
  'margenpvp',
  'desclaboratorio',
  'fechamodificacion',
  'sector',
  'modulo',
  'fila',
  'posicion',
  'nombrelab',
] as const;

const subselectCodebar = (offset: number) => `(
    SELECT CAST(pc.codebar AS CHAR) FROM productoscodebars pc
     WHERE pc.IDProducto = p.IDProducto
       AND NULLIF(TRIM(pc.codebar), '') IS NOT NULL
       AND CAST(pc.codebar AS CHAR) <> CAST(COALESCE(p.Codebar, '') AS CHAR)
     ORDER BY pc.codebar LIMIT 1 OFFSET ${offset})`;

const SQL_PLEXDR = `
  SELECT
    CAST(p.IDProducto AS CHAR)        AS idproducto,
    CAST(p.Troquel AS CHAR)           AS troquel,
    CAST(p.costoPPP AS CHAR)          AS costoppp,
    CAST(p.UltimoPrecio AS CHAR)      AS precio,
    CAST(p.Concentracion AS CHAR)     AS concentracion,
    CAST(p.Codebar AS CHAR)           AS codebar,
    ${subselectCodebar(0)}            AS codebar2,
    ${subselectCodebar(1)}            AS codebar3,
    ${subselectCodebar(2)}            AS codebar4,
    CAST(p.Producto AS CHAR)          AS producto,
    CAST(p.Presentacion AS CHAR)      AS presentacion,
    CAST(p.Unidades AS CHAR)          AS unidades,
    CAST(p.Importado AS CHAR)         AS importado,
    CAST(p.Activo AS CHAR)            AS activo,
    CAST(p.Refrigeracion AS CHAR)     AS refrigeracion,
    CAST(p.Costo AS CHAR)             AS costo,
    CAST(p.Margen AS CHAR)            AS margen,
    CAST(p.CodAlfabeta AS CHAR)       AS codalfabeta,
    CAST(p.UltimoCosto AS CHAR)       AS ultimocosto,
    CAST(p.gtin AS CHAR)              AS gtin,
    CAST(p.trazable AS CHAR)          AS trazable,
    DATE_FORMAT(p.FechaUltimoPrecio, '%Y-%m-%d')          AS fechaprecio,
    CAST(p.vencimiento AS CHAR)       AS vencimiento,
    CAST(p.CantidadBulto AS CHAR)     AS cantidadbulto,
    CAST(p.TipoActualCosto AS CHAR)   AS tipoactualcosto,
    CAST(p.MargenPVP AS CHAR)         AS margenpvp,
    CAST(p.DescLaboratorio AS CHAR)   AS desclaboratorio,
    DATE_FORMAT(p.FechaModificacion, '%Y-%m-%d %H:%i:%s') AS fechamodificacion,
    CAST(p.Sector AS CHAR)            AS sector,
    CAST(p.Modulo AS CHAR)            AS modulo,
    CAST(p.Fila AS CHAR)              AS fila,
    CAST(p.Posicion AS CHAR)          AS posicion,
    TRIM(CAST(l.Nombre AS CHAR))      AS nombrelab
  FROM productos p
  LEFT JOIN laboratorios l ON l.IDLaboratorio = p.IDLaboratorio
  WHERE p.IDProducto IS NOT NULL
    AND p.IDProducto > ?
  ORDER BY p.IDProducto
  LIMIT ?`;

const BATCH_CTE = `WITH batch AS (
    SELECT * FROM unnest(${COLUMNAS_PLEXDR.map((_, i) => `$${i + 1}::text[]`).join(', ')})
      AS t(${COLUMNAS_PLEXDR.join(', ')})
  )`;

/**
 * nombrelab: plexdr tiene laboratorios cortados a 15 caracteres («BOEHRINGER INGE»). No se pisa
 * un nombre completo con uno cortado: si el del padrón es más largo y empieza igual, se conserva.
 */
const SQL_UPDATE_PLEXDR = `${BATCH_CTE}
  UPDATE padron_final p SET
    ${COLUMNAS_PLEXDR.filter((c) => c !== 'idproducto' && c !== 'nombrelab')
      .map((c) => `${c} = b.${c}`)
      .join(',\n    ')},
    nombrelab = CASE
      WHEN NULLIF(TRIM(b.nombrelab), '') IS NULL THEN p.nombrelab
      WHEN char_length(COALESCE(p.nombrelab, '')) > char_length(b.nombrelab)
           AND left(UPPER(p.nombrelab), char_length(b.nombrelab)) = UPPER(b.nombrelab)
        THEN p.nombrelab
      ELSE b.nombrelab
    END
  FROM batch b
  WHERE p.idproducto = b.idproducto`;

const SQL_INSERT_PLEXDR = `${BATCH_CTE}
  INSERT INTO padron_final (${COLUMNAS_PLEXDR.join(', ')})
  SELECT ${COLUMNAS_PLEXDR.map((c) => `b.${c}`).join(', ')}
    FROM batch b
   WHERE NOT EXISTS (SELECT 1 FROM padron_final p WHERE p.idproducto = b.idproducto)`;

const SQL_PADRON_BARCODES = `
  INSERT INTO padron_barcodes (producto_id, barcode)
  SELECT idproducto, codebar
    FROM padron_final
   WHERE NULLIF(TRIM(idproducto), '') IS NOT NULL
     AND NULLIF(TRIM(codebar), '') IS NOT NULL
  ON CONFLICT (producto_id) DO UPDATE SET barcode = EXCLUDED.barcode`;

/** `simular`: corre todo y hace ROLLBACK (para validar contra Abastecimiento sin escribir). */
async function enTransaccion<T>(fn: (c: PoolClient) => Promise<T>, simular = false): Promise<T> {
  const client = await getPadronPool().connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query(simular ? 'ROLLBACK' : 'COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

async function fasePlexdr(signal?: AbortSignal, simular = false): Promise<ResultadoPlexdr> {
  const inicio = Date.now();
  const tamPagina = envInt('PADRON_SYNC_MYSQL_BATCH_SIZE', 1000, 5000);
  const tamLote = envInt('PADRON_SYNC_PG_BATCH_SIZE', 150);
  const mysql = getQuantioPool();

  return enTransaccion(async (pg) => {
    let leidos = 0;
    let actualizados = 0;
    let insertados = 0;
    let cursor = 0;
    for (;;) {
      chequearCancelacion(signal);
      const [rows] = (await mysql.query(SQL_PLEXDR, [cursor, tamPagina])) as [Array<Record<string, unknown>>, unknown];
      if (rows.length === 0) break;
      cursor = Number(rows[rows.length - 1].idproducto);

      const filas = rows
        .map((r) => COLUMNAS_PLEXDR.map((c) => normalizarValorPadron(r[c])))
        .filter((f) => f[0] !== '');
      leidos += filas.length;

      for (let i = 0; i < filas.length; i += tamLote) {
        const lote = filas.slice(i, i + tamLote);
        const arrays = COLUMNAS_PLEXDR.map((_, col) => lote.map((f) => f[col]));
        const upd = await pg.query(SQL_UPDATE_PLEXDR, arrays);
        actualizados += upd.rowCount ?? 0;
        const ins = await pg.query(SQL_INSERT_PLEXDR, arrays);
        insertados += ins.rowCount ?? 0;
      }
      if (rows.length < tamPagina) break;
    }
    chequearCancelacion(signal);
    const bc = await pg.query(SQL_PADRON_BARCODES);
    return {
      productosLeidos: leidos,
      actualizados,
      insertados,
      barcodesEnPadronBarcodes: bc.rowCount ?? 0,
      duracionMs: Date.now() - inicio,
      source: 'mysql' as const,
    };
  }, simular);
}

// ── Fase 2: proveedores Onze ─────────────────────────────────────────────────

const SQL_PROVEEDORES = `
  SELECT CAST(m.CodPlex AS CHAR) AS idproducto,
         COALESCE(NULLIF(TRIM(p.Razon), ''), 'Sin proveedor') AS proveedor_nombre
    FROM medicamentos m
    LEFT JOIN proveedores p ON p.CodProve = m.idProveedor
   WHERE m.CodPlex IS NOT NULL AND m.CodPlex > ?
   ORDER BY m.CodPlex
   LIMIT ?`;

const SQL_UPDATE_PROVEEDORES = `
  WITH batch AS (SELECT * FROM unnest($1::text[], $2::text[]) AS t(idproducto, proveedor_nombre))
  UPDATE padron_final p SET proveedormarrone = b.proveedor_nombre
    FROM batch b WHERE p.idproducto = b.idproducto`;

/** «12345.0» → «12345». */
function normalizarIdProducto(v: unknown): string {
  return String(v ?? '').trim().replace(/\.0+$/, '');
}

async function faseProveedores(signal?: AbortSignal, simular = false): Promise<ResultadoProveedores> {
  const inicio = Date.now();
  const tamPagina = envInt('PADRON_PROVEEDOR_SYNC_MYSQL_BATCH_SIZE', 5000);
  const tamLote = envInt('PADRON_PROVEEDOR_SYNC_PG_BATCH_SIZE', 500);
  const onze = await getOnzePool();
  if (!onze) throw new Error('MySQL onze_center no configurado');

  return enTransaccion(async (pg) => {
    await pg.query('ALTER TABLE padron_final ADD COLUMN IF NOT EXISTS proveedormarrone text').catch(() => undefined);
    let leidos = 0;
    let actualizados = 0;
    let cursor = 0;
    for (;;) {
      chequearCancelacion(signal);
      const [rows] = (await onze.query(SQL_PROVEEDORES, [cursor, tamPagina])) as [Array<Record<string, unknown>>, unknown];
      if (rows.length === 0) break;
      cursor = Number(rows[rows.length - 1].idproducto);
      const filas = rows
        .map((r) => [normalizarIdProducto(r.idproducto), String(r.proveedor_nombre ?? 'Sin proveedor').trim()])
        .filter(([id]) => id !== '');
      leidos += filas.length;
      for (let i = 0; i < filas.length; i += tamLote) {
        const lote = filas.slice(i, i + tamLote);
        const r = await pg.query(SQL_UPDATE_PROVEEDORES, [lote.map((f) => f[0]), lote.map((f) => f[1])]);
        actualizados += r.rowCount ?? 0;
      }
      if (rows.length < tamPagina) break;
    }
    return {
      medicamentosLeidos: leidos,
      actualizados,
      sinMatchEnPadron: Math.max(0, leidos - actualizados),
      duracionMs: Date.now() - inicio,
    };
  }, simular);
}

// ── Reintentos ───────────────────────────────────────────────────────────────

function esErrorTransitorio(e: unknown): boolean {
  if (e instanceof SyncCanceladoError) return false;
  const err = e as { code?: string; message?: string };
  const code = String(err?.code ?? '');
  const msg = String(err?.message ?? '');
  return (
    ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'PROTOCOL_CONNECTION_LOST', '57P01', '08006', '08003'].includes(code) ||
    /connection (terminated|lost|reset)|timeout|timed out|socket hang up/i.test(msg)
  );
}

async function conReintentos<T>(fn: () => Promise<T>): Promise<T> {
  let ultimo: unknown;
  for (let intento = 1; intento <= REINTENTOS_POR_FASE; intento++) {
    try {
      return await fn();
    } catch (e) {
      ultimo = e;
      if (!esErrorTransitorio(e) || intento === REINTENTOS_POR_FASE) throw e;
      await new Promise((r) => setTimeout(r, 2000 * intento));
    }
  }
  throw ultimo;
}

// ── Registro de corridas (cron_refresh_runs) ─────────────────────────────────

export type CorridaPadronSync = {
  runId: number;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  triggerSource: string | null;
  requestedBy: string | null;
  details: Record<string, unknown> | null;
};

function mapCorrida(r: Record<string, unknown>): CorridaPadronSync {
  return {
    runId: Number(r.run_id),
    status: String(r.status ?? ''),
    startedAt: new Date(r.started_at as string).toISOString(),
    finishedAt: r.finished_at ? new Date(r.finished_at as string).toISOString() : null,
    durationMs: r.duration_ms != null ? Number(r.duration_ms) : null,
    triggerSource: (r.trigger_source as string | null) ?? null,
    requestedBy: (r.requested_by as string | null) ?? null,
    details: (r.details as Record<string, unknown> | null) ?? null,
  };
}

/** Marca como abortadas las corridas colgadas (más de 20 minutos en `running`). */
async function abortarColgadas(): Promise<void> {
  await getPadronPool().query(
    `UPDATE cron_refresh_runs
        SET status = 'error', finished_at = NOW(),
            details = COALESCE(details, '{}'::jsonb) || jsonb_build_object('error', 'Corrida colgada: abortada después de ${MINUTOS_CORRIDA_COLGADA} minutos')
      WHERE job_name = $1 AND status = 'running'
        AND started_at < NOW() - INTERVAL '${MINUTOS_CORRIDA_COLGADA} minutes'`,
    [PADRON_SYNC_JOB_NAME]
  );
}

export async function estadoPadronSync(): Promise<{
  enCurso: CorridaPadronSync | null;
  ultima: CorridaPadronSync | null;
}> {
  await abortarColgadas();
  const { rows } = await getPadronPool().query(
    `SELECT * FROM cron_refresh_runs WHERE job_name = $1 ORDER BY run_id DESC LIMIT 5`,
    [PADRON_SYNC_JOB_NAME]
  );
  const corridas = rows.map(mapCorrida);
  return {
    enCurso: corridas.find((c) => c.status === 'running') ?? null,
    ultima: corridas.find((c) => c.status !== 'running') ?? null,
  };
}

export type ResultadoPadronSync =
  | { tipo: 'ya_en_curso'; runId: number }
  | {
      tipo: 'terminado';
      ok: boolean;
      runId: number;
      phase: FasePadronSync;
      durationMs: number;
      plexdr: ResultadoPlexdr | null;
      proveedoresOnze: ResultadoProveedores | null;
      failures: Array<{ phase: 'plexdr' | 'proveedores'; error: string }>;
      cancelado: boolean;
    };

/**
 * Corre el sync. Sin `force`, si hay otra corrida en curso (de esta app o de Abastecimiento)
 * devuelve `ya_en_curso`; con `force`, la marca como abortada y arranca una nueva.
 */
export async function correrPadronSync(opts: {
  phase: FasePadronSync;
  force: boolean;
  requestedBy: string;
  signal?: AbortSignal;
}): Promise<ResultadoPadronSync> {
  const pg = getPadronPool();
  const { enCurso } = await estadoPadronSync();
  if (enCurso && !opts.force) return { tipo: 'ya_en_curso', runId: enCurso.runId };
  if (enCurso) {
    await pg.query(
      `UPDATE cron_refresh_runs SET status = 'error', finished_at = NOW(),
              details = COALESCE(details, '{}'::jsonb) || jsonb_build_object('error', 'Abortada: se forzó una corrida nueva')
        WHERE job_name = $1 AND status = 'running'`,
      [PADRON_SYNC_JOB_NAME]
    );
  }

  const inicio = Date.now();
  const { rows } = await pg.query(
    `INSERT INTO cron_refresh_runs (job_name, started_at, timezone_name, status, trigger_source, requested_by, details)
     VALUES ($1, NOW(), 'America/Argentina/Buenos_Aires', 'running', 'manual_admin', $2, $3)
     RETURNING run_id`,
    [PADRON_SYNC_JOB_NAME, opts.requestedBy, JSON.stringify({ phase: opts.phase, app: 'gestionstock' })]
  );
  const runId = Number(rows[0].run_id);

  let plexdr: ResultadoPlexdr | null = null;
  let proveedoresOnze: ResultadoProveedores | null = null;
  const failures: Array<{ phase: 'plexdr' | 'proveedores'; error: string }> = [];
  let cancelado = false;

  const correrFase = async <T>(fase: 'plexdr' | 'proveedores', fn: () => Promise<T>): Promise<T | null> => {
    if (cancelado) return null;
    try {
      return await conReintentos(fn);
    } catch (e) {
      if (e instanceof SyncCanceladoError) cancelado = true;
      failures.push({ phase: fase, error: e instanceof Error ? e.message : String(e) });
      console.error(`[padron-sync] fase ${fase}:`, e);
      return null;
    }
  };

  if (opts.phase === 'all' || opts.phase === 'plexdr') {
    plexdr = await correrFase('plexdr', () => fasePlexdr(opts.signal));
  }
  if (opts.phase === 'all' || opts.phase === 'proveedores') {
    proveedoresOnze = await correrFase('proveedores', () => faseProveedores(opts.signal));
  }

  const ok = failures.length === 0;
  const durationMs = Date.now() - inicio;
  const conDuracion = <T extends { duracionMs: number }>(r: T | null) =>
    r ? { ...r, syncDurationMs: r.duracionMs } : null;
  await pg
    .query(
      `UPDATE cron_refresh_runs
          SET status = $2, finished_at = NOW(), duration_ms = $3,
              total_sucursales = 1, ok_count = $4, fail_count = $5, details = $6
        WHERE run_id = $1`,
      [
        runId,
        ok ? 'ok' : 'error',
        durationMs,
        ok ? 1 : 0,
        ok ? 0 : 1,
        JSON.stringify({
          phase: opts.phase,
          app: 'gestionstock',
          plexdr: conDuracion(plexdr),
          proveedoresOnze: conDuracion(proveedoresOnze),
          failures,
        }),
      ]
    )
    .catch((e) => console.error('[padron-sync] no se pudo cerrar la corrida:', e));

  return { tipo: 'terminado', ok, runId, phase: opts.phase, durationMs, plexdr, proveedoresOnze, failures, cancelado };
}

/** Corre las dos fases sin guardar nada (ROLLBACK) ni registrar la corrida. Para validar. */
export async function simularPadronSync(): Promise<{ plexdr: ResultadoPlexdr; proveedoresOnze: ResultadoProveedores }> {
  return { plexdr: await fasePlexdr(undefined, true), proveedoresOnze: await faseProveedores(undefined, true) };
}
