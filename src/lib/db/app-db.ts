import { readFileSync } from 'fs';
import { Pool, types as pgTypes, type PoolClient, type QueryResultRow } from 'pg';

/**
 * Conexión a la base de la app en DigitalOcean (`gestionstock`), que reemplaza a Supabase.
 *
 * Los valores se devuelven con el MISMO formato que devolvía supabase-js (PostgREST), para que
 * el código que los usa no cambie de comportamiento:
 *  - timestamptz → string ISO con offset: "2026-04-09T11:40:50.677588-03:00" (no un Date);
 *  - timestamp   → string ISO sin offset: "2026-08-05T16:56:24.638143";
 *  - date        → string "YYYY-MM-DD" (un Date a medianoche corre el día según la zona);
 *  - numeric / bigint → number (pg los devuelve como texto y "1" + 2 da "12").
 * Los parsers son de este pool solamente: la conexión del padrón no se toca.
 *
 * Variables: APP_DB_URL, o APP_DB_HOST / APP_DB_PORT / APP_DB_NAME / APP_DB_USER / APP_DB_PASSWORD.
 * TLS: APP_DB_SSL (require | disable) y APP_DB_SSL_CA (si falta, usa PADRON_DB_SSL_CA: es el mismo cluster).
 */

const OID = {
  int8: 20,
  numeric: 1700,
  date: 1082,
  timestamp: 1114,
  timestamptz: 1184,
  int8Array: 1016,
  numericArray: 1231,
  dateArray: 1182,
  timestampArray: 1115,
  timestamptzArray: 1185,
} as const;

/** "2026-04-09 11:40:50.677588-03" → "2026-04-09T11:40:50.677588-03:00" (formato de PostgREST). */
export function formatoTimestamptz(texto: string): string {
  const conT = texto.replace(' ', 'T');
  // Offset sin minutos (-03) → -03:00. Los que ya traen minutos (+05:30) quedan igual.
  return conT.replace(/([+-]\d{2})$/, '$1:00');
}

/** "2026-08-05 16:56:24.638143" → "2026-08-05T16:56:24.638143". */
export function formatoTimestamp(texto: string): string {
  return texto.replace(' ', 'T');
}

function aNumero(texto: string): number {
  return Number(texto);
}

/** Los arrays de Postgres llegan como "{a,b,c}": se parsean con el parser base de pg y se mapea. */
function parserArray<T>(oidArray: number, item: (s: string) => T) {
  const base = pgTypes.getTypeParser(oidArray, 'text') as (v: string) => (string | null)[];
  return (v: string) => base(v).map((x) => (x === null ? null : item(x)));
}

const PARSERS: Record<number, (v: string) => unknown> = {
  [OID.int8]: aNumero,
  [OID.numeric]: aNumero,
  [OID.date]: (v) => v,
  [OID.timestamp]: formatoTimestamp,
  [OID.timestamptz]: formatoTimestamptz,
  [OID.int8Array]: parserArray(OID.int8Array, aNumero),
  [OID.numericArray]: parserArray(OID.numericArray, aNumero),
  [OID.dateArray]: parserArray(OID.dateArray, (v) => v),
  [OID.timestampArray]: parserArray(OID.timestampArray, formatoTimestamp),
  [OID.timestamptzArray]: parserArray(OID.timestamptzArray, formatoTimestamptz),
};

const appTypes = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    const propio = format !== 'binary' ? PARSERS[oid] : undefined;
    return propio ?? pgTypes.getTypeParser(oid, format as 'text');
  },
};

function cleanHost(raw: string | undefined): string | undefined {
  return raw?.trim().replace(/^host\s*[:=]\s*/i, '');
}

export function isAppDbConfigured(): boolean {
  if (String(process.env.APP_DB_URL ?? '').trim()) return true;
  return !!(
    cleanHost(process.env.APP_DB_HOST) &&
    String(process.env.APP_DB_NAME ?? '').trim() &&
    String(process.env.APP_DB_USER ?? '').trim() &&
    String(process.env.APP_DB_PASSWORD ?? '').trim()
  );
}

let sslAvisado = false;

function getSslConfig(): { rejectUnauthorized: boolean; ca?: string } | undefined {
  const modo = (process.env.APP_DB_SSL ?? 'require').toLowerCase();
  if (modo === 'disable' || modo === 'false' || modo === 'off') return undefined;

  const caRaw = String(process.env.APP_DB_SSL_CA ?? process.env.PADRON_DB_SSL_CA ?? '').trim();
  if (caRaw) {
    try {
      const ca = caRaw.includes('-----BEGIN') ? caRaw.replace(/\\n/g, '\n') : readFileSync(caRaw, 'utf8');
      return { rejectUnauthorized: true, ca };
    } catch {
      // En desarrollo la ruta del CA del servidor no existe: se cifra igual, sin verificar.
    }
  }
  if (!sslAvisado) {
    sslAvisado = true;
    console.warn('[app-db] TLS sin verificar certificado. Configurá APP_DB_SSL_CA para verificarlo.');
  }
  return { rejectUnauthorized: false };
}

/** Zona de la app: las funciones SQL que usan now()::date o date_trunc dependen de ella. */
const OPCIONES_SESION =
  '-c timezone=America/Argentina/Buenos_Aires -c statement_timeout=120000 -c idle_in_transaction_session_timeout=60000';

// Un solo pool por proceso, también con el hot reload de Next en desarrollo.
declare const globalThis: { __appDbPool?: Pool };

export function getAppPool(): Pool {
  if (globalThis.__appDbPool) return globalThis.__appDbPool;

  const comunes = {
    ssl: getSslConfig(),
    max: Number(process.env.APP_DB_POOL_MAX ?? 15),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    options: OPCIONES_SESION,
    types: appTypes,
    application_name: 'gestionstock',
  };

  const url = String(process.env.APP_DB_URL ?? '').trim();
  let pool: Pool;
  if (url) {
    pool = new Pool({ connectionString: url, ...comunes });
  } else {
    const host = cleanHost(process.env.APP_DB_HOST);
    const database = process.env.APP_DB_NAME;
    const user = process.env.APP_DB_USER;
    const password = process.env.APP_DB_PASSWORD;
    if (!host || !database || !user || !password) {
      throw new Error('Faltan APP_DB_HOST, APP_DB_NAME, APP_DB_USER o APP_DB_PASSWORD (base de la app)');
    }
    pool = new Pool({
      host,
      database,
      user,
      password,
      port: process.env.APP_DB_PORT ? Number(process.env.APP_DB_PORT) : 25060,
      ...comunes,
    });
  }
  // Un error en una conexión ociosa (p. ej. el server la corta) no debe tirar el proceso.
  pool.on('error', (e) => console.error('[app-db] error en conexión ociosa:', e.message));
  globalThis.__appDbPool = pool;
  return pool;
}

/** Pool o cliente de una transacción: las funciones de datos aceptan cualquiera de los dos. */
export type Db = Pool | PoolClient;

/** Filas de una consulta. */
export async function query<T extends QueryResultRow = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
  db: Db = getAppPool()
): Promise<T[]> {
  const res = await db.query<T>(text, params);
  return res.rows;
}

/** Primera fila o null (equivale a `.maybeSingle()`). */
export async function queryOne<T extends QueryResultRow = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
  db: Db = getAppPool()
): Promise<T | null> {
  const res = await db.query<T>(text, params);
  return res.rows[0] ?? null;
}

/** Cantidad de filas afectadas por un INSERT / UPDATE / DELETE. */
export async function execute(text: string, params: unknown[] = [], db: Db = getAppPool()): Promise<number> {
  const res = await db.query(text, params);
  return res.rowCount ?? 0;
}

/** Ejecuta `fn` en una transacción: commit si termina bien, rollback si tira. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getAppPool().connect();
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Identificador SQL entre comillas (para nombres de columna dinámicos ya validados). */
export function ident(nombre: string): string {
  return `"${nombre.replace(/"/g, '""')}"`;
}

/**
 * Inserta varias filas en una sola sentencia (equivale a `.insert([...])` de supabase-js).
 * Las columnas son la unión de las claves de las filas; las que falten en una fila van en null
 * (no toman el default: si hace falta el default, no mandar esa columna en ninguna fila).
 * Los valores se convierten con los tipos de la tabla vía `json_populate_recordset`.
 */
export async function insertRows<T extends QueryResultRow = Record<string, unknown>>(
  tabla: string,
  filas: Array<Record<string, unknown>>,
  opts: { returning?: string; onConflict?: string; db?: Db } = {}
): Promise<T[]> {
  if (filas.length === 0) return [];
  const columnas = Array.from(new Set(filas.flatMap((f) => Object.keys(f))));
  const cols = columnas.map(ident).join(', ');
  const t = ident(tabla);
  const sql =
    `insert into ${t} (${cols}) select ${cols} from json_populate_recordset(null::${t}, $1::json)` +
    (opts.onConflict ? ` ${opts.onConflict}` : '') +
    (opts.returning ? ` returning ${opts.returning}` : '');
  return query<T>(sql, [JSON.stringify(filas)], opts.db ?? getAppPool());
}

/**
 * Upsert de varias filas (equivale a `.upsert([...], { onConflict })`): actualiza todas las columnas
 * enviadas salvo las de la clave de conflicto.
 */
export async function upsertRows<T extends QueryResultRow = Record<string, unknown>>(
  tabla: string,
  filas: Array<Record<string, unknown>>,
  conflicto: string[],
  opts: { returning?: string; db?: Db; ignorarDuplicados?: boolean } = {}
): Promise<T[]> {
  if (filas.length === 0) return [];
  const columnas = Array.from(new Set(filas.flatMap((f) => Object.keys(f))));
  const actualizar = columnas.filter((c) => !conflicto.includes(c));
  const onConflict =
    opts.ignorarDuplicados || actualizar.length === 0
      ? `on conflict (${conflicto.map(ident).join(', ')}) do nothing`
      : `on conflict (${conflicto.map(ident).join(', ')}) do update set ` +
        actualizar.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(', ');
  return insertRows<T>(tabla, filas, { returning: opts.returning, db: opts.db, onConflict });
}

/**
 * Fragmento SQL que reproduce un embed muchos-a-uno de PostgREST, p. ej. `sucursales(nombrefantasia)`:
 * devuelve un objeto JSON con esas columnas, o null si no hay fila relacionada.
 *
 *   embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')
 *   → (select json_build_object('nombrefantasia', e.nombrefantasia) from sucursales e where e.sucursal = c.sucursal_id) as sucursales
 */
export function embed(tabla: string, columnas: string[], pk: string, fk: string, alias = tabla): string {
  const pares = columnas.map((c) => `'${c}', e.${ident(c)}`).join(', ');
  return `(select json_build_object(${pares}) from ${ident(tabla)} e where e.${ident(pk)} = ${fk}) as ${ident(alias)}`;
}
